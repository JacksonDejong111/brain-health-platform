import type { DbClient } from "./client.js";

/**
 * GDPR data-subject rights for the EMPLOYEE (participant) side (Art. 15 access, Art. 20 portability,
 * Art. 17 erasure) — audit H8. Runs on the trusted service connection but is ALWAYS scoped by a
 * participantId that the API resolves from the verified principal (never a client-supplied id).
 *
 * Erasure relies on the schema's `on delete cascade` from every participant-owned PHI table to
 * `participants(id)` (migrations 0001/0004/0006/0007/0009): deleting the participant row removes
 * screenings, sessions/task_results/covariates, baselines, decline events, consent records, chat
 * transcripts, speech samples, safety flags, and referral acknowledgements in one atomic step.
 */
export class PgDataSubjectRepo {
  constructor(private readonly db: DbClient) {}

  /** Resolve the participant for an employee, or null if they have no record yet (read-only; no upsert). */
  async resolveParticipant(tenantId: string, authUserId: string): Promise<string | null> {
    const res = await this.db.query<{ id: string }>(
      `select id from participants where tenant_id = $1 and auth_user_id = $2`,
      [tenantId, authUserId],
    );
    return res.rows[0]?.id ?? null;
  }

  /** Every participant-owned PHI row, grouped by table — the Art. 15/20 subject-access export. */
  async exportForParticipant(participantId: string): Promise<Record<string, unknown[]>> {
    const byParticipant = async (table: string) => {
      const res = await this.db.query(`select * from ${table} where participant_id = $1`, [participantId]);
      return res.rows;
    };
    const bySession = async (table: string) => {
      const res = await this.db.query(
        `select t.* from ${table} t join sessions s on s.id = t.session_id where s.participant_id = $1`,
        [participantId],
      );
      return res.rows;
    };
    const participant = await this.db.query(`select * from participants where id = $1`, [participantId]);
    return {
      participant: participant.rows,
      screening_results: await byParticipant("screening_results"),
      sessions: await byParticipant("sessions"),
      task_results: await bySession("task_results"),
      session_covariates: await bySession("session_covariates"),
      baselines: await byParticipant("baselines"),
      decline_events: await byParticipant("decline_events"),
      consent_records: await byParticipant("consent_records"),
      chat_transcripts: await byParticipant("chat_transcripts"),
      speech_samples: await byParticipant("speech_samples"),
      safety_flags: await byParticipant("safety_flags"),
      referral_acknowledgements: await byParticipant("referral_acknowledgements"),
    };
  }

  /** Art. 17 erasure: delete the participant row; all PHI cascades. Returns whether a row was removed. */
  async eraseParticipant(participantId: string): Promise<boolean> {
    const res = await this.db.query<{ id: string }>(`delete from participants where id = $1 returning id`, [participantId]);
    return res.rows.length > 0;
  }

  /**
   * Storage-limitation purge for the employee side: delete chat transcripts (health-conversation content)
   * older than `retentionDays`. Longitudinal screening/monitoring rows are intentionally NOT purged here
   * (they are the within-person baseline); only the free-text conversation content ages out. PLACEHOLDER
   * window pending clinical/legal sign-off. Returns the number of transcript rows deleted.
   */
  async purgeOldChatTranscripts(retentionDays: number): Promise<number> {
    const res = await this.db.query<{ id: string }>(
      `delete from chat_transcripts where created_at < now() - ($1 || ' days')::interval returning id`,
      [String(retentionDays)],
    );
    return res.rows.length;
  }
}
