import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgAuditRepo, PgClinicRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/**
 * Compliance features: append-only audit log, org_admin audit review + membership management,
 * and login/session auditing. org_admin is scoped by an org_id claim to their organization's
 * clinicians' actions.
 */
const clinician = (id: string) => ({ "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: id }) });
const orgAdmin = (orgId: string) => ({ "x-dp-claims": JSON.stringify({ role: "org_admin", org_id: orgId }) });

describe("compliance — append-only audit, org_admin review + provisioning, login events", () => {
  let app: FastifyInstance;
  let db: DbClient;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db), auditStore: new PgAuditRepo(db) });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function orgOf(clinicianId: string): Promise<string> {
    const r = await db.query<{ org_id: string }>(`select org_id from clinician_org where clinician_id = $1`, [clinicianId]);
    return r.rows[0]!.org_id;
  }

  it("audit_log is append-only (update/delete/truncate blocked even on the service connection)", async () => {
    await db.query(`insert into audit_log (actor, action) values ('x', 'test')`);
    await expect(db.query(`update audit_log set actor = 'y'`)).rejects.toThrow(/append-only/i);
    await expect(db.query(`delete from audit_log`)).rejects.toThrow(/append-only/i);
    await expect(db.query(`truncate audit_log`)).rejects.toThrow(/append-only/i); // M6
  });

  it("org_admin reviews the audit trail scoped to their org's clinicians", async () => {
    // A clinician registers a patient -> creates their org + a screening_create audit event.
    await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "P" } });
    const org = await orgOf("clinician-001");

    const res = await app.inject({ method: "GET", url: "/admin/audit", headers: orgAdmin(org) });
    expect(res.statusCode).toBe(200);
    const actions = res.json().audit.map((r: { action: string }) => r.action);
    expect(actions).toContain("screening_create");
    // Reviewing the audit log is itself an audited action (recorded after the read).
    const readCount = await db.query<{ n: number }>(`select count(*)::int as n from audit_log where action = 'audit_read'`);
    expect(Number(readCount.rows[0]!.n)).toBeGreaterThan(0);

    // A different org's admin sees none of clinician-001's actions.
    const otherRes = await app.inject({ method: "GET", url: "/admin/audit", headers: orgAdmin("00000000-0000-4000-8000-000000000000") });
    expect(otherRes.json().audit.every((r: { action: string }) => r.action === "audit_read")).toBe(true);

    // A non-admin (clinician) cannot review the audit log.
    const denied = await app.inject({ method: "GET", url: "/admin/audit", headers: clinician("clinician-001") });
    expect(denied.statusCode).toBe(401);
  });

  it("org_admin manages organization membership (add/list/remove clinicians)", async () => {
    await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "P" } });
    const org = await orgOf("clinician-001");

    const add = await app.inject({ method: "POST", url: "/admin/clinicians", headers: orgAdmin(org), payload: { clinicianId: "clinician-002" } });
    expect(add.statusCode).toBe(201);

    const list = await app.inject({ method: "GET", url: "/admin/clinicians", headers: orgAdmin(org) });
    expect(list.json().clinicians).toEqual(expect.arrayContaining(["clinician-001", "clinician-002"]));

    // clinician-002 now shares the org -> sees clinician-001's patient (org sharing).
    const shared = await app.inject({ method: "GET", url: "/clinic/patients", headers: clinician("clinician-002") });
    expect(shared.json().patients.length).toBe(1);

    const rm = await app.inject({ method: "POST", url: "/admin/clinicians/remove", headers: orgAdmin(org), payload: { clinicianId: "clinician-002" } });
    expect(rm.json().removed).toBe(true);
    const after = await app.inject({ method: "GET", url: "/admin/clinicians", headers: orgAdmin(org) });
    expect(after.json().clinicians).not.toContain("clinician-002");
  });

  it("POST /me/session records a login event in the audit trail", async () => {
    await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "P" } });
    const org = await orgOf("clinician-001");
    const ping = await app.inject({ method: "POST", url: "/me/session", headers: clinician("clinician-001") });
    expect(ping.statusCode).toBe(200);
    const res = await app.inject({ method: "GET", url: "/admin/audit", headers: orgAdmin(org) });
    expect(res.json().audit.some((r: { action: string; actor: string }) => r.action === "login" && r.actor === "clinician-001")).toBe(true);
  });
});
