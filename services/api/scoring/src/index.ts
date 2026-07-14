import type { Intake, ScoreResult, Target, Test } from "@dp/contracts";
import { checkEligibility } from "./eligibility.js";
import { computePostTest, computePreTest } from "./scoring.js";

export { checkEligibility } from "./eligibility.js";
export {
  computeMultiplier,
  multiplierParts,
  computePostTest,
  computePreTest,
  computeConfirmatory,
  insightDiscrepancy,
  type ConfirmatoryResult,
  type MultiplierPart,
} from "./scoring.js";
export { stage1Outcome, type Stage1Outcome } from "@dp/config";
export {
  scoreWordRecall,
  isRecallPositive,
  recallForm,
  scoreSerialSevens,
  scoreAssociativeRecall,
  isAssociativePositive,
  associativeForm,
  scoreMiniCog,
  serialClockNormal,
  type RecallScore,
  type SerialScore,
  type AssociativePair,
  type MiniCogResult,
} from "./cognitive.js";
export {
  scoreInstrument,
  scoreAD8,
  scoreFAQ,
  scoreIQCODE,
  scorePHQ2,
  scorePHQ9,
  scoreGPCOG,
  type InstrumentResult,
} from "./instruments.js";
export {
  fitCalibration,
  type CalibrationReport,
  type SignalCalibration,
  type FitOptions,
} from "./calibration.js";
export {
  explainScreening,
  explainMultiplier,
  type ScreeningTrace,
  type TraceFactor,
} from "./explain.js";

/**
 * End-to-end intake scoring (scoring spec §9 reference implementation).
 *
 *   1. Hard gates first — may BLOCK or DIVERT before any scoring.
 *   2. Age anchor × capped risk multipliers -> pre-test probability.
 *   3. If the cognitive test has run, apply the likelihood-ratio update
 *      and return the routing tier; otherwise return the pre-test stage.
 *
 * Pure function over the versioned config — no I/O, no side effects. This is the
 * synchronous in-request computation the Node API layer runs (system-arch §4.1).
 */
export function scoreIntake(
  intake: Intake,
  options: {
    target?: Target;
    test?: Test;
    /** null/undefined = test has not run yet; return the pre-test stage. */
    testPositive?: boolean | null;
    version?: string;
  } = {},
): ScoreResult {
  const gate = checkEligibility(intake);
  if (gate.status !== "PASS") return gate;

  if (options.testPositive === null || options.testPositive === undefined) {
    return computePreTest(intake, { target: options.target, version: options.version });
  }

  return computePostTest(intake, options.testPositive, {
    target: options.target,
    test: options.test,
    version: options.version,
  });
}
