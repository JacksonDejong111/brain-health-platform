// Comprehensive per-screening CSV export for the clinical product — one row per screening, tidy/long
// so it pivots + charts cleanly in Excel. A STABLE core of explicit columns (so trend formulas don't
// break) plus a DYNAMIC flatten of the raw questionnaire answers (`answer_<field>`), so when the
// questionnaire's questions change the new fields appear as columns automatically. PHI — export is
// audited + org-scoped by the caller.
import type { ClinicExportRow } from "@dp/db";

type Getter = (r: ClinicExportRow) => unknown;

const bool = (v: unknown): string => (v == null ? "" : v ? "TRUE" : "FALSE");
const pct = (v: unknown): string => (typeof v === "number" ? String(Math.round(v * 100)) : "");
const obj = (r: ClinicExportRow, k: "result" | "consent"): Record<string, unknown> =>
  (r[k] && typeof r[k] === "object" ? (r[k] as Record<string, unknown>) : {});
const nested = (o: Record<string, unknown>, k: string): Record<string, unknown> =>
  (o[k] && typeof o[k] === "object" ? (o[k] as Record<string, unknown>) : {});
// Multi-domain assessment lives under result.domains (brief v3). Helpers to reach each domain safely.
const domains = (r: ClinicExportRow): Record<string, unknown> => nested(obj(r, "result"), "domains");
const domain = (r: ClinicExportRow, k: string): Record<string, unknown> => nested(domains(r), k);

