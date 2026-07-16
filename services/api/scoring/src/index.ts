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
  scoreNaming,
  isNamingPositive,
  namingForm,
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
  computePrognosis,
  type PrognosisInputs,
  type Prognosis,
  type PrognosisStratum,
} from "./prognosis.js";
export {
  computeCognitiveProfile,
  type CognitiveProfileInputs,
  type CognitiveProfile,
  type CognitiveProfileDomain,
  type CognitiveProfileLean,
  type ProfilePole,
  type ProfileSeverity,
  type ProfileLeanLabel,
  type ProfileConfidence,
} from "./cognitive-profile.js";
export {
  explainScreening,
  explainMultiplier,
  type ScreeningTrace,
  type TraceFactor,
} from "./explain.js";

/**
 * Single-stage intake scoring convenience: gates -> pre-test -> one post-test update.
 *
 *   1. Hard gates first — may BLOCK or DIVERT before any scoring.
 *   2. Age anchor × capped risk multipliers -> pre-test probability.
 *   3. If the cognitive test has run, apply the likelihood-ratio update
 *      and return the routing tier; otherwise return the pre-test stage.
 *
 * NOT the full end-to-end path (audit L25): the API scores in TWO stages — a sensitive
 * stage-1 (`stage1Outcome`) that clears most, then a distinct confirmatory stage
 * (`computeConfirmatory`) that alone can reach `rule_in`. This wrapper does a single
 * `computePostTest` and never escalates through the confirmatory gate, so use it only for the
 * one-shot case; the deployed reference is the two-stage flow in the server + orchestrator. It
 * DOES forward the optional §2/§v3 fusion signals so a caller that passes them isn't silently
 * scored cognitive-only. Pure function over the versioned config — no I/O, no side effects.
 */
export function scoreIntake(
  intake: Intake,
  options: {
    target?: Target;
    test?: Test;
    /** null/undefined = test has not run yet; return the pre-test stage. */
    testPositive?: boolean | null;
    version?: string;
    // Optional independent fusion signals (Amendments v3 §2 / multi-domain), forwarded verbatim to
    // computePostTest. All off by default, so a plain cognitive-only call is unchanged.
    speech?: "pos" | "neg";
    eyeTracking?: "pos" | "neg";
    memoryPattern?: "storage" | "retrieval";
    clock?: "pos" | "neg";
    speed?: "pos" | "neg";
    coherentProfile?: boolean;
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
    speech: options.speech,
    eyeTracking: options.eyeTracking,
    memoryPattern: options.memoryPattern,
    clock: options.clock,
    speed: options.speed,
    coherentProfile: options.coherentProfile,
  });
}
