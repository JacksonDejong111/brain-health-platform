import type { CalibrationSample } from "@dp/contracts";
import { getScoringConfig } from "@dp/config";
import { fitCalibration } from "@dp/scoring";
import { DEFAULT_PARAMS, generateCohort, type CohortParams } from "./cohort.js";
import { round } from "./metrics.js";

/**
 * Calibration-recovery demo. Proves the placeholder→measured path is real and wired: we feed the
 * synthetic cohort (whose TRUE per-signal LRs are known and DIFFER from the engine's placeholders)
 * into the actual fitCalibration() loop and show it recovers the true LRs — i.e. given real labeled
 * outcomes, the same loop would replace the placeholders with measured numbers.
 */
export interface SignalRecovery {
  signal: string;
  assumedLrPos: number;
  assumedLrNeg: number;
  trueLrPos: number;
  trueLrNeg: number;
  recoveredLrPos: number;
  recoveredLrNeg: number;
}

export interface CalibrationEvalReport {
  n: number;
  trueCases: number;
  /**
   * Dataset prevalence. There is no "true vs fitted" split to report here: the fitter derives
   * prevalence by counting the same labels that give trueCases, so a fitted figure would be
   * identical by construction. The genuine recovery story lives in `signals` (per-signal LRs),
   * where the fitter estimates from the 2x2 and CAN differ from the cohort's true LRs.
   */
  prevalence: number;
  signals: SignalRecovery[];
  warnings: string[];
}

const lrPos = (t: { sens: number; spec: number }): number => t.sens / (1 - t.spec);
const lrNeg = (t: { sens: number; spec: number }): number => (1 - t.sens) / t.spec;

export function runCalibrationEval(base: CohortParams = DEFAULT_PARAMS): CalibrationEvalReport {
  // Give speech + speed full coverage here so the fitter has populated signals to recover.
  const params: CohortParams = {
    ...base,
    seed: base.seed + 7,
    speech: { sens: 0.7, spec: 0.78, coverage: 1 },
    speed: base.speed ?? { sens: 0.6, spec: 0.72, coverage: 1 },
  };
  const people = generateCohort(params);

  const samples: CalibrationSample[] = people.map((p) => ({
    caseStatus: p.trueCase,
    referenceStandard: "synthetic",
    signals: {
      cognitive: p.cognitivePositive ? "pos" : "neg",
      ...(p.speech ? { speech: p.speech } : {}),
      ...(p.speed ? { processing_speed: p.speed } : {}),
    },
    source: "synthetic-cohort",
  }));

  const report = fitCalibration(samples);
  const config = getScoringConfig();
  const cogAssumed = config.lr.mini_cog.dementia!;
  const speechAssumed = config.fusion.lr_speech;
  const speedAssumed = config.fusion.lr_speed;

  const signals: SignalRecovery[] = [];
  const cog = report.perSignal["cognitive"];
  if (cog) {
    signals.push({
      signal: "cognitive (Mini-Cog)",
      assumedLrPos: cogAssumed.pos,
      assumedLrNeg: cogAssumed.neg,
      trueLrPos: round(lrPos(params.cognitive), 2),
      trueLrNeg: round(lrNeg(params.cognitive), 2),
      recoveredLrPos: round(cog.lrPos, 2),
      recoveredLrNeg: round(cog.lrNeg, 2),
    });
  }
  const sp = report.perSignal["speech"];
  if (sp && params.speech) {
    signals.push({
      signal: "speech",
      assumedLrPos: speechAssumed.pos,
      assumedLrNeg: speechAssumed.neg,
      trueLrPos: round(lrPos(params.speech), 2),
      trueLrNeg: round(lrNeg(params.speech), 2),
      recoveredLrPos: round(sp.lrPos, 2),
      recoveredLrNeg: round(sp.lrNeg, 2),
    });
  }
  const spd = report.perSignal["processing_speed"];
  if (spd && params.speed) {
    signals.push({
      signal: "processing_speed",
      assumedLrPos: speedAssumed.pos,
      assumedLrNeg: speedAssumed.neg,
      trueLrPos: round(lrPos(params.speed), 2),
      trueLrNeg: round(lrNeg(params.speed), 2),
      recoveredLrPos: round(spd.lrPos, 2),
      recoveredLrNeg: round(spd.lrNeg, 2),
    });
  }

  return {
    n: report.n,
    trueCases: report.cases,
    prevalence: round(report.prevalence),
    signals,
    warnings: report.warnings,
  };
}
