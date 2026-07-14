import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { ScriptedLlmClient, textTurn } from "@dp/conversation";
import {
  createPgliteClient,
  migrate,
  PgAuditRepo,
  PgChatRepo,
  PgConsentRepo,
  PgReferralRepo,
  PgSafetyFlagRepo,
  PgScreeningStore,
  type DbClient,
} from "@dp/db";
import { buildApp } from "../src/index.js";

/**
 * Safety-Interrupt §5 (the v1 fix) end-to-end over Postgres: a fired flag is PERSISTED, survives
 * into later turns (priorFlags), is firewalled health data, and reaches the consented clinician.
 */
const EMP_SUB = "11111111-1111-1111-1111-111111111111";
const CLINICIAN = "clin-1";

describe("safety-flag persistence + clinician handoff (firewalled)", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;
  let empHeaders: Record<string, string>;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({
      store: new PgScreeningStore(db),
      db,
      // Self-harm turns interrupt before any LLM call; a non-stop turn (operating_safety) runs
      // the LLM safety classifier (1 call) then the intake call (1 call) — script enough for both.
      llm: new ScriptedLlmClient([textTurn("no flags"), textTurn("thanks, tell me more"), textTurn("ok")]),
      chatStore: new PgChatRepo(db),
      safetyStore: new PgSafetyFlagRepo(db),
      referralStore: new PgReferralRepo(db),
      consentStore: new PgConsentRepo(db),
      auditStore: new PgAuditRepo(db),
      fastTrackClinicianId: CLINICIAN, // the platform's single configured fast-track clinician (H2 handoff)
    });
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    empHeaders = { "x-dp-claims": JSON.stringify({ role: "employee", sub: EMP_SUB, tenant_id: tenantId }) };
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function chat(message: string) {
    return app.inject({ method: "POST", url: "/chat", headers: empHeaders, payload: { message, history: [] } });
  }

  it("persists a fired self-harm flag, and it survives a later turn (priorFlags)", async () => {
    const t1 = await chat("honestly I just want to die");
    expect(t1.json().stage).toBe("safety");
    expect(t1.json().safety.flags.some((f: { category: string }) => f.category === "self_harm")).toBe(true);

    // Stored as firewalled health data.
    const rows = await db.query<{ category: string }>(`select category from safety_flags`);
    expect(rows.rows.map((r) => r.category)).toContain("self_harm");

    // A later, innocuous turn still carries the flag (loaded as priorFlags) — it never vanishes.
    const t2 = await chat("anyway, my mum had alzheimer's");
    expect(t2.json().safety.flags.some((f: { category: string }) => f.category === "self_harm")).toBe(true);

    // Deduped to one row per (participant, category) despite repeated disclosure.
    const count = await db.query<{ n: number }>(
      `select count(*)::int as n from safety_flags where category = 'self_harm'`,
    );
    expect(count.rows[0]!.n).toBe(1);
  });

  it("a fired safety flag reaches the configured clinician WITHOUT a patient-clicked share (H2 server handoff)", async () => {
    // A reassured (no dementia tier) user discloses unsafe driving. Previously this operating_safety flag
    // was persisted but never reached a clinician — the share control only appeared for routeToClinician
    // users. Now the SERVER records a clinician_share handoff to the configured clinician automatically.
    await chat("I keep zoning out and forgetting where I'm going while driving");
    const participantId = (await db.query<{ id: string }>(`select id from participants limit 1`)).rows[0]!.id;

    // The handoff was recorded server-side — NO manual consent insert here (that's the point of H2).
    const handoff = await db.query<{ n: number }>(
      `select count(*)::int as n from consent_records
        where participant_id = $1 and scope = 'clinician_share' and recipient = $2 and revoked_at is null`,
      [participantId, CLINICIAN],
    );
    expect(handoff.rows[0]!.n).toBe(1);

    const referrals = await app.inject({
      method: "GET",
      url: "/clinician/referrals",
      headers: { "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: CLINICIAN }) },
    });
    const row = referrals.json().referrals[0];
    expect(row.participant_id).toBe(participantId);
    expect(row.safety_categories).toContain("operating_safety");

    // Employer principal is structurally denied the safety table (RLS + no grant).
    await expect(
      db.transaction(async (tx) => {
        await tx.query(`set local role app_employer`);
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [
          JSON.stringify({ role: "employer", tenant_id: tenantId }),
        ]);
        return tx.query(`select * from safety_flags`);
      }),
    ).rejects.toThrow(/permission denied/i);
  });
});
