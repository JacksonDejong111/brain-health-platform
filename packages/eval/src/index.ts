import { getScoringConfig } from "@dp/config";
import { DEFAULT_PARAMS, generateCohort, type CohortParams } from "./cohort.js";
import { summarizeCrossSectional, type CrossSectionalReport } from "./run.js";
import { runRobustness, type ScenarioResult } from "./robustness.js";
import { runCalibrationEval, type CalibrationEvalReport } from "./calibration-eval.js";

export * from "./cohort.js";
export * from "./metrics.js";
export * from "./run.js";
export * from "./robustness.js";
export * from "./calibration-eval.js";

const DISCLAIMER =
  "DESIGN VERIFICATION + FACE VALIDITY ONLY — NOT CLINICAL VALIDATION. The cohort is synthetic; " +
  "ground-truth labels are generated, not real diagnoses. These results show that the routing engine " +
  "behaves as specified end-to-end, what its operating point looks like at a realistic base rate, and " +
  "how it degrades when its own assumptions (signal independence, calibrated LRs, clean labels) are " +
  "violated. Real sensitivity/specificity against actual dementia requires labeled clinical outcomes " +
  "fed through the calibration loop. All engine constants remain placeholders pending calibration + " +
  "clinical sign-off.";

export interface FullEvalReport {
  meta: {
    disclaimer: string;
    scoringConfigVersion: string;
    cohort: CohortParams;
    engineAssumptions: {
      ruleOutCut: number;
      stage1RuleInCut: number;
      ruleInCut: number;
      cognitiveLr: { pos: number; neg: number };
      confirmatoryLr: { pos: number; neg: number };
      speedLr: { pos: number; neg: number };
    };
  };
  crossSectional: CrossSectionalReport;
  robustness: ScenarioResult[];
  calibration: CalibrationEvalReport;
}

export function runFullEval(params: CohortParams = DEFAULT_PARAMS): FullEvalReport {
  const config = getScoringConfig();
  const crossSectional = summarizeCrossSectional(generateCohort(params));
  const robustness = runRobustness(params);
  const calibration = runCalibrationEval(params);

  return {
    meta: {
      disclaimer: DISCLAIMER,
      scoringConfigVersion: config.version,
      cohort: params,
      engineAssumptions: {
        ruleOutCut: config.zones.RULE_OUT_CUT,
        stage1RuleInCut: config.zones.STAGE1_RULE_IN_CUT,
        ruleInCut: config.zones.RULE_IN_CUT,
        cognitiveLr: config.lr.mini_cog.dementia!,
        confirmatoryLr: config.confirmatory.lr.dementia,
        speedLr: config.fusion.lr_speed,
      },
    },
    crossSectional,
    robustness,
    calibration,
  };
}
