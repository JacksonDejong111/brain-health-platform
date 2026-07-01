import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgAuditRepo, PgReferralRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/**
 * The clinician portal reads CONSENTED referrals only. The confidentiality firewall's RLS
 * (a consent_record naming this clinician) is what scopes the rows — these tests prove a
 * clinician sees a participant ONLY after an unrevoked clinician_share consent names them.
 */
const EMP_SUB = "11111111-1111-1111-1111-111111111111";
const CLINICIAN_A = "clinician-001";
const CLINICIAN_B = "clinician-002";

const clinicianHeaders = (id: string) => ({
  "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: id }),
});

describe("clinician portal — consented referrals only (firewall RLS)", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;
  let empHeaders: Record<string, string>;
  let participantId: string;

  const exampleA = {
    ageBand: "75-79",
    scd: "scd_none",
    informant: "inf_concern",
    functional: "func_one",
    famhx: "famhx_yes",
    hearing: "hearing_ok",
  };

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({
      store: new PgScreeningStore(db),
      db,
      referralStore: new PgReferralRepo(db),
      auditStore: new PgAuditRepo(db),
    });
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    empHeaders = { "x-dp-claims": JSON.stringify({ role: "employee", sub: EMP_SUB, tenant_id: tenantId }) };

    // An employee runs intake + scores to Tier 3 (two-stage: positive -> confirm -> rule_in).
    const intake = await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });
    const { sessionId } = intake.json();
    await app.inject({ method: "POST", url: `/sessions/${sessionId}/result`, headers: empHeaders, payload: { testPositive: true } });
    await app.inject({
      method: "POST",
      url: `/sessions/${sessionId}/result`,
      headers: empHeaders,
      payload: { testPositive: true, confirmatoryPositive: true },
    });
    participantId = (await db.query<{ id: string }>(`select id from participants limit 1`)).rows[0]!.id;
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  /** Service-connection insert (bypasses RLS) — stands in for the employee's per-event consent. */
  async function grantConsentTo(clinicianId: string): Promise<void> {
    await db.query(
      `insert into consent_records (participant_id, scope, consent_text, recipient)
         values ($1, 'clinician_share', 'I agree to share my results with my clinician.', $2)`,
      [participantId, clinicianId],
    );
  }

  it("sees a referral once the participant consents to share with THIS clinician", async () => {
    await grantConsentTo(CLINICIAN_A);
    const res = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders(CLINICIAN_A) });
    expect(res.statusCode).toBe(200);
    const { referrals } = res.json();
    expect(referrals).toHaveLength(1);
    expect(referrals[0].participant_id).toBe(participantId);
    expect(referrals[0].routed_tier).toBe(3);
  });

  it("shows NOTHING to a clinician the participant did not name (consent is recipient-scoped)", async () => {
    await grantConsentTo(CLINICIAN_A);
    const res = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders(CLINICIAN_B) });
    expect(res.statusCode).toBe(200);
    expect(res.json().referrals).toHaveLength(0);
  });

  it("shows nothing before any consent exists", async () => {
    const res = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders(CLINICIAN_A) });
    expect(res.json().referrals).toHaveLength(0);
  });

  it("stops showing a referral once the consent is revoked", async () => {
    await grantConsentTo(CLINICIAN_A);
    await db.query(`update consent_records set revoked_at = now() where recipient = $1`, [CLINICIAN_A]);
    const res = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders(CLINICIAN_A) });
    expect(res.json().referrals).toHaveLength(0);
  });

  it("rejects non-clinician roles (employee / employer -> 401)", async () => {
    await grantConsentTo(CLINICIAN_A);
    const asEmployee = await app.inject({ method: "GET", url: "/clinician/referrals", headers: empHeaders });
    expect(asEmployee.statusCode).toBe(401);
    const asEmployer = await app.inject({
      method: "GET",
      url: "/clinician/referrals",
      headers: { "x-dp-claims": JSON.stringify({ role: "employer_admin", tenant_id: tenantId }) },
    });
    expect(asEmployer.statusCode).toBe(401);
  });

  it("requires a clinician_id claim (a clinician token without one is rejected)", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/clinician/referrals",
      headers: { "x-dp-claims": JSON.stringify({ role: "clinician" }) },
    });
    expect(res.statusCode).toBe(401);
  });

  describe("acknowledge referral (clinician handoff loop)", () => {
    async function auditActions(): Promise<string[]> {
      const r = await db.query<{ action: string }>(`select action from audit_log order by at`);
      return r.rows.map((x) => x.action);
    }

    it("acknowledges a consented referral: records it, flips open declines, audits clinician_delivery", async () => {
      await grantConsentTo(CLINICIAN_A);
      // Give the participant an open decline event so we can prove it flips to acknowledged.
      await db.query(
        `insert into decline_events (participant_id, method, composite_z, confirming_sessions, status)
           values ($1, 'rci', -2.0, '{}'::uuid[], 'open')`,
        [participantId],
      );

      const ack = await app.inject({
        method: "POST",
        url: `/clinician/referrals/${participantId}/acknowledge`,
        headers: clinicianHeaders(CLINICIAN_A),
        payload: {},
      });
      expect(ack.statusCode).toBe(201);
      expect(ack.json().acknowledgedDeclines).toBe(1);

      // The portal now shows the acknowledgement (and open declines dropped to 0).
      const after = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders(CLINICIAN_A) });
      const row = after.json().referrals[0];
      expect(row.acknowledged_at).toBeTruthy();
      expect(row.open_declines).toBe(0);

      expect(await auditActions()).toContain("clinician_delivery");
    });

    it("cannot acknowledge a non-consented participant (404, no probing)", async () => {
      // No consent granted to CLINICIAN_A.
      const ack = await app.inject({
        method: "POST",
        url: `/clinician/referrals/${participantId}/acknowledge`,
        headers: clinicianHeaders(CLINICIAN_A),
        payload: {},
      });
      expect(ack.statusCode).toBe(404);
      expect(await auditActions()).not.toContain("clinician_delivery");
    });

    it("rejects a malformed participant id (400) and non-clinician roles (401)", async () => {
      const bad = await app.inject({
        method: "POST",
        url: "/clinician/referrals/not-a-uuid/acknowledge",
        headers: clinicianHeaders(CLINICIAN_A),
        payload: {},
      });
      expect(bad.statusCode).toBe(400);

      const asEmployee = await app.inject({
        method: "POST",
        url: `/clinician/referrals/${participantId}/acknowledge`,
        headers: empHeaders,
        payload: {},
      });
      expect(asEmployee.statusCode).toBe(401);
    });
  });
});
