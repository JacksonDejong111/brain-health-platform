import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgCalibrationRepo, PgClinicRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";
import { refreshProspectiveCalibration } from "../src/calibration-refresh.js";
import { getFwtConfig } from "@dp/config";

/**
 * Clinical product flow: a clinician registers a patient and gets a token link; the patient
 * completes the questionnaire (token-gated, no login); the deterministic engine scores it and the
 * result lands on the clinician's dashboard, scoped to that clinician.
 */
const clinician = (id: string) => ({ "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: id }) });

describe("clinical product — register patient, screen by link, review analysis", () => {
  let app: FastifyInstance;
  let db: DbClient;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db) });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it("runs the full flow and scopes results to the creating clinician", async () => {
    // 1. Clinician A registers a patient -> token link.
    const create = await app.inject({
      method: "POST",
      url: "/clinic/screenings",
      headers: clinician("clinician-001"),
      payload: { patientLabel: "J. Doe", patientDob: "1945-06-01" },
    });
    expect(create.statusCode).toBe(201);
    const { token, path } = create.json();
    expect(typeof token).toBe("string");
    expect(path).toContain(token);

    // 2. Patient opens the link (no auth) -> questionnaire spec with the recall word set per language.
    const load = await app.inject({ method: "GET", url: `/screening/${token}` });
    expect(load.statusCode).toBe(200);
    expect(load.json().status).toBe("invited");
    const words = load.json().words;
    const categories = load.json().categories;
    expect(words && typeof words === "object").toBe(true);
    expect(categories && typeof categories === "object").toBe(true);
    for (const lang of ["en", "es", "fr", "de"]) {
      expect(Array.isArray(words[lang])).toBe(true);
      expect(words[lang].length).toBe(5);
      // Five-Word Test: each word has a matching category cue.
      expect(categories[lang].length).toBe(5);
    }
    // Naming spec: per-language ordered prompts, with the target ANSWER stripped (client never sees it).
    const namingSpec = load.json().naming;
    expect(Array.isArray(namingSpec.items.en)).toBe(true);
    expect(namingSpec.items.en.length).toBeGreaterThan(0);
    expect(namingSpec.items.en[0]).not.toHaveProperty("answer");
    // Reconstruct correct positional answers from config (prompt -> answer), in the spec's shown order.
    const answerByPrompt = new Map(getFwtConfig().naming.items.en.map((it) => [it.prompt, it.answer]));
    const namingAnswers = namingSpec.items.en.map((x: { prompt: string }) => answerByPrompt.get(x.prompt));

    // 3. Patient submits the Five-Word Test on a high-risk profile: encoding fine (all 5 immediate),
    //    delayed free recall blank, the category cue recovers only 2 -> storage pattern, positive.
    const submit = await app.inject({
      method: "POST",
      url: `/screening/${token}`,
      payload: {
        sex: "F",
        educationYears: 12,
        memoryConcern: "definite",
        familyHistory: "yes",
        functionalDifficulty: "multi",
        conditions: ["hypertension"],
        hearing: "untreated",
        phq2LittleInterest: 0,
        phq2Down: 0,
        immediateCued: words.en,
        freeRecall: ["", "", "", "", ""],
        delayedCued: [words.en[0], words.en[1], "", "", ""],
        fluencyAnimals: ["dog", "cat", "horse", "cow"],
        naming: namingAnswers,
        consent: { accepted: true },
        lang: "en",
      },
    });
    expect(submit.statusCode).toBe(200);

    // 4. The result is on clinician A's dashboard, scored, with the analysis trace.
    const list = await app.inject({ method: "GET", url: "/clinic/screenings", headers: clinician("clinician-001") });
    expect(list.statusCode).toBe(200);
    const screenings = list.json().screenings;
    expect(screenings.length).toBe(1);
    expect(screenings[0].status).toBe("completed");
    expect(typeof screenings[0].result.tier).toBe("number");

    const detail = await app.inject({
      method: "GET",
      url: `/clinic/screenings/${screenings[0].id}`,
      headers: clinician("clinician-001"),
    });
    expect(detail.statusCode).toBe(200);
    const result = detail.json().result;
    // Five-Word Test: encoded all 5, free recall 0, cue recovered 2 -> storage pattern, positive.
    expect(result.memory).toMatchObject({ encoding: 5, freeRecall: 0, totalRecall: 2, cuedRecovery: 2, max: 5, pattern: "storage" });
    expect(result.testPositive).toBe(true);
    // Category fluency: 4 unique animals vs the age/education-adjusted norm -> well below expected.
    expect(result.fluency).toMatchObject({ count: 4, band: "below" });
    expect(typeof result.fluency.expectedMean).toBe("number");
    expect(typeof result.fluency.z).toBe("number");
    // Naming: all items answered correctly (engine re-derived the same order) -> full count, within norms.
    // Supplementary + NOT fused (already asserted testPositive/tier come from the memory result above).
    expect(result.naming).toMatchObject({ count: namingAnswers.length, total: namingAnswers.length, band: "within" });
    expect(result.trace).toBeTruthy();
    expect(result.trace.postTestPercent).toBeGreaterThan(0);

    // 5. A different clinician sees nothing (results are scoped by clinician_id).
    const other = await app.inject({ method: "GET", url: "/clinic/screenings", headers: clinician("clinician-002") });
    expect(other.json().screenings.length).toBe(0);

    // 6. The token can't be reused once completed.
    const reuse = await app.inject({ method: "POST", url: `/screening/${token}`, payload: {} });
    expect(reuse.statusCode).toBe(409);
  });

  it("deletes screenings scoped to the creating clinician", async () => {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "To Delete" },
    });
    const { id } = create.json();

    // A different clinician cannot delete clinician A's row.
    const wrong = await app.inject({
      method: "POST", url: "/clinic/screenings/delete", headers: clinician("clinician-002"),
      payload: { ids: [id] },
    });
    expect(wrong.json().deleted).toBe(0);

    // The owning clinician deletes it.
    const del = await app.inject({
      method: "POST", url: "/clinic/screenings/delete", headers: clinician("clinician-001"),
      payload: { ids: [id] },
    });
    expect(del.statusCode).toBe(200);
    expect(del.json().deleted).toBe(1);

    // It's gone from their list, and an empty id list is rejected.
    const list = await app.inject({ method: "GET", url: "/clinic/screenings", headers: clinician("clinician-001") });
    expect(list.json().screenings.some((s: { id: string }) => s.id === id)).toBe(false);
    const empty = await app.inject({
      method: "POST", url: "/clinic/screenings/delete", headers: clinician("clinician-001"), payload: { ids: [] },
    });
    expect(empty.statusCode).toBe(400);
  });

  it("groups screenings under a patient, supports re-invite, and scopes patient delete", async () => {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "Repeat Visitor", patientDob: "1950-01-01" },
    });
    const { patientId } = create.json();
    expect(typeof patientId).toBe("string");

    // Patients list: one patient, one screening so far.
    const findP = async (cid: string) =>
      (await app.inject({ method: "GET", url: "/clinic/patients", headers: clinician(cid) })).json()
        .patients.find((x: { id: string }) => x.id === patientId);
    expect((await findP("clinician-001")).screeningCount).toBe(1);

    // Re-invite -> a second screening joins the same patient's timeline.
    const re = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/screen`, headers: clinician("clinician-001") });
    expect(re.statusCode).toBe(201);
    expect(re.json().patientId).toBe(patientId);
    expect((await findP("clinician-001")).screeningCount).toBe(2);

    // A different clinician can neither re-invite nor delete this patient.
    const wrongRe = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/screen`, headers: clinician("clinician-002") });
    expect(wrongRe.statusCode).toBe(404);
    const wrongDel = await app.inject({ method: "POST", url: "/clinic/patients/delete", headers: clinician("clinician-002"), payload: { ids: [patientId] } });
    expect(wrongDel.json().deleted).toBe(0);

    // The owner deletes -> patient and its screenings are gone (cascade).
    const del = await app.inject({ method: "POST", url: "/clinic/patients/delete", headers: clinician("clinician-001"), payload: { ids: [patientId] } });
    expect(del.json().deleted).toBe(1);
    expect(await findP("clinician-001")).toBeUndefined();
    const screenings = (await app.inject({ method: "GET", url: "/clinic/screenings", headers: clinician("clinician-001") })).json().screenings;
    expect(screenings.length).toBe(0);
  });

  it("computes next-due from the latest completed screening and supports a cadence override", async () => {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "Cadence Test", patientDob: "1950-05-05" },
    });
    const { token, patientId } = create.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
        conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""],
        fluencyAnimals: ["dog", "cat", "cow", "pig", "hen", "ox", "ewe", "ram", "sow", "fox", "owl", "bee", "ant", "eel", "cod", "elk", "doe", "jay", "yak", "asp"],
        consent: { accepted: true },
        lang: "en",
      },
    });

    const findP = async () =>
      (await app.inject({ method: "GET", url: "/clinic/patients", headers: clinician("clinician-001") })).json()
        .patients.find((x: { id: string }) => x.id === patientId);

    let p = await findP();
    expect(typeof p.nextDue).toBe("string");
    expect(["up_to_date", "due_soon", "overdue"]).toContain(p.dueStatus);
    expect(p.intervalDays).toBeGreaterThan(0);

    // Override the cadence to 90 days.
    const ov = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/interval`, headers: clinician("clinician-001"), payload: { intervalDays: 90 } });
    expect(ov.statusCode).toBe(200);
    p = await findP();
    expect(p.intervalDays).toBe(90);

    // Scoping: another clinician can't change it.
    const wrong = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/interval`, headers: clinician("clinician-002"), payload: { intervalDays: 180 } });
    expect(wrong.statusCode).toBe(404);
  });

  it("returns a patient detail with timeline + trend metrics", async () => {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "Detail Test", patientDob: "1948-01-01" },
    });
    const { token, patientId } = create.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
        conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"], consent: { accepted: true }, lang: "en",
      },
    });

    const det = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: clinician("clinician-001") });
    expect(det.statusCode).toBe(200);
    const d = det.json();
    expect(d.screeningCount).toBe(1);
    expect(Array.isArray(d.trend)).toBe(true);
    expect(d.trend.length).toBe(1);
    expect(typeof d.trend[0].totalRecall).toBe("number");
    expect(d.decline.confirmed).toBe(false);
    expect(d.screenings[0].result).toBeTruthy();

    // Another clinician can't read this patient's detail.
    const wrong = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: clinician("clinician-002") });
    expect(wrong.statusCode).toBe(404);
  });

  it("rejects an unauthenticated clinician and an unknown token", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/clinic/screenings" });
    expect(noAuth.statusCode).toBe(401);
    const bad = await app.inject({ method: "GET", url: "/screening/does-not-exist" });
    expect(bad.statusCode).toBe(404);
  });

  it("requires GDPR consent before accepting a screening submission (and returns versioned copy)", async () => {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "Consent Test" },
    });
    const { token } = create.json();

    // The patient-facing GET carries the versioned consent copy to display.
    const load = await app.inject({ method: "GET", url: `/screening/${token}` });
    expect(load.json().consent).toBeTruthy();
    expect(typeof load.json().consent.version).toBe("string");
    expect(load.json().consent.byLang.en.requiredLabel).toBeTruthy();

    // Submitting without explicit consent is refused (GDPR Art. 9).
    const noConsent = await app.inject({ method: "POST", url: `/screening/${token}`, payload: { sex: "F", lang: "en" } });
    expect(noConsent.statusCode).toBe(400);
    expect(noConsent.json().error).toBe("consent_required");
  });

  it("matches on MRN within an organization: re-registering the same MRN joins the SAME patient", async () => {
    const h = clinician("clinician-001");
    const first = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: h,
      payload: { patientLabel: "A. Patient", patientDob: "1950-01-01", mrn: "MRN-100" },
    });
    expect(first.statusCode).toBe(201);
    const patientId = first.json().patientId;

    // Same MRN again -> matched to the existing patient (no duplicate), a second screening on their timeline.
    const again = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: h,
      payload: { patientLabel: "A. Patient (typo)", mrn: "MRN-100" },
    });
    expect(again.statusCode).toBe(201);
    expect(again.json().patientId).toBe(patientId);

    const patients = (await app.inject({ method: "GET", url: "/clinic/patients", headers: h })).json().patients;
    const matched = patients.filter((x: { mrn: string | null }) => x.mrn === "MRN-100");
    expect(matched).toHaveLength(1);
    expect(matched[0].screeningCount).toBe(2);
  });

  it("stores a clinician's profile server-side, scoped to the clinician", async () => {
    const save = await app.inject({
      method: "POST", url: "/me/clinician-profile", headers: clinician("clinician-001"),
      payload: { displayName: "Dr. A. Smith", credentials: "MD", licenseNo: "LIC-1" },
    });
    expect(save.statusCode).toBe(200);
    const get = await app.inject({ method: "GET", url: "/me/clinician-profile", headers: clinician("clinician-001") });
    expect(get.json().profile).toMatchObject({ displayName: "Dr. A. Smith", credentials: "MD", licenseNo: "LIC-1" });
    // A different clinician has their own (unset) profile — no leakage of the first's identity.
    const other = await app.inject({ method: "GET", url: "/me/clinician-profile", headers: clinician("clinician-002") });
    expect(other.json().profile).toBeNull();
  });

  it("shares patients across clinicians in the same organization; excludes clinicians outside it", async () => {
    const a = clinician("clinician-shareA");
    const reg = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: a,
      payload: { patientLabel: "Shared One", mrn: "MRN-share" },
    });
    const patientId = reg.json().patientId;

    // Add clinician-shareB to clinician-shareA's organization (service-connection insert).
    const org = await db.query<{ org_id: string }>(`select org_id from clinician_org where clinician_id = 'clinician-shareA'`);
    await db.query(`insert into clinician_org (clinician_id, org_id) values ('clinician-shareB', $1)`, [org.rows[0]!.org_id]);

    // B (same org) sees A's patient; an outsider clinician does not.
    const bSees = (await app.inject({ method: "GET", url: "/clinic/patients", headers: clinician("clinician-shareB") })).json().patients;
    expect(bSees.some((x: { id: string }) => x.id === patientId)).toBe(true);
    const outsider = (await app.inject({ method: "GET", url: "/clinic/patients", headers: clinician("clinician-outsider") })).json().patients;
    expect(outsider.some((x: { id: string }) => x.id === patientId)).toBe(false);
  });

  it("records the clinician's disposition (the labeled outcome) and scopes it to the org", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Disp One" } });
    const { patientId } = reg.json();

    const bad = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/disposition`, headers: h, payload: { disposition: "maybe" } });
    expect(bad.statusCode).toBe(400);

    const ok = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/disposition`, headers: h, payload: { disposition: "reassured", note: "normal screen" } });
    expect(ok.statusCode).toBe(200);
    const detail = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h });
    expect(detail.json().disposition).toBe("reassured");
    expect(detail.json().dispositionAt).toBeTruthy();

    // A clinician outside the org can't set it.
    const wrong = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/disposition`, headers: clinician("clinician-outsider"), payload: { disposition: "invited" } });
    expect(wrong.statusCode).toBe(404);
  });

  it("exports a comprehensive per-screening CSV incl. dynamically-flattened answers", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "CSV One", patientDob: "1950-01-01", mrn: "MRN-CSV" } });
    const { token } = reg.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "mild", familyHistory: "no", functionalDifficulty: "none",
        conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"],
        consent: { accepted: true, secondaryUse: true }, lang: "en",
      },
    });

    const res = await app.inject({ method: "GET", url: "/clinic/export.csv", headers: h });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/csv");
    const [header, ...dataLines] = res.body.replace(/^﻿/, "").split("\r\n");
    const cols = header.split(",");
    for (const col of [
      "patient_id", "mrn", "tier", "memory_total_recall", "memory_intrusions", "memory_recognition_minus_recall",
      "fluency_count", "naming_count", "naming_band", "executive_administered", "executive_z", "executive_outcome",
      "monitoring_risk", "safety_flags", "safety_response_category", "recommendation", "consent_secondary_use",
    ]) {
      expect(cols).toContain(col);
    }
    // This screen ruled out, so the clinician-only monitoring-risk stratum is populated in its row.
    const idx = cols.indexOf("monitoring_risk");
    const dataRow = dataLines.find((l) => l.includes("MRN-CSV"))!.split(",");
    expect(["low", "typical", "elevated"]).toContain(dataRow[idx]);
    // Dynamically-flattened answer columns (would auto-extend if the questionnaire adds fields).
    expect(cols).toContain("answer_memoryConcern");
    expect(cols).toContain("answer_educationYears");
    expect(dataLines.some((l) => l.includes("MRN-CSV"))).toBe(true);
  });

  it("reports the risk range across screenings and flags a wide (inconsistent) spread", async () => {
    const h = clinician("clinician-001");
    const submit = async (token: string, high: boolean) => {
      const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
      await app.inject({
        method: "POST", url: `/screening/${token}`,
        payload: high
          ? {
              sex: "F", educationYears: 12, memoryConcern: "definite", familyHistory: "yes", functionalDifficulty: "multi",
              conditions: ["hypertension"], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
              immediateCued: words, freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat"],
              consent: { accepted: true }, lang: "en",
            }
          : {
              sex: "F", educationYears: 16, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
              conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
              immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"],
              consent: { accepted: true }, lang: "en",
            },
      });
    };
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Range One", patientDob: "1946-04-10" } });
    const { token, patientId } = reg.json();
    await submit(token, false); // low-risk visit
    const re = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/screen`, headers: h });
    await submit(re.json().token, true); // high-risk visit

    const detail = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json();
    expect(detail.riskRange.count).toBe(2);
    expect(detail.riskRange.max).toBeGreaterThan(detail.riskRange.min);
    expect(detail.riskRange.inconsistent).toBe(true);
  });

  it("flags a confident rule-out after repeat low-risk screenings (stable over time)", async () => {
    const h = clinician("clinician-001");
    const completeNegative = async (token: string) => {
      const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
      await app.inject({
        method: "POST", url: `/screening/${token}`,
        payload: {
          sex: "F", educationYears: 16, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
          conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
          immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], fluencyAnimals: ["dog", "cat", "cow"],
          consent: { accepted: true }, lang: "en",
        },
      });
    };
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Stable One", patientDob: "1958-01-01" } });
    const { token, patientId } = reg.json();
    await completeNegative(token);
    const re = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/screen`, headers: h });
    await completeNegative(re.json().token);

    const detail = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h });
    expect(detail.json().stableCount).toBe(2);
    expect(detail.json().stableRuleOut).toBe(true);
  });

  it("records an informant AD8 on the latest screening (engine-scored, supplementary, never fused, org-scoped)", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "AD8 One", patientDob: "1946-02-02" } });
    const { token, patientId } = reg.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: { educationYears: 12, memoryConcern: "mild", immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], consent: { accepted: true }, lang: "en" },
    });

    // Clinician records the informant AD8 (mixed -> score 3, positive at cutoff >=2).
    const responses = [true, false, true, false, true, false, false, false];
    const rec = await app.inject({
      method: "POST", url: `/clinic/patients/${patientId}/ad8`, headers: h,
      payload: { responses },
    });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().ad8).toMatchObject({ score: 3, positive: true });

    // Persists on the latest completed screening (result.informant.ad8), separate from the engine output.
    const detail = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json();
    const latest = detail.screenings.find((s: { status: string }) => s.status === "completed");
    expect(latest.result.informant.ad8).toMatchObject({ score: 3, positive: true });
    // The raw ticked responses are persisted too, so re-opening the form restores the selections.
    expect(latest.result.informant.ad8.responses).toEqual(responses);
    // NEVER fused: an informant AD8 is not among the engine's fusion signals.
    expect(latest.result.fusionSignals.map((s: { source: string }) => s.source)).not.toContain("ad8");

    // Self-vs-informant awareness discrepancy (brief v3): the informant is concerned (AD8 positive) but
    // the patient only reported MILD concern -> the reduced-insight pattern, computed by the engine and
    // surfaced. The worried-well informant flag flips true (an alarmed informant means NOT worried-well).
    expect(latest.result.insightDiscrepancy).toMatchObject({
      self: "scd_mild",
      informant: "inf_concern",
      direction: "informant_exceeds_self",
      reducedInsight: true,
    });
    expect(latest.result.worriedWell.informantConcern).toBe(true);
    // Still not fused: recording the AD8 must not add a fusion signal or change the deterministic tier.
    expect(latest.result.fusionSignals.map((s: { source: string }) => s.source)).not.toContain("insight_discrepancy");

    // Wrong number of responses -> 400.
    const bad = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/ad8`, headers: h, payload: { responses: [true, false] } });
    expect(bad.statusCode).toBe(400);

    // Another clinician can't record on someone else's patient (org-scoped).
    const wrong = await app.inject({
      method: "POST", url: `/clinic/patients/${patientId}/ad8`, headers: clinician("clinician-002"),
      payload: { responses: [false, false, false, false, false, false, false, false] },
    });
    expect([404, 409]).toContain(wrong.statusCode);
  });

  it("self-reported 'no concern' cannot skip the objective test or manufacture a rule-out (locks the anti-denial property)", async () => {
    const h = clinician("clinician-001");
    // Older patient (high prior) who reports NO concern but fails the objective delayed recall completely.
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Denial One", patientDob: "1940-01-01" } });
    const { token, patientId } = reg.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        educationYears: 12, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
        immediateCued: words, freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""],
        consent: { accepted: true }, lang: "en",
      },
    });
    const detail = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json();
    const latest = detail.screenings.find((s: { status: string }) => s.status === "completed");
    // The objective test STILL ran and is positive despite "no concern" — self-report never gates it out.
    expect(latest.result.testPositive).toBe(true);
    // And "I'm fine" did not manufacture a rule-out when the objective screen is abnormal.
    expect(latest.result.zone).not.toBe("rule_out");
    // Before any informant AD8, the discrepancy is not computable (direction null); self recorded as none.
    expect(latest.result.insightDiscrepancy).toMatchObject({ self: "scd_none", informant: null, direction: null, reducedInsight: false });
  });

  it("org self-management: read-only overview + rename, scoped to the caller's org (no PHI)", async () => {
    const h = clinician("clinician-001");
    // Registering a patient auto-provisions the clinician's org.
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Org One", patientDob: "1950-01-01" } });
    const { token } = reg.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({ method: "POST", url: `/screening/${token}`, payload: { educationYears: 12, immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], consent: { accepted: true }, lang: "en" } });

    // Overview: name + membership + AGGREGATE counts (no PHI).
    const org = (await app.inject({ method: "GET", url: "/clinic/org", headers: h })).json();
    expect(org.members.map((m: { clinicianId: string }) => m.clinicianId)).toContain("clinician-001");
    expect(org.patientCount).toBe(1);
    expect(org.screeningCount).toBe(1);

    // Rename (org self-management) persists.
    const put = await app.inject({ method: "PUT", url: "/clinic/org", headers: h, payload: { name: "Renamed Clinic" } });
    expect(put.statusCode).toBe(200);
    expect((await app.inject({ method: "GET", url: "/clinic/org", headers: h })).json().name).toBe("Renamed Clinic");

    // Invalid (blank) name -> 400.
    expect((await app.inject({ method: "PUT", url: "/clinic/org", headers: h, payload: { name: "  " } })).statusCode).toBe(400);

    // A clinician with no org sees none (scoped to the caller).
    expect((await app.inject({ method: "GET", url: "/clinic/org", headers: clinician("clinician-nobody") })).statusCode).toBe(404);
  });

  it("stage-1 preview: a clear rule-out clears (needsMore false); a high-risk core continues; never completes", async () => {
    const h = clinician("clinician-001");

    // Clear rule-out: younger, no concern, recalls everything -> stage 1 is enough.
    const regA = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Stage Low", patientDob: "1965-01-01" } });
    const tokA = regA.json().token;
    const wA = (await app.inject({ method: "GET", url: `/screening/${tokA}` })).json().words.en;
    const clearBody = {
      sex: "F", educationYears: 16, memoryConcern: "none", familyHistory: "no", functionalDifficulty: "none",
      conditions: [], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
      immediateCued: wA, freeRecall: wA, delayedCued: ["", "", "", "", ""],
      fluencyAnimals: ["dog", "cat", "cow", "pig", "hen", "ox", "ewe", "ram"], consent: { accepted: true }, lang: "en",
    };
    const s1clear = await app.inject({ method: "POST", url: `/screening/${tokA}/stage1`, payload: clearBody });
    expect(s1clear.statusCode).toBe(200);
    expect(s1clear.json().needsMore).toBe(false);

    // High-risk core: older, definite concern, family history, recall fails -> not a clear rule-out.
    const regB = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Stage High", patientDob: "1940-01-01" } });
    const tokB = regB.json().token;
    const wB = (await app.inject({ method: "GET", url: `/screening/${tokB}` })).json().words.en;
    const highBody = {
      sex: "M", educationYears: 10, memoryConcern: "definite", familyHistory: "yes", functionalDifficulty: "multi",
      conditions: ["hypertension"], hearing: "ok", phq2LittleInterest: 0, phq2Down: 0,
      immediateCued: wB, freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""],
      fluencyAnimals: ["dog"], consent: { accepted: true }, lang: "en",
    };
    const s1high = await app.inject({ method: "POST", url: `/screening/${tokB}/stage1`, payload: highBody });
    expect(s1high.statusCode).toBe(200);
    expect(s1high.json().needsMore).toBe(true);

    // The preview does NOT complete the screening — the token stays open for the real submit.
    expect((await app.inject({ method: "GET", url: `/screening/${tokB}` })).json().status).toBe("invited");
    // Missing consent -> 400.
    expect((await app.inject({ method: "POST", url: `/screening/${tokB}/stage1`, payload: { ...highBody, consent: undefined } })).statusCode).toBe(400);
  });

  it("records the clinical workup on the latest screening (context only, not scored; sanitized; org-scoped)", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Workup One", patientDob: "1945-05-05" } });
    const { token, patientId } = reg.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({ method: "POST", url: `/screening/${token}`, payload: { educationYears: 12, immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""], consent: { accepted: true }, lang: "en" } });

    const rec = await app.inject({
      method: "POST", url: `/clinic/patients/${patientId}/workup`, headers: h,
      payload: { bloods: { b12: "abnormal", tsh: "normal", glucose: "bogus" }, imaging: { type: "MRI", note: "no acute findings" }, outcome: "mci" },
    });
    expect(rec.statusCode).toBe(200);
    expect(rec.json().workup).toMatchObject({ outcome: "mci" });
    expect(rec.json().workup.bloods.b12).toBe("abnormal");
    expect(rec.json().workup.bloods.glucose).toBe(""); // invalid value sanitized to not-done

    const detail = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json();
    const latest = detail.screenings.find((s: { status: string }) => s.status === "completed");
    expect(latest.result.workup).toMatchObject({ outcome: "mci", imaging: { type: "MRI", note: "no acute findings" } });
    // Context only — the workup never becomes a fusion signal.
    expect(latest.result.fusionSignals.map((s: { source: string }) => s.source)).not.toContain("workup");

    // Invalid outcome sanitized to empty; another clinician can't record on someone else's patient.
    expect((await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/workup`, headers: h, payload: { outcome: "made_up" } })).json().workup.outcome).toBe("");
    const wrong = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/workup`, headers: clinician("clinician-002"), payload: { outcome: "pending" } });
    expect([404, 409]).toContain(wrong.statusCode);
  });

  it("calibration loop: labeled workup outcomes materialize as de-identified samples and fit (idempotent on edit)", async () => {
    const h = clinician("clinician-001");
    // Complete a screening; `recallOk=false` makes the memory test positive (a case-like signal).
    const complete = async (label: string, dob: string, recallOk: boolean) => {
      const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: label, patientDob: dob } });
      const { token, patientId } = reg.json();
      const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
      await app.inject({
        method: "POST", url: `/screening/${token}`,
        payload: { educationYears: 12, immediateCued: words, freeRecall: recallOk ? words : ["", "", "", "", ""], delayedCued: ["", "", "", "", ""], consent: { accepted: true, secondaryUse: true }, lang: "en" },
      });
      return patientId as string;
    };
    const caseId = await complete("Cal Case", "1940-02-02", false); // recall fails -> cognitive pos
    const ctrlId = await complete("Cal Ctrl", "1965-03-03", true); // recalls all -> cognitive neg
    await app.inject({ method: "POST", url: `/clinic/patients/${caseId}/workup`, headers: h, payload: { outcome: "mci" } });
    await app.inject({ method: "POST", url: `/clinic/patients/${ctrlId}/workup`, headers: h, payload: { outcome: "no_impairment" } });

    const calib = new PgCalibrationRepo(db);
    const clinic = new PgClinicRepo(db);
    const first = await refreshProspectiveCalibration(clinic, calib);
    expect(first.scanned).toBe(2);
    expect(first.materialized).toBe(2);
    expect(await calib.count()).toBe(2);
    expect(first.report.cases).toBe(1); // one mci case, one non-case
    expect(first.report.perSignal.cognitive).toBeDefined();

    // Editing an outcome and re-running must NOT duplicate — the prospective set is re-derived, not appended.
    await app.inject({ method: "POST", url: `/clinic/patients/${ctrlId}/workup`, headers: h, payload: { outcome: "mci" } });
    const second = await refreshProspectiveCalibration(clinic, calib);
    expect(second.materialized).toBe(2);
    expect(await calib.count()).toBe(2); // replaced, not appended
    expect(second.report.cases).toBe(2); // the control's label flipped to a case

    // A 'pending' outcome carries no reference label -> excluded from the set entirely.
    await app.inject({ method: "POST", url: `/clinic/patients/${ctrlId}/workup`, headers: h, payload: { outcome: "pending" } });
    const third = await refreshProspectiveCalibration(clinic, calib);
    expect(third.scanned).toBe(1);
    expect(await calib.count()).toBe(1);

    // The in-app calibration view derives the same status LIVE from the recorded outcomes (no CLI):
    // aggregate only, and below the display floor (1 labeled outcome) it stays in the collecting state.
    const view = await app.inject({ method: "GET", url: "/clinic/calibration", headers: h });
    expect(view.statusCode).toBe(200);
    const cs = view.json();
    expect(cs.n).toBe(1);
    expect(cs.ready).toBe(false);
    expect(cs.signals).toEqual([]);
    expect(typeof cs.minDisplayN).toBe("number");
    // Aggregate/de-identified endpoint, but still clinician-gated.
    expect((await app.inject({ method: "GET", url: "/clinic/calibration" })).statusCode).toBe(401);
  });

  it("calibration EXCLUDES labeled screenings without the secondary-use opt-in (GDPR Art. 9, audit H3)", async () => {
    const h = clinician("clinician-001");
    const calib = new PgCalibrationRepo(db);
    const clinic = new PgClinicRepo(db);
    // Add a completed, LABELED screening whose patient did NOT opt into secondary use, then one that did.
    const mk = async (secondaryUse: boolean) => {
      const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "SU-" + secondaryUse, patientDob: "1942-01-01" } });
      const { token, patientId } = reg.json();
      const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
      await app.inject({ method: "POST", url: `/screening/${token}`, payload: { educationYears: 12, immediateCued: words, freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""], consent: { accepted: true, secondaryUse }, lang: "en" } });
      await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/workup`, headers: h, payload: { outcome: "mci" } });
    };
    const before = (await refreshProspectiveCalibration(clinic, calib)).scanned;
    await mk(false); // no opt-in -> must NOT be scanned into calibration
    expect((await refreshProspectiveCalibration(clinic, calib)).scanned).toBe(before);
    await mk(true); // explicit opt-in -> eligible
    expect((await refreshProspectiveCalibration(clinic, calib)).scanned).toBe(before + 1);
  });

  it("accepts consented screening audio best-effort (404 unknown token; no-op 200 when storage isn't configured)", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Audio One", patientDob: "1950-01-01" } });
    const { token } = reg.json();

    // Unknown token -> 404.
    const bad = await app.inject({ method: "POST", url: "/screening/nope/audio?task=free_recall", headers: { "content-type": "audio/webm" }, payload: Buffer.from("x") });
    expect(bad.statusCode).toBe(404);

    // H1: WITHOUT the server-held audioRecording opt-in, storing the biometric clip is refused (403) —
    // client-side gating alone is not trusted.
    const denied = await app.inject({ method: "POST", url: `/screening/${token}/audio?task=free_recall`, headers: { "content-type": "audio/webm" }, payload: Buffer.from("fake-audio-bytes") });
    expect(denied.statusCode).toBe(403);

    // Record the pre-task audio consent, THEN upload. The test env has no Supabase storage configured, so
    // it's a no-op that NEVER errors the screening (stored:false). audio/* is buffer-parsed by the parser.
    const consented = await app.inject({ method: "POST", url: `/screening/${token}/consent`, payload: { consent: { accepted: true, audioRecording: true } } });
    expect(consented.statusCode).toBe(200);
    const ok = await app.inject({ method: "POST", url: `/screening/${token}/audio?task=free_recall`, headers: { "content-type": "audio/webm" }, payload: Buffer.from("fake-audio-bytes") });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ ok: true, stored: false });
  });

  it("transcribes recorded audio via the analytics client (cross-browser voice); graceful no-op without it", async () => {
    // A fresh app WITH a fake in-house transcription client, on the same db.
    const fakeAnalytics = { analyze: async () => ({ qualityStatus: "valid" }), transcribe: async () => "apple table river" };
    const app2 = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db), speechAnalytics: fakeAnalytics });
    try {
      const reg = await app2.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "Tx One", patientDob: "1950-01-01" } });
      const { token } = reg.json();
      // Unknown token -> 404.
      expect((await app2.inject({ method: "POST", url: "/screening/nope/transcribe?lang=en", headers: { "content-type": "audio/webm" }, payload: Buffer.from("x") })).statusCode).toBe(404);
      // Valid token -> the transcript from the (self-hosted) analytics client.
      const tx = await app2.inject({ method: "POST", url: `/screening/${token}/transcribe?task=free_recall&lang=en`, headers: { "content-type": "audio/webm" }, payload: Buffer.from("fake-audio") });
      expect(tx.statusCode).toBe(200);
      expect(tx.json()).toMatchObject({ text: "apple table river" });
    } finally {
      await app2.close();
    }

    // On the shared app (no analytics wired) it's a graceful no-op that never errors the screening.
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"), payload: { patientLabel: "Tx Two", patientDob: "1950-01-01" } });
    const noop = await app.inject({ method: "POST", url: `/screening/${reg.json().token}/transcribe?lang=en`, headers: { "content-type": "audio/webm" }, payload: Buffer.from("fake-audio") });
    expect(noop.statusCode).toBe(200);
    expect(noop.json()).toMatchObject({ text: "" });
  });

  it("computes FCSRT-style memory features: free/cued/cueing/intrusions/recognition gap (Priority 2)", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "FCSRT One", patientDob: "1945-01-01" } });
    const { token, patientId } = reg.json();
    const w = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        educationYears: 12,
        immediateCued: w, // encoded all 5
        freeRecall: [w[0], w[1], "zzzzzz"], // 2 targets recalled freely + 1 intrusion (never on the list)
        delayedCued: ["", "", w[2], "", ""], // the category cue rescues the 3rd word
        recognition: [w[0], w[1], w[2], w[3]], // recognized 4 of the 5 targets
        consent: { accepted: true }, lang: "en",
      },
    });
    const detail = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json();
    const m = detail.screenings.find((s: { status: string }) => s.status === "completed").result.memory;
    expect(m.freeRecall).toBe(2);
    expect(m.totalRecall).toBe(3);
    expect(m.cuedRecovery).toBe(1); // cued recall (words rescued by the cue)
    expect(m.cueingBenefit).toBe(1); // cued minus free
    expect(m.cueingIndex).toBeCloseTo(0.33, 2); // 1 of the 3 missed-freely words rescued
    expect(m.intrusions).toBe(1); // "zzzzzz"
    expect(m.recognitionMinusRecall).toBe(1); // recognized 4, recalled 3
  });

  it("captures + stores per-task response latencies (process features, Priority 3)", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Latency One", patientDob: "1945-01-01" } });
    const { token, patientId } = reg.json();
    const w = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        educationYears: 12, immediateCued: w, freeRecall: w, delayedCued: ["", "", "", "", ""],
        recognition: [w[0], w[1]],
        latencies: {
          immediate: { elapsedMs: 8000, firstResponseMs: 900 },
          free: { elapsedMs: 12000, firstResponseMs: 2500 },
          cued: { elapsedMs: 3000, firstResponseMs: null }, // never responded before leaving
          recognition: { elapsedMs: 6000, firstResponseMs: 1500 },
          bogus: { elapsedMs: 999 }, // unknown key -> dropped by the sanitizer
        },
        consent: { accepted: true }, lang: "en",
      },
    });
    const lat = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json()
      .screenings.find((s: { status: string }) => s.status === "completed").result.latencies;
    expect(lat.free).toEqual({ elapsedMs: 12000, firstResponseMs: 2500 });
    expect(lat.cued).toEqual({ elapsedMs: 3000, firstResponseMs: null });
    expect(lat.immediate.firstResponseMs).toBe(900);
    expect(lat.recognition.elapsedMs).toBe(6000);
    expect(lat.bogus).toBeUndefined(); // only the known recall/recognition tasks are kept
  });

  it("varies the clock target time per screening and stores it for the scorer (randomization)", async () => {
    const h = clinician("clinician-001");
    const reg = await app.inject({ method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Clock One", patientDob: "1945-01-01" } });
    const { token, patientId } = reg.json();
    const spec = (await app.inject({ method: "GET", url: `/screening/${token}` })).json();
    // The spec sends a concrete target time (chosen from config, seeded by the token) — 24-hour clock.
    expect(spec.clock.h).toBeGreaterThanOrEqual(0);
    expect(spec.clock.h).toBeLessThanOrEqual(23);
    expect(spec.clock.m).toBeGreaterThanOrEqual(0);
    expect(spec.clock.m).toBeLessThanOrEqual(59);
    // Submit a clock drawing -> the scored result stores the SAME time the patient was shown.
    const words = spec.words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        educationYears: 12, immediateCued: words, freeRecall: words, delayedCued: ["", "", "", "", ""],
        clock: { strokes: [[{ x: 10, y: 10, t: 0 }, { x: 260, y: 240, t: 120 }]], width: 300, height: 300, elapsedMs: 9000 },
        consent: { accepted: true }, lang: "en",
      },
    });
    const vis = (await app.inject({ method: "GET", url: `/clinic/patients/${patientId}`, headers: h })).json()
      .screenings.find((s: { status: string }) => s.status === "completed").result.domains.visuospatial;
    expect(vis.targetTime).toEqual(spec.clock); // stored = the (varied) time shown, for the deferred vision-model scorer
  });

  it("backfills the cognitive profile onto existing screenings (ADDITIVE — keeps tier + clinician-entered keys), org-scoped", async () => {
    const h = clinician("clinician-001");
    // Complete an IMPAIRED screening (recall fails) so it earns a cognitive profile.
    const { token } = (await app.inject({
      method: "POST", url: "/clinic/screenings", headers: h, payload: { patientLabel: "Backfill Case", patientDob: "1950-03-01" },
    })).json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "definite", familyHistory: "yes", functionalDifficulty: "multi",
        phq2LittleInterest: 0, phq2Down: 0, immediateCued: words, freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""],
        consent: { accepted: true }, lang: "en",
      },
    });
    const sid = (await app.inject({ method: "GET", url: "/clinic/screenings", headers: h })).json().screenings[0].id;

    // Simulate a PRE-FEATURE record: strip cognitiveProfile and stamp a clinician-entered key we must keep.
    const before = (await app.inject({ method: "GET", url: `/clinic/screenings/${sid}`, headers: h })).json().result;
    const originalTier = before.tier;
    await db.query(
      `update clinic_screenings set result = jsonb_set(result - 'cognitiveProfile', '{workup}', '{"outcome":"kept"}'::jsonb, true) where id = $1`,
      [sid],
    );
    const stripped = (await app.inject({ method: "GET", url: `/clinic/screenings/${sid}`, headers: h })).json().result;
    expect(stripped.cognitiveProfile).toBeUndefined(); // gone, as if scored before the feature

    // Backfill.
    const res = await app.inject({ method: "POST", url: "/clinic/screenings/rescore", headers: h });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ withProfile: 1 });
    expect(res.json().rescored).toBeGreaterThanOrEqual(1);

    // The profile is back; the tier and the clinician-entered workup are UNTOUCHED (additive, not a rewrite).
    const after = (await app.inject({ method: "GET", url: `/clinic/screenings/${sid}`, headers: h })).json().result;
    expect(after.cognitiveProfile).not.toBeNull();
    expect(after.cognitiveProfile.domains.some((d: { key: string }) => d.key === "memory")).toBe(true);
    expect(after.tier).toBe(originalTier); // additive: the score the clinician reviewed did not change
    expect(after.workup).toEqual({ outcome: "kept" }); // clinician-entered key preserved

    // Org-scoped: a DIFFERENT clinician (own empty org) re-scores nothing.
    const other = await app.inject({ method: "POST", url: "/clinic/screenings/rescore", headers: clinician("clinician-002") });
    expect(other.json()).toMatchObject({ rescored: 0, withProfile: 0 });
  });
});
