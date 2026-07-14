import type { CalibrationSample, SignalOutcome } from "@dp/contracts";

/**
 * The read side of the calibration loop: a store that yields each labeled screening as a raw
 * `{ result, outcome }` pair for {@link workupToCalibrationSample} to de-identify. Declared here (the
 * shared calibration-sample module) so `calibration-status` and `calibration-refresh` share one
 * definition instead of duplicating it.
 */
export interface WorkupOutcomeSource {
  listWorkupOutcomesForCalibration(): Promise<Array<{ result: unknown; outcome: string }>>;
}

/**
 * Turn a clinician's WORKUP OUTCOME (the reference-standard label) plus the screening's per-signal
 * outcomes into a labeled {@link CalibrationSample} — the record the calibration loop
 * (`fitCalibration`) consumes to replace the engine's placeholder likelihood ratios with measured
 * ones. This is the "prospective" arm of the loop: the platform's own consented clinician follow-up,
 * the complement to an externally-labeled dataset (NACC/ADNI/OASIS) mapped onto the same fields.
 *
 * De-identified by construction: only the per-signal pos/neg outcomes + the coarse label leave here.
 * No patient/org id, no MRN, no free text (the imaging note never travels), so the materialized
 * calibration_samples row carries nothing that re-identifies a person.
 *
 * TARGET CONDITION — PLACEHOLDER, pending clinical sign-off. The label maps the clinician's five-way
 * determination onto the binary the fitter needs. The target is taken to be NEURODEGENERATIVE
 * cognitive impairment (MCI or dementia):
 *   - no_impairment → non-case
 *   - reversible    → non-case  (real symptoms, but a treatable/non-degenerative cause — B12, thyroid,
 *                                depression; the screen "hitting" here is a routing win, but it is NOT
 *                                the degenerative target, so for LR estimation it counts as a non-case)
 *   - mci           → case      (the early-detection target the screen exists to catch)
 *   - dementia      → case
 *   - pending / anything else → NO sample (no reference label yet — never impute one)
 * The mci-is-a-case and reversible-is-a-non-case boundaries are CLINICAL DECISIONS. They live here as
 * a documented placeholder like every other cutoff in the engine and MUST be reviewed before any
 * fitted output is trusted. Changing this mapping re-labels the whole prospective set on the next
 * refresh (the dataset is derived, not accumulated), so a reviewer can revise it without data loss.
 */
const CASE_BY_OUTCOME: Record<string, boolean> = {
  no_impairment: false,
  reversible: false,
  mci: true,
  dementia: true,
  // pending (and any unlisted value) is intentionally absent → treated as unlabeled.
};

export const PROSPECTIVE_SOURCE = "prospective";

export function workupToCalibrationSample(result: unknown, outcome: string): CalibrationSample | null {
  const caseStatus = CASE_BY_OUTCOME[outcome];
  if (caseStatus === undefined) return null; // pending / unlabeled — no reference label, no sample

  const r = (result && typeof result === "object" ? result : {}) as Record<string, unknown>;
  const signals: Record<string, SignalOutcome> = {};

  // Primary cognitive (memory) signal — the one already driving the deterministic tier. Defined on
  // every completed screening.
  if (typeof r.testPositive === "boolean") signals.cognitive = r.testPositive ? "pos" : "neg";

  // Supplementary domain signals — recorded ONLY when the domain was administered and interpretable
  // (fusionOutcome non-null). A missing/uninterpretable domain is omitted, never imputed (this mirrors
  // fitCalibration, which drops undefined signals from the 2x2 rather than guessing).
  const domains = (r.domains && typeof r.domains === "object" ? r.domains : {}) as Record<string, { fusionOutcome?: unknown } | null>;
  const clock = domains.visuospatial?.fusionOutcome;
  if (clock === "pos" || clock === "neg") signals.clock = clock;
  const speed = domains.processingSpeed?.fusionOutcome;
  if (speed === "pos" || speed === "neg") signals.speed = speed;

  // Informant AD8 (entered by the clinician from the informant interview), when recorded. Independent
  // of the self-report signals, so it earns its own 2x2 column.
  const informant = (r.informant && typeof r.informant === "object" ? r.informant : {}) as { ad8?: { positive?: unknown } | null };
  const ad8Positive = informant.ad8?.positive;
  if (typeof ad8Positive === "boolean") signals.ad8 = ad8Positive ? "pos" : "neg";

  if (Object.keys(signals).length === 0) return null; // no usable signal — nothing to learn from

  return {
    caseStatus,
    // Honest provenance: a single clinician's determination (informed by the workup), the lowest of
    // the quality tiers the contract names (biomarker > clinical_consensus > single_clinician), so a
    // future weighting step can discount it against biomarker-confirmed samples.
    referenceStandard: "clinician_workup",
    signals,
    source: PROSPECTIVE_SOURCE,
  };
}
