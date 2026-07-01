import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgClinicRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";
import type { NotificationMessage, Notifier } from "../src/notify.js";

const clinician = (id: string) => ({ "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: id }) });
const orgAdmin = (orgId: string) => ({ "x-dp-claims": JSON.stringify({ role: "org_admin", org_id: orgId }) });

describe("notifications — invite delivery + screening-complete alerts (pluggable, no PHI content)", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let sent: NotificationMessage[];
  const notifier: Notifier = { async notify(m) { sent.push(m); return { ok: true }; } };

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    sent = [];
    app = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db), notifier });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it("delivers an invite when a contact is provided, and never includes screening content", async () => {
    const res = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "J. Doe", deliverTo: "patient@example.com" },
    });
    expect(res.statusCode).toBe(201);
    const invite = sent.find((m) => m.kind === "invite");
    expect(invite?.to).toBe("patient@example.com");
    expect(invite?.meta?.token).toBeTruthy();
    // No answers/results in the payload.
    expect(JSON.stringify(invite)).not.toMatch(/answers|result|recall/i);
  });

  it("does not send an invite when no contact is given", async () => {
    await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "No Contact" } });
    expect(sent.some((m) => m.kind === "invite")).toBe(false);
  });

  it("alerts the care team when a screening completes (IDs only, no PHI)", async () => {
    const create = await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "J. Doe" } });
    const { token } = create.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
        conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"],
        consent: { accepted: true }, lang: "en",
      },
    });
    const done = sent.find((m) => m.kind === "screening_complete");
    expect(done).toBeTruthy();
    expect(done?.meta?.clinicianId).toBe("clinician-001");
    expect(JSON.stringify(done)).not.toMatch(/answers|freeRecall|"result"/i);
  });

  it("retest-reminder digests patients overdue for re-screening to the notifier", async () => {
    const create = await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "Overdue" } });
    const { token, patientId } = create.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
        conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"],
        consent: { accepted: true }, lang: "en",
      },
    });
    // Backdate the completed screening well beyond the default interval so the patient is overdue.
    await db.query(`update clinic_screenings set completed_at = now() - interval '400 days', created_at = now() - interval '400 days' where patient_id = $1`, [patientId]);
    const org = (await db.query<{ org_id: string }>(`select org_id from clinician_org where clinician_id = 'clinician-001'`)).rows[0]!.org_id;

    const res = await app.inject({ method: "POST", url: "/admin/retest-reminders", headers: orgAdmin(org) });
    expect(res.json().due).toBe(1);
    const msg = sent.find((m) => m.kind === "retest_due");
    expect(msg?.meta?.count).toBe(1);
    expect(msg?.meta?.patientIds).toContain(patientId);
  });
});
