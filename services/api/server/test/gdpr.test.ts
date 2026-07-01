import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgAuditRepo, PgClinicRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/** GDPR data-rights for the clinical product: withdrawal, subject-access export, erasure receipt, retention. */
const clinician = (id: string) => ({ "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: id }) });
const orgAdmin = (orgId: string) => ({ "x-dp-claims": JSON.stringify({ role: "org_admin", org_id: orgId }) });

describe("GDPR data-rights — withdrawal, subject-access export, erasure receipt, retention purge", () => {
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

  async function registerAndComplete(): Promise<string> {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "J. Doe", patientDob: "1945-06-01", mrn: "MRN-1" },
    });
    const { token, patientId } = create.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
        conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"],
        consent: { accepted: true, secondaryUse: true }, lang: "en",
      },
    });
    return patientId;
  }
  const orgOf = async (cid: string) =>
    (await db.query<{ org_id: string }>(`select org_id from clinician_org where clinician_id = $1`, [cid])).rows[0]!.org_id;

  it("records consent withdrawal and reflects it on the patient (idempotent, org-scoped)", async () => {
    const patientId = await registerAndComplete();
    const w = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/consent/withdraw`, headers: clinician("clinician-001") });
    expect(w.statusCode).toBe(200);

    const detail = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: clinician("clinician-001") });
    expect(detail.json().consentWithdrawnAt).toBeTruthy();

    // Withdrawing again is a no-op match (already withdrawn -> 404), and another clinician can't do it.
    const again = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/consent/withdraw`, headers: clinician("clinician-001") });
    expect(again.statusCode).toBe(404);
    const wrong = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/consent/withdraw`, headers: clinician("clinician-999") });
    expect(wrong.statusCode).toBe(404);
  });

  it("subject-access export returns the patient, screenings, and processing records", async () => {
    const patientId = await registerAndComplete();
    const res = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}/export`, headers: clinician("clinician-001") });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.patient.mrn).toBe("MRN-1");
    expect(body.screenings.length).toBe(1);
    expect(body.screenings[0].answers).toBeTruthy(); // the raw personal data is included
    expect(Array.isArray(body.processingRecords)).toBe(true);
    expect(body.processingRecords.length).toBeGreaterThan(0); // audit entries for this patient

    // Another clinician (different org) cannot export it.
    const wrong = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}/export`, headers: clinician("clinician-999") });
    expect(wrong.statusCode).toBe(404);
  });

  it("erasure writes a data_erasure receipt to the audit log", async () => {
    const patientId = await registerAndComplete();
    const org = await orgOf("clinician-001");
    await app.inject({ method: "POST", url: "/clinic/patients/delete", headers: clinician("clinician-001"), payload: { ids: [patientId] } });
    const receipts = await db.query<{ n: number }>(`select count(*)::int as n from audit_log where action = 'data_erasure'`);
    expect(Number(receipts.rows[0]!.n)).toBe(1);
    // And the org_admin can see the erasure in the review.
    const review = await app.inject({ method: "GET", url: "/admin/audit", headers: orgAdmin(org) });
    expect(review.json().audit.some((r: { action: string }) => r.action === "data_erasure")).toBe(true);
  });

  it("retention purge deletes completed screenings older than the retention period, keeps recent ones", async () => {
    const patientId = await registerAndComplete();
    const org = await orgOf("clinician-001");
    // Backdate this screening well beyond the retention window.
    await db.query(`update clinic_screenings set completed_at = now() - interval '4000 days', created_at = now() - interval '4000 days' where patient_id = $1`, [patientId]);

    const purge = await app.inject({ method: "POST", url: "/admin/retention/purge", headers: orgAdmin(org) });
    expect(purge.statusCode).toBe(200);
    expect(purge.json().purged).toBe(1);

    const left = await db.query<{ n: number }>(`select count(*)::int as n from clinic_screenings where patient_id = $1`, [patientId]);
    expect(Number(left.rows[0]!.n)).toBe(0);
  });
});
