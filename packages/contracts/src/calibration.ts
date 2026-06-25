/**
 * Calibration dataset (the calibration loop, first-class per CLAUDE.md). A labeled record links
 * a screening profile's per-signal OUTCOMES to a reference-standard DIAGNOSIS, so the engine's
 * placeholder priors / likelihood ratios / cutoffs can be FITTED and versioned instead of guessed.
 *
 * Sources: a public labeled dataset (NACC, ADNI, OASIS, DementiaBank/ADReSS) mapped onto these
 * fields, OR the platform's own prospective outcomes once consented clinician follow-up exists.
 * Backend-only data (no app-role grant) — see migration 0010.
 */
export type SignalOutcome = "pos" | "neg";

export interface CalibrationSample {
  /** Reference-standard label: does the person have the target condition (the ground truth)? */
  caseStatus: boolean;
  /** How the label was established — quality matters: biomarker > clinical_consensus > single_clinician. */
  referenceStandard: string;
  /** Per-signal screening outcomes, e.g. { cognitive: "pos", speech: "neg", ad8: "pos", faq: "neg" }. */
  signals: Record<string, SignalOutcome>;
  /** Dataset / cohort provenance, e.g. "NACC", "ADNI", "prospective". */
  source?: string;
}

export interface CalibrationStore {
  add(sample: CalibrationSample): Promise<void>;
  all(): Promise<CalibrationSample[]>;
  count(): Promise<number>;
}
