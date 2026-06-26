/**
 * Maps the clinical questionnaire's self-report answers onto the deterministic engine, exactly like
 * the conversational flow does — the LLM is not involved. Produces the risk tier, pre/post-test
 * probability, and the contributing-factor trace that the doctor dashboard presents as the analysis.
 */
import {
  computePostTest,
  explainScreening,
  isRecallPositive,
  recallForm,
  scoreWordRecall,
  type ScreeningTrace,
} from "@dp/scoring";
import type { AgeBand, CardiometabolicCode, Intake, Tier, Zone } from "@dp/contracts";

export interface QuestionnaireAnswers {
  sex?: "M" | "F" | "other";
  educationYears?: number;
  memoryConcern?: "none" | "mild" | "definite";
  familyHistory?: "yes" | "no";
  functionalDifficulty?: "none" | "one" | "multi";
  conditions?: string[];
  hearing?: "untreated" | "ok";
  phq2LittleInterest?: number;
  phq2Down?: number;
  recalledWords?: string[];
}

export interface QuestionnaireResult {
  tier: Tier;
  zone: Zone;
  preTestProb: number;
  postTestProb: number;
  testPositive: boolean;
  recall: { correct: number; total: number };
  mood: { phq2: number; positive: boolean };
  trace: ScreeningTrace;
}

/** Fixed recall form for the scaffold (PLACEHOLDER — a calibrated rotation comes later). */
export const RECALL_FORM_INDEX = 0;
export const recallWords = (): string[] => recallForm(RECALL_FORM_INDEX);

export function buildIntake(answers: QuestionnaireAnswers, ageBand: AgeBand | null): Intake {
  const conditions = answers.conditions ?? [];
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  return {
    ageBand,
    scd:
      answers.memoryConcern === "definite"
        ? "scd_definite"
        : answers.memoryConcern === "mild"
          ? "scd_mild"
          : "scd_none",
    // Self-screen: no informant report, so this signal is neutral (it's modeled in the prior only).
    informant: "inf_none",
    functional:
      answers.functionalDifficulty === "multi"
        ? "func_multi"
        : answers.functionalDifficulty === "one"
          ? "func_one"
          : "func_none",
    famhx: answers.familyHistory === "yes" ? "famhx_yes" : "famhx_no",
    cardiometabolic: conditions.filter(
      (c): c is CardiometabolicCode => c === "hypertension" || c === "diabetes",
    ),
    hearing: answers.hearing === "untreated" ? "hearing_untreated" : "hearing_ok",
    educationYears: typeof answers.educationYears === "number" ? answers.educationYears : null,
    sex: answers.sex ?? null,
    acuteOnset: false,
    lowLanguageFluency: false,
    sensoryBlock: false,
    moodScreenPositive: phq2 >= 3,
  };
}

export function scoreQuestionnaire(
  answers: QuestionnaireAnswers,
  ageBand: AgeBand | null,
): QuestionnaireResult {
  const intake = buildIntake(answers, ageBand);
  const target = recallWords();
  const recalled = (answers.recalledWords ?? []).filter((w): w is string => typeof w === "string");
  const recall = scoreWordRecall(target, recalled);
  const testPositive = isRecallPositive(recall.correct);
  const post = computePostTest(intake, testPositive);
  const trace = explainScreening(intake, { testPositive });
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  return {
    tier: post.tier,
    zone: post.zone,
    preTestProb: post.preTestProb,
    postTestProb: post.postTestProb,
    testPositive,
    recall: { correct: recall.correct, total: recall.total },
    mood: { phq2, positive: phq2 >= 3 },
    trace,
  };
}
