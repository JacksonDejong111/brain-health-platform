import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgClinicRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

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
    expect(words && typeof words === "object").toBe(true);
    for (const lang of ["en", "es", "fr", "de"]) {
      expect(Array.isArray(words[lang])).toBe(true);
      expect(words[lang].length).toBe(3);
    }

    // 3. Patient submits answers (recall left blank -> 0/3 positive on a high-risk profile).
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
        recalledWords: ["", "", ""],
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
    expect(detail.json().result.recall).toEqual({ correct: 0, total: 3 });
    expect(detail.json().result.trace).toBeTruthy();
    expect(detail.json().result.trace.postTestPercent).toBeGreaterThan(0);

    // 5. A different clinician sees nothing (results are scoped by clinician_id).
    const other = await app.inject({ method: "GET", url: "/clinic/screenings", headers: clinician("clinician-002") });
    expect(other.json().screenings.length).toBe(0);

    // 6. The token can't be reused once completed.
    const reuse = await app.inject({ method: "POST", url: `/screening/${token}`, payload: {} });
    expect(reuse.statusCode).toBe(409);
  });

  it("rejects an unauthenticated clinician and an unknown token", async () => {
    const noAuth = await app.inject({ method: "GET", url: "/clinic/screenings" });
    expect(noAuth.statusCode).toBe(401);
    const bad = await app.inject({ method: "GET", url: "/screening/does-not-exist" });
    expect(bad.statusCode).toBe(404);
  });
});
