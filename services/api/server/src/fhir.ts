// FHIR R4 mapping for the clinical product — turns a patient + their screening results into FHIR
// resources so a summary can be exchanged with a hospital EHR (constraint: we PUSH a screening
// summary back into the record; we never ingest imaging/EEG). This is the data layer + a pluggable
// client; the live SMART-on-FHIR launch (OAuth against a specific EHR sandbox) is deferred and
// documented — it needs hospital-provided endpoints + credentials.
//
// NON-DIAGNOSTIC: this is screening/triage, not a diagnosis. Observations carry objective scores and
// a routing-level interpretation; the DiagnosticReport conclusion uses screening language only.
//
// PLACEHOLDER TERMINOLOGY (pending clinical + terminology sign-off): codes use a local CodeSystem
// with human-readable displays. Mapping each concept to the right LOINC/SNOMED code (and the MRN
// identifier system to the hospital's OID) is a terminology-review task before production use.
import type { ClinicPatient, ClinicScreening } from "@dp/db";

/** Minimal FHIR shapes (R4). Loosely typed — we emit plain JSON the server/EHR validates. */
export type FhirResource = Record<string, unknown>;
export interface FhirBundle {
  resourceType: "Bundle";
  type: "collection" | "transaction";
  entry: Array<{ resource: FhirResource; fullUrl?: string; request?: { method: string; url: string } }>;
}

// Local, clearly-non-standard code system for the placeholder codes (flagged above).
const CS = "https://dementia.local/fhir/CodeSystem/brain-health-screening";
// Placeholder MRN identifier system — replace with the hospital's MRN system/OID at deployment.
const MRN_SYSTEM = "urn:dementia:mrn";

interface ScreeningResultShape {
  tier?: number;
  zone?: string;
  postTestProb?: number;
  memory?: { totalRecall?: number; freeRecall?: number; max?: number; pattern?: string } | null;
  fluency?: { count?: number } | null;
}

const coding = (code: string, display: string) => ({ coding: [{ system: CS, code, display }], text: display });

/** FHIR Patient. Identity is the MRN (matches the EHR record); name/DOB included for reconciliation. */
export function patientToFhir(patient: ClinicPatient): FhirResource {
  const identifier: FhirResource[] = [];
  if (patient.mrn) {
    identifier.push({ use: "usual", type: coding("MR", "Medical record number"), system: MRN_SYSTEM, value: patient.mrn });
  }
  const resource: FhirResource = {
    resourceType: "Patient",
    id: patient.id,
    ...(identifier.length ? { identifier } : {}),
    // The clinician-entered label is a name/initials; carry it as text for human reconciliation.
    ...(patient.label ? { name: [{ text: patient.label }] } : {}),
    ...(patient.dob ? { birthDate: patient.dob } : {}),
  };
  return resource;
}

/** Objective + interpretive Observations for one completed screening (empty if not completed/scored). */
export function screeningToObservations(screening: ClinicScreening, patientRef: string): FhirResource[] {
  const r = (screening.result ?? null) as ScreeningResultShape | null;
  if (!r || screening.status !== "completed") return [];
  const when = screening.completedAt ?? screening.createdAt;
  const base = {
    resourceType: "Observation",
    status: "final",
    category: [coding("cognitive", "Cognitive screening")],
    subject: { reference: `Patient/${patientRef}` },
    effectiveDateTime: when,
  } as const;
  const obs: FhirResource[] = [];

  if (typeof r.postTestProb === "number") {
    obs.push({
      ...base,
      id: `${screening.id}-risk`,
      code: coding("risk-probability", "Estimated risk probability (screening)"),
      valueQuantity: { value: Math.round(r.postTestProb * 100), unit: "%", system: "http://unitsofmeasure.org", code: "%" },
    });
  }
  if (r.memory && typeof r.memory.totalRecall === "number") {
    obs.push({
      ...base,
      id: `${screening.id}-memory`,
      code: coding("memory-recall", "Word-recall score (Five-Word Test)"),
      valueQuantity: { value: r.memory.totalRecall, unit: "words", system: "http://unitsofmeasure.org", code: "{words}" },
      ...(typeof r.memory.freeRecall === "number"
        ? { component: [{ code: coding("free-recall", "Free recall"), valueQuantity: { value: r.memory.freeRecall, unit: "words" } }] }
        : {}),
      ...(r.memory.pattern ? { note: [{ text: `Recall pattern: ${r.memory.pattern}` }] } : {}),
    });
  }
  if (r.fluency && typeof r.fluency.count === "number") {
    obs.push({
      ...base,
      id: `${screening.id}-fluency`,
      code: coding("category-fluency", "Category (semantic) fluency count"),
      valueQuantity: { value: r.fluency.count, unit: "words/min", system: "http://unitsofmeasure.org", code: "{words}/min" },
    });
  }
  return obs;
}

