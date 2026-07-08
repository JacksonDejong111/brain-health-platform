import type { CalibrationSample } from "@dp/contracts";
import { fitCalibration } from "@dp/scoring";
import { getGovernanceConfig, getScoringConfig } from "@dp/config";
import { workupToCalibrationSample } from "./calibration-sample.js";

/**
 * Live calibration status for the in-app (read-only) Calibration view — the "watch the numbers firm
 * up" surface. DERIVE-ON-READ: the clinician's workup outcome is already the source of truth on the
 * screening, so the candidate is computed fresh from current outcomes every time it's viewed — it is
 * automatically up to date after every save, with no CLI and no separate persistence step.
 *
 * Returns aggregate, de-identified statistics ONLY (counts + fitted likelihood ratios + warnings) — no
 * per-patient or per-org data — so it is safe to expose to a clinician even though the underlying pool
 * is population-level. Below CALIBRATION_MIN_DISPLAY_N labeled outcomes only the running count is
 * returned (a privacy floor + a "don't show meaningless fits" floor).
 *
 * This is the CANDIDATE only. It is never applied to the live scoring config here (CLAUDE.md: fitted
 * values are a shadow candidate pending clinical sign-off, never auto-applied). `current` is the live
 * placeholder shown alongside the candidate purely for comparison.
 */
export interface CalibrationSignalStatus {
  key: string;
  /** Whether this signal currently contributes a likelihood ratio to the live engine. */
  fused: boolean;
  candidate: {
    lrPos: number;
    lrNeg: number;
    sensitivity: number;
    specificity: number;
    counts: { truePos: number; falseNeg: number; trueNeg: number; falsePos: number };
  };
  /** The live placeholder LR for comparison (null when the signal isn't fused into the engine). */
  current: { lrPos: number; lrNeg: number } | null;
}

export interface CalibrationStatus {
  /** Labeled outcomes collected so far (the whole point of the "collecting…" state). */
  n: number;
  cases: number;
  prevalence: number;
  minDisplayN: number;
  /** True once n >= minDisplayN; only then are the candidate numbers shown. */
  ready: boolean;
  signals: CalibrationSignalStatus[];
  warnings: string[];
}

export interface WorkupOutcomeSource {
  listWorkupOutcomesForCalibration(): Promise<Array<{ result: unknown; outcome: string }>>;
}

/** Whether each signal is fused into the live engine, and its current placeholder LR (null = not fused). */
function currentLrs(): { fused: Record<string, boolean>; current: Record<string, { lrPos: number; lrNeg: number } | null> } {
  const s = getScoringConfig();
  const mc = s.lr?.mini_cog?.dementia;
  return {
    fused: { cognitive: true, clock: true, speed: true, ad8: false },
    current: {
      cognitive: mc ? { lrPos: mc.pos, lrNeg: mc.neg } : null,
      clock: { lrPos: s.fusion.lr_clock.pos, lrNeg: s.fusion.lr_clock.neg },
      speed: { lrPos: s.fusion.lr_speed.pos, lrNeg: s.fusion.lr_speed.neg },
      // Informant AD8 sits in the pre-test PRIOR (modeled once), not as a separate fused LR — so there
      // is no live LR to compare against. The candidate is still shown, flagged as not-fused.
      ad8: null,
    },
  };
}

export async function computeCalibrationStatus(clinicStore: WorkupOutcomeSource): Promise<CalibrationStatus> {
  const rows = await clinicStore.listWorkupOutcomesForCalibration();
  const samples = rows
    .map((r) => workupToCalibrationSample(r.result, r.outcome))
    .filter((s): s is CalibrationSample => s !== null);
  const report = fitCalibration(samples);
  const minDisplayN = getGovernanceConfig().CALIBRATION_MIN_DISPLAY_N;
  const ready = report.n >= minDisplayN;

  const { fused, current } = currentLrs();
  const signals: CalibrationSignalStatus[] = ready
    ? Object.entries(report.perSignal).map(([key, sig]) => ({
        key,
        fused: fused[key] ?? false,
        candidate: {
          lrPos: sig.lrPos,
          lrNeg: sig.lrNeg,
          sensitivity: sig.sensitivity,
          specificity: sig.specificity,
          counts: sig.counts,
        },
        current: current[key] ?? null,
      }))
    : [];

  return {
    n: report.n,
    cases: report.cases,
    prevalence: report.prevalence,
    minDisplayN,
    ready,
    signals,
    warnings: ready ? report.warnings : [],
  };
}