// Stable, explicit columns. Order here is the column order in the file.
const CORE: Array<[string, Getter]> = [
  ["patient_id", (r) => r.patientId],
  ["mrn", (r) => r.mrn],
  ["patient_label", (r) => r.patientLabel],
  ["date_of_birth", (r) => r.patientDob],
  ["screening_id", (r) => r.id],
  ["created_at", (r) => r.createdAt],
  ["completed_at", (r) => r.completedAt],
  ["status", (r) => r.status],
  ["disposition", (r) => r.disposition],
  ["consent_withdrawn_at", (r) => r.consentWithdrawnAt],
  ["consent_accepted", (r) => bool(obj(r, "consent").accepted)],
  ["consent_secondary_use", (r) => bool(obj(r, "consent").secondaryUse)],
  ["consent_version", (r) => obj(r, "consent").version],
  ["tier", (r) => obj(r, "result").tier],
  ["zone", (r) => obj(r, "result").zone],
  ["pretest_prob_pct", (r) => pct(obj(r, "result").preTestProb)],
  ["posttest_prob_pct", (r) => pct(obj(r, "result").postTestProb)],
  ["test_positive", (r) => bool(obj(r, "result").testPositive)],
  ["recommendation", (r) => obj(r, "result").recommendation],
  ["mood_likely_explanation", (r) => bool(obj(r, "result").moodLikelyExplanation)],
  ["worried_well_pattern", (r) => bool(nested(obj(r, "result"), "worriedWell").isPattern)],
  ["validity_quality", (r) => nested(obj(r, "result"), "validity").quality],
  ["validity_flags", (r) => { const f = nested(obj(r, "result"), "validity").flags; return Array.isArray(f) ? f.join("; ") : ""; }],
  ["memory_encoding", (r) => nested(obj(r, "result"), "memory").encoding],
  ["memory_free_recall", (r) => nested(obj(r, "result"), "memory").freeRecall],
  ["memory_total_recall", (r) => nested(obj(r, "result"), "memory").totalRecall],
  ["memory_cued_recovery", (r) => nested(obj(r, "result"), "memory").cuedRecovery],
  // FCSRT-style discriminating features (Priority 2): cueing benefit/index, intrusions, recall-vs-recognition gap.
  ["memory_cueing_benefit", (r) => nested(obj(r, "result"), "memory").cueingBenefit],
  ["memory_cueing_index", (r) => nested(obj(r, "result"), "memory").cueingIndex],
  ["memory_intrusions", (r) => nested(obj(r, "result"), "memory").intrusions],
  ["memory_recognition_minus_recall", (r) => nested(obj(r, "result"), "memory").recognitionMinusRecall],
  ["memory_max", (r) => nested(obj(r, "result"), "memory").max],
  ["memory_pattern", (r) => nested(obj(r, "result"), "memory").pattern],
  // Memory recognition trial + the storage/retrieval FUSION pattern (brief v3 / research SYNTHESIS).
  ["recognition_hits", (r) => nested(domain(r, "memory"), "recognition").hits],
  ["recognition_false_alarms", (r) => nested(domain(r, "memory"), "recognition").falseAlarms],
  ["recognition_preserved", (r) => bool(nested(domain(r, "memory"), "recognition").preserved)],
  ["memory_fusion_pattern", (r) => domain(r, "memory").fusionPattern],
  // Clock-drawing (visuospatial + executive).
  ["clock_administered", (r) => bool(domain(r, "visuospatial").administered)],
  ["clock_attempted", (r) => bool(domain(r, "visuospatial").attempted)],
  ["clock_outcome", (r) => domain(r, "visuospatial").fusionOutcome],
  ["clock_strokes", (r) => domain(r, "visuospatial").strokeCount],
  ["clock_coverage", (r) => domain(r, "visuospatial").coverage],
  ["clock_hesitations", (r) => domain(r, "visuospatial").hesitations],
  ["clock_elapsed_ms", (r) => domain(r, "visuospatial").elapsedMs],
  // Processing speed (SDMT-style) — the vascular/subcortical/mixed detector.
  ["speed_administered", (r) => bool(domain(r, "processingSpeed").administered)],
  ["speed_attempted", (r) => domain(r, "processingSpeed").attempted],
  ["speed_correct", (r) => domain(r, "processingSpeed").correct],
  ["speed_expected", (r) => domain(r, "processingSpeed").expected],
  ["speed_z", (r) => domain(r, "processingSpeed").z],
  ["speed_outcome", (r) => domain(r, "processingSpeed").fusionOutcome],
  ["speed_elapsed_ms", (r) => domain(r, "processingSpeed").elapsedMs],
  // Trail Making (executive / set-shifting). Raw-B cols (z/outcome) are supplementary display only; the
  // FUSED executive signal is the B-minus-A CONTRAST (contrast_z / contrast_outcome).
  ["executive_administered", (r) => bool(domain(r, "executive").administered)],
  ["executive_a_seconds", (r) => domain(r, "executive").aSeconds],
  ["executive_b_seconds", (r) => domain(r, "executive").bSeconds],
  ["executive_b_minus_a", (r) => domain(r, "executive").bMinusA],
  ["executive_b_errors", (r) => domain(r, "executive").bErrors],
  ["executive_z", (r) => domain(r, "executive").z],
  ["executive_outcome", (r) => domain(r, "executive").fusionOutcome],
  ["executive_expected_b_minus_a", (r) => domain(r, "executive").expectedBMinusASeconds],
  ["executive_contrast_z", (r) => domain(r, "executive").contrastZ],
  ["executive_contrast_outcome", (r) => domain(r, "executive").contrastOutcome],
  // Cross-domain coherence + the exact fusion signals that updated the model (source:LR pairs).
  ["coherent_profile", (r) => bool(domains(r).coherentProfile)],
  ["fusion_signals", (r) => {
    const raw = (obj(r, "result") as { fusionSignals?: unknown }).fusionSignals;
    const arr = Array.isArray(raw) ? (raw as Array<{ source?: unknown; lr?: unknown }>) : [];
    return arr.map((s) => `${String(s.source)}:${Number(s.lr)}`).join("; ");
  }],
  ["fluency_count", (r) => nested(obj(r, "result"), "fluency").count],
  ["fluency_expected_mean", (r) => nested(obj(r, "result"), "fluency").expectedMean],
  ["fluency_z", (r) => nested(obj(r, "result"), "fluency").z],
  ["fluency_band", (r) => nested(obj(r, "result"), "fluency").band],
  // Naming (confrontation/responsive, anomia) — supplementary, NOT fused (like fluency/executive).
  ["naming_count", (r) => nested(obj(r, "result"), "naming").count],
  ["naming_total", (r) => nested(obj(r, "result"), "naming").total],
  ["naming_z", (r) => nested(obj(r, "result"), "naming").z],
  ["naming_band", (r) => nested(obj(r, "result"), "naming").band],
  // Prognostic monitoring-risk stratum (clinician-only; drives re-screen cadence; rule-out screens only).
  ["monitoring_risk", (r) => nested(obj(r, "result"), "monitoringRisk").stratum],
  // Clinician-only cognitive-profile read (impaired screens only): coarse cortical-amnestic vs subcortical/
  // dysexecutive LEAN + its confidence and the pole means. Decision support — NOT a diagnosis/subtype/stage.
  ["profile_lean", (r) => nested(nested(obj(r, "result"), "cognitiveProfile"), "lean").label],
  ["profile_lean_score", (r) => nested(nested(obj(r, "result"), "cognitiveProfile"), "lean").score],
  ["profile_confidence", (r) => nested(nested(obj(r, "result"), "cognitiveProfile"), "lean").confidence],
  ["profile_amnestic_z", (r) => nested(nested(obj(r, "result"), "cognitiveProfile"), "lean").amnesticMean],
  ["profile_dysexecutive_z", (r) => nested(nested(obj(r, "result"), "cognitiveProfile"), "lean").dysexecutiveMean],
  // Rule-based safety (deterministic; orthogonal to the score): which categories fired + the surfaced one.
  ["safety_flags", (r) => {
    const f = nested(obj(r, "result"), "safety").flags;
    return Array.isArray(f) ? (f as Array<{ category?: unknown }>).map((x) => String(x.category)).join("; ") : "";
  }],
  ["safety_response_category", (r) => nested(nested(obj(r, "result"), "safety"), "response").category],
  ["safety_stop", (r) => bool(nested(obj(r, "result"), "safety").stopIntake)],
  ["mood_phq2", (r) => nested(obj(r, "result"), "mood").phq2],
  ["mood_positive", (r) => bool(nested(obj(r, "result"), "mood").positive)],
];

