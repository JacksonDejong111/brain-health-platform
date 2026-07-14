import type { CalibrationSample } from "@dp/contracts";
import { getGovernanceConfig } from "@dp/config";

/**
 * Calibration fitter — turns labeled samples (per-signal outcome -> reference diagnosis) into
 * empirical priors and likelihood ratios, the candidate values that replace the placeholders in
 * the scoring config. Pure function over the dataset; the output is a SHADOW candidate pending
 * clinical sign-off, never auto-applied.
 *
 * Estimates use the Haldane-Anscombe 0.5 correction so an empty 2x2 cell doesn't yield 0 or
 * Infinity — standard practice for likelihood-ratio estimation from sparse data.
 */
export interface SignalCalibration {
  sensitivity: number;
  specificity: number;
  lrPos: number;
  lrNeg: number;
  counts: { truePos: number; falseNeg: number; trueNeg: number; falsePos: number };
}

export interface CalibrationReport {
  /** Total labeled samples. */
  n: number;
  cases: number;
  /** Empirical prevalence IN THIS DATASET — not the deployment base rate (see warnings). */
  prevalence: number;
  perSignal: Record<string, SignalCalibration>;
  warnings: string[];
}

export interface FitOptions {
  /** Minimum raw count per 2x2 cell before an estimate is considered stable. */
  minPerCell?: number;
}

const round = (x: number, dp = 3): number => Math.round(x * 10 ** dp) / 10 ** dp;

export function fitCalibration(samples: CalibrationSample[], options: FitOptions = {}): CalibrationReport {
  // Statistical thresholds live in versioned config (CLAUDE.md constraint 9); a caller may still
  // override minPerCell explicitly (tests do). All PLACEHOLDERS pending statistical sign-off.
  const fit = getGovernanceConfig().CALIBRATION_FIT;
  const minPerCell = options.minPerCell ?? fit.MIN_PER_CELL;
  const n = samples.length;
  const cases = samples.filter((s) => s.caseStatus).length;
  const warnings: string[] = [];

  if (n === 0) {
    return { n: 0, cases: 0, prevalence: 0, perSignal: {}, warnings: ["No calibration samples — nothing to fit."] };
  }

  const prevalence = cases / n;
  if (prevalence >= fit.ENRICHED_PREVALENCE_WARN) {
    warnings.push(
      `Dataset prevalence is ${round(prevalence * 100, 1)}% — likely an enriched/clinical sample. LRs transport, ` +
        `but do NOT use this as the deployment prior; PPV/NPV must be recomputed at the true community base rate.`,
    );
  }
  if (n < fit.SMALL_N_WARN) warnings.push(`Only ${n} samples — estimates are unstable; treat as provisional.`);

  const signalNames = [...new Set(samples.flatMap((s) => Object.keys(s.signals)))].sort();
  const perSignal: Record<string, SignalCalibration> = {};

  for (const signal of signalNames) {
    let truePos = 0;
    let falseNeg = 0;
    let trueNeg = 0;
    let falsePos = 0;
    for (const s of samples) {
      const outcome = s.signals[signal];
      if (outcome === undefined) continue; // missing signal omitted, never imputed
      const positive = outcome === "pos";
      if (s.caseStatus) positive ? truePos++ : falseNeg++;
      else positive ? falsePos++ : trueNeg++;
    }

    // Haldane-Anscombe 0.5 correction on each rate.
    const sensitivity = (truePos + 0.5) / (truePos + falseNeg + 1);
    const specificity = (trueNeg + 0.5) / (trueNeg + falsePos + 1);
    const lrPos = sensitivity / (1 - specificity);
    const lrNeg = (1 - sensitivity) / specificity;

    if (Math.min(truePos, falseNeg, trueNeg, falsePos) < minPerCell) {
      warnings.push(`Signal "${signal}" has a 2x2 cell below ${minPerCell}; its LR is provisional.`);
    }

    perSignal[signal] = {
      sensitivity: round(sensitivity),
      specificity: round(specificity),
      lrPos: round(lrPos, 2),
      lrNeg: round(lrNeg, 2),
      counts: { truePos, falseNeg, trueNeg, falsePos },
    };
  }

  return { n, cases, prevalence: round(prevalence), perSignal, warnings };
}
