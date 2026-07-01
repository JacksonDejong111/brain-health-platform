import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgClinicRepo, PgScreeningStore, type ClinicPatient, type ClinicScreening, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";
import { patientToFhir, toFhirBundle, toTransactionBundle, type FhirBundle, type FhirClient } from "../src/fhir.js";

const clinician = (id: string) => ({ "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: id }) });

describe("FHIR mapping (pure)", () => {
  const patient: ClinicPatient = {
    id: "11111111-1111-4111-8111-111111111111", clinicianId: "c1", orgId: "o1", mrn: "MRN-42",
    label: "J. Doe", dob: "1950-05-05", intervalDays: null, archived: false, createdAt: "2026-01-01T00:00:00.000Z",
  };
  const screening: ClinicScreening = {
    id: "22222222-2222-4222-8222-222222222222", clinicianId: "c1", orgId: "o1", patientId: patient.id,
    patientLabel: "J. Doe", patientDob: "1950-05-05", token: "tok", status: "completed",
    answers: {}, createdAt: "2026-02-01T00:00:00.000Z", completedAt: "2026-02-01T00:10:00.000Z",
    result: { tier: 3, postTestProb: 0.42, memory: { totalRecall: 2, freeRecall: 0, max: 5, pattern: "storage" }, fluency: { count: 9 } },
  };

  it("Patient carries the MRN as an identifier", () => {
    const p = patientToFhir(patient) as { identifier?: Array<{ system: string; value: string }>; birthDate?: string };
    expect(p.identifier?.[0]?.value).toBe("MRN-42");
    expect(p.birthDate).toBe("1950-05-05");
  });

  it("Bundle has the Patient, a DiagnosticReport, and Observations with the objective scores", () => {
    const bundle = toFhirBundle(patient, [screening]);
    const types = bundle.entry.map((e) => e.resource.resourceType);
    expect(types).toContain("Patient");
    expect(types).toContain("DiagnosticReport");
    expect(types.filter((tp) => tp === "Observation").length).toBeGreaterThanOrEqual(2);

    const risk = bundle.entry.find((e) => e.resource.id === `${screening.id}-risk`)?.resource as { valueQuantity?: { value: number; unit: string } } | undefined;
    expect(risk?.valueQuantity).toEqual({ value: 42, unit: "%", system: "http://unitsofmeasure.org", code: "%" });
    const memory = bundle.entry.find((e) => e.resource.id === `${screening.id}-memory`)?.resource as { valueQuantity?: { value: number } } | undefined;
    expect(memory?.valueQuantity?.value).toBe(2);

    // Screening, not diagnosis: the report conclusion never asserts a diagnosis.
    const report = bundle.entry.find((e) => e.resource.resourceType === "DiagnosticReport")?.resource as { conclusion?: string };
    expect(report?.conclusion?.toLowerCase()).toContain("not a diagnosis");
  });

  it("an invited (incomplete) screening contributes no report/observations", () => {
    const invited = { ...screening, status: "invited" as const, result: null, completedAt: null };
    const bundle = toFhirBundle(patient, [invited]);
    expect(bundle.entry.map((e) => e.resource.resourceType)).toEqual(["Patient"]);
  });

  it("transaction bundle wraps each resource with a PUT request", () => {
    const tx = toTransactionBundle(toFhirBundle(patient, [screening]));
    expect(tx.type).toBe("transaction");
    expect(tx.entry.every((e) => e.request?.method === "PUT")).toBe(true);
  });
});

describe("FHIR endpoints (over the clinic flow)", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let captured: FhirBundle | null;

  const fakeFhir: FhirClient = {
    async pushBundle(bundle) { captured = bundle; return { ok: true, status: 200 }; },
  };

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    captured = null;
    app = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db), fhirClient: fakeFhir });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  async function registerAndComplete(): Promise<string> {
    const create = await app.inject({
      method: "POST", url: "/clinic/screenings", headers: clinician("clinician-001"),
      payload: { patientLabel: "J. Doe", patientDob: "1945-06-01", mrn: "MRN-9000" },
    });
    const { token, patientId } = create.json();
    const words = (await app.inject({ method: "GET", url: `/screening/${token}` })).json().words.en;
    await app.inject({
      method: "POST", url: `/screening/${token}`,
      payload: {
        sex: "F", educationYears: 12, memoryConcern: "definite", familyHistory: "yes", functionalDifficulty: "multi",
        conditions: ["hypertension"], hearing: "untreated", phq2LittleInterest: 0, phq2Down: 0,
        immediateCued: words, freeRecall: ["", "", "", "", ""], delayedCued: [words[0], words[1], "", "", ""],
        fluencyAnimals: ["dog", "cat", "horse", "cow"], consent: { accepted: true }, lang: "en",
      },
    });
    return patientId;
  }

  it("GET /clinic/patients/:id/fhir returns a FHIR bundle with the patient's MRN", async () => {
    const patientId = await registerAndComplete();
    const res = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}/fhir`, headers: clinician("clinician-001") });
    expect(res.statusCode).toBe(200);
    const bundle = res.json();
    expect(bundle.resourceType).toBe("Bundle");
    const patient = bundle.entry.find((e: { resource: { resourceType: string } }) => e.resource.resourceType === "Patient")?.resource;
    expect(patient.identifier[0].value).toBe("MRN-9000");
    expect(bundle.entry.some((e: { resource: { resourceType: string } }) => e.resource.resourceType === "DiagnosticReport")).toBe(true);
  });

  it("another clinician cannot export a patient they can't see (404)", async () => {
    const patientId = await registerAndComplete();
    const res = await app.inject({ method: "GET", url: `/clinic/patients/${patientId}/fhir`, headers: clinician("clinician-002") });
    expect(res.statusCode).toBe(404);
  });

  it("POST /clinic/patients/:id/fhir/push sends the bundle to the configured client", async () => {
    const patientId = await registerAndComplete();
    const res = await app.inject({ method: "POST", url: `/clinic/patients/${patientId}/fhir/push`, headers: clinician("clinician-001") });
    expect(res.statusCode).toBe(200);
    expect(res.json().ok).toBe(true);
    expect(captured?.resourceType).toBe("Bundle");
    expect(captured?.entry.some((e) => e.resource.resourceType === "DiagnosticReport")).toBe(true);
  });

  it("push returns 503 when no FHIR endpoint is configured", async () => {
    const noClient = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db) });
    const patientId = await registerAndComplete();
    const res = await noClient.inject({ method: "POST", url: `/clinic/patients/${patientId}/fhir/push`, headers: clinician("clinician-001") });
    expect(res.statusCode).toBe(503);
    await noClient.close();
  });
});
