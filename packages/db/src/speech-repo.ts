import type {
  AuditEntry,
  AuditQuery,
  AuditRecord,
  AuditStore,
  ConsentRecord,
  ConsentStore,
  SpeechResult,
  SpeechSampleInput,
  SpeechStore,
} from "@dp/contracts";
import type { DbClient } from "./client.js";

/**
 * Persistence for passive-speech samples (§3/§4). speech_samples is firewalled health
 * data; writes are by the trusted service connection with an explicit participant_id.
 */
export class PgSpeechRepo implements SpeechStore {
  constructor(private readonly db: DbClient) {}

  async insertSample(input: SpeechSampleInput): Promise<{ id: string }> {
    const res = await this.db.query<{ id: string }>(
      `insert into speech_samples
         (participant_id, conversation_id, consented, features, speech_z, quality_status)
       values ($1, $2, $3, $4::jsonb, $5, $6)
       returning id`,
      [
        input.participantId,
        input.conversationId ?? null,
        input.consented,
        JSON.stringify(input.features ?? {}),
        input.speechZ ?? null,
        input.qualityStatus,
      ],
    );
    return { id: res.rows[0]!.id };
  }

  async getLatestSpeechResult(participantId: string): Promise<SpeechResult | null> {
    const res = await this.db.query<{ speech_positive: boolean | null }>(
      `select (features ->> 'speech_positive')::boolean as speech_positive
         from speech_samples
        where participant_id = $1 and quality_status = 'valid'
        order by captured_at desc limit 1`,
      [participantId],
    );
    const row = res.rows[0];
    if (!row || row.speech_positive === null) return null;
    return row.speech_positive ? "pos" : "neg";
  }
}

/** Consent records (first-class data). Passive speech needs an unrevoked `passive_speech`
 *  grant; clinician sharing needs an unrevoked `clinician_share` grant naming the clinician.
 *  Written by the trusted service connection with an explicit participant_id. */
export class PgConsentRepo implements ConsentStore {
  constructor(private readonly db: DbClient) {}

  async recordConsent(
    participantId: string,
    scope: string,
    consentText: string,
    recipient?: string,
    version?: string,
  ): Promise<void> {
    await this.db.query(
      `insert into consent_records (participant_id, scope, consent_text, recipient, consent_version)
         values ($1, $2, $3, $4, $5)`,
      [participantId, scope, consentText, recipient ?? null, version ?? null],
    );
  }

  async hasConsent(participantId: string, scope: string): Promise<boolean> {
    const res = await this.db.query<{ n: number }>(
      `select count(*)::int as n from consent_records
        where participant_id = $1 and scope = $2 and revoked_at is null`,
      [participantId, scope],
    );
    return (res.rows[0]?.n ?? 0) > 0;
  }

  async revokeConsent(participantId: string, scope: string, recipient?: string): Promise<number> {
    const res = await this.db.query<{ id: string }>(
      `update consent_records set revoked_at = now()
        where participant_id = $1 and scope = $2 and revoked_at is null
          and ($3::text is null or recipient = $3)
        returning id`,
      [participantId, scope, recipient ?? null],
    );
    return res.rows.length;
  }

  async listConsents(participantId: string): Promise<ConsentRecord[]> {
    const res = await this.db.query<{
      scope: string;
      recipient: string | null;
      consent_text: string;
      consent_version: string | null;
      granted_at: string;
      revoked_at: string | null;
    }>(
      `select scope, recipient, consent_text, consent_version, granted_at, revoked_at
         from consent_records where participant_id = $1 order by granted_at desc`,
      [participantId],
    );
    return res.rows.map((r) => ({
      scope: r.scope,
      recipient: r.recipient,
      consentText: r.consent_text,
      consentVersion: r.consent_version,
      grantedAt: r.granted_at,
      revokedAt: r.revoked_at,
    }));
  }
}

/**
 * Audit log writer (Brief constraint 10). Uses the trusted service connection — `audit_log`
 * has no app-role grants, so this never runs as a principal. Failures must not break the
 * user action that triggered them; callers decide, but a write here is best-effort by design.
 */
export class PgAuditRepo implements AuditStore {
  constructor(private readonly db: DbClient) {}

  async record(entry: AuditEntry): Promise<void> {
    await this.db.query(
      `insert into audit_log (actor, action, entity, entity_id, detail)
         values ($1, $2, $3, $4, $5::jsonb)`,
      [
        entry.actor ?? "system",
        entry.action,
        entry.entity ?? null,
        entry.entityId ?? null,
        JSON.stringify(entry.detail ?? {}),
      ],
    );
  }

  async list(query: AuditQuery): Promise<AuditRecord[]> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.actors && query.actors.length) {
      params.push(query.actors);
      where.push(`actor = any($${params.length}::text[])`);
    }
    if (query.entityIds && query.entityIds.length) {
      params.push(query.entityIds);
      where.push(`entity_id = any($${params.length}::uuid[])`);
    }
    if (query.action) {
      params.push(query.action);
      where.push(`action = $${params.length}`);
    }
    if (query.entity) {
      params.push(query.entity);
      where.push(`entity = $${params.length}`);
    }
    if (query.since) {
      params.push(query.since);
      where.push(`at >= $${params.length}`);
    }
    params.push(Math.min(Math.max(query.limit ?? 200, 1), 1000));
    const limitIdx = params.length;
    const res = await this.db.query<{
      id: string; at: string | Date; actor: string | null; action: string;
      entity: string | null; entity_id: string | null; detail: unknown;
    }>(
      `select id, at, actor, action, entity, entity_id, detail from audit_log
        ${where.length ? "where " + where.join(" and ") : ""}
        order by at desc limit $${limitIdx}`,
      params,
    );
    return res.rows.map((r) => ({
      id: r.id,
      at: r.at instanceof Date ? r.at.toISOString() : String(r.at),
      actor: r.actor,
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id,
      detail: r.detail,
    }));
  }
}
