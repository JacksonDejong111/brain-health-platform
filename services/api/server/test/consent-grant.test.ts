import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  createPgliteClient,
  migrate,
  PgAuditRepo,
  PgChatRepo,
  PgConsentRepo,
  PgScreeningStore,
  type DbClient,
} from "@dp/db";
import { buildApp } from "../src/index.js";

/**
 * Consent-grant flow: the employee EXPLICITLY shares with a named clinician, which is the
 * per-event consent the scored result only offers. It populates the clinician portal, is
 * revocable, and every grant/revoke is audited (Brief constraint 10). End-to-end against the
 * clinician portal so we prove the consent actually drives the firewall's RLS.
 */
const EMP_SUB = "11111111-1111-1111-1111-111111111111";
const CLINICIAN = "clinician-001";

const empHeadersFor = (tenantId: string, sub = EMP_SUB) => ({
  "x-dp-claims": JSON.stringify({ role: "employee", sub, tenant_id: tenantId }),
});
const clinicianHeaders = { "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: CLINICIAN }) };

describe("clinician-share consent grant (employee -> clinician), audited", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;
  let empHeaders: Record<string, string>;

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
      chatStore: new PgChatRepo(db),
      consentStore: new PgConsentRepo(db),
      auditStore: new PgAuditRepo(db),
      fastTrackClinicianId: CLINICIAN, // the platform's single configured clinician
    });
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    empHeaders = empHeadersFor(tenantId);
    // The employee runs intake so a participant + screening row exists to be shared.
    await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });
  });

  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function auditActions(): Promise<string[]> {
    const r = await db.query<{ action: string }>(`select action from audit_log order by at`);
    return r.rows.map((x) => x.action);
  }

  it("a grant makes the participant visible to the named clinician; revoke hides them again", async () => {
    // Before consent: clinician sees nothing.
    const before = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders });
    expect(before.json().referrals).toHaveLength(0);

    // Employee grants clinician-share.
    const grant = await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share",
      headers: empHeaders,
    });
    expect(grant.statusCode).toBe(201);
    expect(grant.json().scope).toBe("clinician_share");
    expect(grant.json().consentText).toMatch(/share my brain-health/i);
    expect(grant.json().consentVersion).toBe("0.1.0"); // versioned wording (audit trail)

    // Now the clinician sees the consented referral.
    const after = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders });
    expect(after.json().referrals).toHaveLength(1);

    // Revoke → clinician sees nothing again.
    const revoke = await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share/revoke",
      headers: empHeaders,
    });
    expect(revoke.statusCode).toBe(200);
    expect(revoke.json().revoked).toBe(1);
    const gone = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinicianHeaders });
    expect(gone.json().referrals).toHaveLength(0);
  });

  it("audits both the grant and the revoke (constraint 10)", async () => {
    await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share",
      headers: empHeaders,
    });
    await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share/revoke",
      headers: empHeaders,
    });
    // The consent audit trail specifically (incidental phi_write/phi_read events from screening setup
    // are audited too now — audit fixes M8/L2 — so assert the consent actions, not the whole log).
    expect((await auditActions()).filter((a: string) => a.startsWith("consent_"))).toEqual(["consent_grant", "consent_revoke"]);
  });

  it("only shares with the named clinician (a different clinician still sees nothing)", async () => {
    await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share",
      headers: empHeaders,
    });
    const other = await app.inject({
      method: "GET",
      url: "/clinician/referrals",
      headers: { "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: "clinician-999" }) },
    });
    expect(other.json().referrals).toHaveLength(0);
  });

  it("GET /me/consents lists the employee's own consents (and reflects revocation)", async () => {
    await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share",
      headers: empHeaders,
    });
    const list = await app.inject({ method: "GET", url: "/me/consents", headers: empHeaders });
    expect(list.statusCode).toBe(200);
    const consents = list.json().consents;
    expect(consents).toHaveLength(1);
    expect(consents[0].scope).toBe("clinician_share");
    expect(consents[0].recipient).toBe(CLINICIAN);
    expect(consents[0].consentVersion).toBe("0.1.0");
    expect(consents[0].revokedAt).toBeNull();
  });

  it("requires an employee principal (a clinician cannot grant on someone's behalf)", async () => {
    const asClinician = await app.inject({
      method: "POST",
      url: "/me/consent/clinician-share",
      headers: clinicianHeaders,
    });
    expect(asClinician.statusCode).toBe(401);
  });

  it("returns 503 when no fast-track clinician is configured (server owns the id)", async () => {
    const noClinicianApp = buildApp({
      store: new PgScreeningStore(db),
      db,
      chatStore: new PgChatRepo(db),
      consentStore: new PgConsentRepo(db),
      auditStore: new PgAuditRepo(db),
      // fastTrackClinicianId intentionally omitted
    });
    try {
      const res = await noClinicianApp.inject({
        method: "POST",
        url: "/me/consent/clinician-share",
        headers: empHeaders,
      });
      expect(res.statusCode).toBe(503);
      expect(res.json().error).toBe("no_clinician_configured");
    } finally {
      await noClinicianApp.close();
    }
  });
});