// Raw answer keys we already surface elsewhere OR that shouldn't be flattened as-is.
const ANSWER_SKIP = new Set(["consent"]);

const cell = (v: unknown): string => {
  if (v == null) return "";
  let s = Array.isArray(v) ? v.join("; ") : typeof v === "object" ? JSON.stringify(v) : String(v);
  // CSV/DDE formula-injection defense (audit): patient-typed free text (recall/fluency) flows into this
  // export unfiltered. A cell that starts with = + - @ (or a tab/CR trigger) is treated by Excel/Sheets
  // as a formula — prefix a single quote so it's forced to text. Applied BEFORE quoting.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Raw (unquoted) string form of a value — shared by the CSV and the .xlsx Data sheet. */
const raw = (v: unknown): string => {
  if (v == null) return "";
  return Array.isArray(v) ? v.join("; ") : typeof v === "object" ? JSON.stringify(v) : String(v);
};

/**
 * The full export as a plain string matrix — one header row + one row per screening, with the stable
 * CORE columns followed by the dynamic `answer_*` columns (union of answer keys across all rows, sorted).
 * The single source of truth for BOTH the CSV and the .xlsx Data sheet, so they never drift.
 */
export function buildExportMatrix(rows: ClinicExportRow[]): { header: string[]; rows: string[][] } {
  const answerKeys = new Set<string>();
  for (const r of rows) {
    if (r.answers && typeof r.answers === "object") {
      for (const k of Object.keys(r.answers as Record<string, unknown>)) if (!ANSWER_SKIP.has(k)) answerKeys.add(k);
    }
  }
  const dynamicKeys = [...answerKeys].sort();
  const header = [...CORE.map(([h]) => h), ...dynamicKeys.map((k) => `answer_${k}`)];
  const body = rows.map((r) => {
    const answers = (r.answers && typeof r.answers === "object" ? (r.answers as Record<string, unknown>) : {});
    return [...CORE.map(([, get]) => raw(get(r))), ...dynamicKeys.map((k) => raw(answers[k]))];
  });
  return { header, rows: body };
}

/** Build the CSV from the shared matrix (adds Excel/Sheets formula-injection quoting + a UTF-8 BOM). */
export function buildScreeningsCsv(rows: ClinicExportRow[]): string {
  const { header, rows: body } = buildExportMatrix(rows);
  const lines = [header.map(cell).join(",")];
  for (const r of body) lines.push(r.map(cell).join(","));
  // UTF-8 BOM so Excel renders accents correctly; CRLF line endings.
  return "﻿" + lines.join("\r\n");
}