// Screening-only, non-diagnostic conclusion by triage tier. PLACEHOLDER copy pending clinical sign-off.
const TIER_CONCLUSION: Record<number, string> = {
  0: "Screening did not indicate elevated risk. Routine monitoring suggested. Not a diagnosis.",
  1: "Screening suggests discussing memory with primary care; basic first-line workup is reasonable. Not a diagnosis.",
  2: "Screening suggests primary-care follow-up and first-line workup. Not a diagnosis.",
  3: "Screening indicates prompt clinical evaluation is warranted. Not a diagnosis.",
};

/** A FHIR DiagnosticReport summarising one completed screening, referencing its Observations. */
export function screeningToDiagnosticReport(screening: ClinicScreening, patientRef: string, obs: FhirResource[]): FhirResource | null {
  const r = (screening.result ?? null) as ScreeningResultShape | null;
  if (!r || screening.status !== "completed") return null;
  const when = screening.completedAt ?? screening.createdAt;
  const tier = typeof r.tier === "number" ? r.tier : null;
  return {
    resourceType: "DiagnosticReport",
    id: `${screening.id}-report`,
    status: "final",
    category: [coding("cognitive", "Cognitive screening")],
    code: coding("brain-health-screening", "Brain-health screening summary"),
    subject: { reference: `Patient/${patientRef}` },
    effectiveDateTime: when,
    result: obs.map((o) => ({ reference: `Observation/${o.id}` })),
    conclusion: tier != null ? TIER_CONCLUSION[tier] ?? "Screening completed. Not a diagnosis." : "Screening completed. Not a diagnosis.",
  };
}

/** Build a FHIR collection Bundle: the Patient + a DiagnosticReport + Observations per completed screening. */
export function toFhirBundle(patient: ClinicPatient, screenings: ClinicScreening[]): FhirBundle {
  const entry: FhirBundle["entry"] = [{ resource: patientToFhir(patient), fullUrl: `Patient/${patient.id}` }];
  for (const s of screenings) {
    const obs = screeningToObservations(s, patient.id);
    const report = screeningToDiagnosticReport(s, patient.id, obs);
    if (report) entry.push({ resource: report, fullUrl: `DiagnosticReport/${report.id}` });
    for (const o of obs) entry.push({ resource: o, fullUrl: `Observation/${o.id}` });
  }
  return { resourceType: "Bundle", type: "collection", entry };
}

/** Wrap a collection bundle's resources as a FHIR transaction (for POSTing to a FHIR server). */
export function toTransactionBundle(bundle: FhirBundle): FhirBundle {
  return {
    resourceType: "Bundle",
    type: "transaction",
    entry: bundle.entry.map((e) => ({
      resource: e.resource,
      request: { method: "PUT", url: `${e.resource.resourceType}/${e.resource.id}` },
    })),
  };
}

export interface FhirPushResult {
  ok: boolean;
  status: number;
  detail?: string;
}

/**
 * Pluggable FHIR client. A live SMART-on-FHIR integration implements this against the hospital's
 * server (with its OAuth token); the export path works without one.
 */
export interface FhirClient {
  pushBundle(bundle: FhirBundle): Promise<FhirPushResult>;
}

/** HTTP FHIR client — POSTs a transaction bundle to a base FHIR server URL (optional bearer token). */
export class HttpFhirClient implements FhirClient {
  constructor(private readonly baseUrl: string, private readonly token?: string) {}
  async pushBundle(bundle: FhirBundle): Promise<FhirPushResult> {
    const res = await fetch(this.baseUrl.replace(/\/$/, "") + "/", {
      method: "POST",
      headers: {
        "content-type": "application/fhir+json",
        accept: "application/fhir+json",
        ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
      },
      body: JSON.stringify(toTransactionBundle(bundle)),
    });
    return { ok: res.ok, status: res.status, detail: res.ok ? undefined : await res.text().catch(() => undefined) };
  }
}
