import { z } from "zod";
import {
  AGE_BANDS,
  CARDIOMETABOLIC_CODES,
  FAMHX_CODES,
  FUNCTIONAL_CODES,
  HEARING_CODES,
  INFORMANT_CODES,
  SCD_CODES,
  SEXES,
  TARGETS,
  TESTS,
  type Intake,
} from "@dp/contracts";

// Build zod enums from the contract's source-of-truth code arrays so the API
// can never drift from the scoring codes (questions §3 ↔ scoring spec §4).
const tuple = <T extends readonly [string, ...string[]]>(a: T) => a;

/**
 * Intake request body. `ageBand` is nullable — the client derives the band from
 * date of birth, and `null` signals below the age floor, which the eligibility
 * gate handles. Gate-input booleans default to false (the "no / not reported" answer).
 */
export const intakeBodySchema = z.object({
  ageBand: z.enum(tuple(AGE_BANDS)).nullable(),
  scd: z.enum(tuple(SCD_CODES)),
  informant: z.enum(tuple(INFORMANT_CODES)),
  functional: z.enum(tuple(FUNCTIONAL_CODES)),
  famhx: z.enum(tuple(FAMHX_CODES)),
  cardiometabolic: z.array(z.enum(tuple(CARDIOMETABOLIC_CODES))).default([]),
  hearing: z.enum(tuple(HEARING_CODES)),
  educationYears: z.number().int().min(0).max(30).nullable().default(null),
  sex: z.enum(tuple(SEXES)).nullable().default(null),
  acuteOnset: z.boolean().default(false),
  lowLanguageFluency: z.boolean().default(false),
  sensoryBlock: z.boolean().default(false),
  moodScreenPositive: z.boolean().default(false),
  // Optional scoring configuration; defaults applied downstream.
  target: z.enum(tuple(TARGETS)).optional(),
  test: z.enum(tuple(TESTS)).optional(),
});

export type IntakeBody = z.infer<typeof intakeBodySchema>;

/** Map the validated body to the scoring engine's Intake type. */
export function toIntake(body: IntakeBody): Intake {
  return {
    ageBand: body.ageBand,
    scd: body.scd,
    informant: body.informant,
    functional: body.functional,
    famhx: body.famhx,
    cardiometabolic: body.cardiometabolic,
    hearing: body.hearing,
    educationYears: body.educationYears,
    sex: body.sex,
    acuteOnset: body.acuteOnset,
    lowLanguageFluency: body.lowLanguageFluency,
    sensoryBlock: body.sensoryBlock,
    moodScreenPositive: body.moodScreenPositive,
  };
}

/**
 * Cognitive-test outcome. In production this is written asynchronously by the
 * analytics worker after feature extraction (system-arch §4.1 step 6); here the
 * client/caller submits the boolean result directly to drive the LR update.
 */
export const testResultBodySchema = z.object({
  testPositive: z.boolean(),
  /**
   * Stage-2 confirmatory test result (two-stage sequential screening). Supplied only on
   * the follow-up call, after a stage-1 positive returned `needs_confirmation`. Omitted on
   * the first call.
   */
  confirmatoryPositive: z.boolean().optional(),
});
export type TestResultBody = z.infer<typeof testResultBodySchema>;

/**
 * A conversational triage turn. `history` is the prior turn's returned history (the
 * server is stateless w.r.t. the conversation; the client passes it back). It is the
 * server's own prior output, so it's accepted as opaque message objects.
 */
export const chatBodySchema = z.object({
  message: z.string().min(1),
  history: z.array(z.unknown()).default([]),
  /** Conversation id from a prior turn; the server generates one on the first turn. */
  conversationId: z.string().uuid().optional(),
});
export type ChatBody = z.infer<typeof chatBodySchema>;

/**
 * A completed cognitive task (controlled task UI). The client submits the person's RAW answers;
 * the ENGINE scores them deterministically (constraint 4) and drives the two-stage result — the
 * LLM never decides whether the task "passed". `confirmatory*` is sent on the stage-2 re-submit
 * (after a stage-1 positive returned needs_confirmation), echoing stage-1 recall so the server
 * can finalize statelessly.
 */
export const cognitiveBodySchema = z.object({
  formIndex: z.number().int().min(0),
  // Associative cued recall (preferred): the person's answer to each attribute cue, in pair order.
  recalledAssociates: z.array(z.string()).optional(),
  // Legacy free recall (back-compat): the words the person reproduced.
  recalledWords: z.array(z.string()).optional(),
  serial: z
    .object({ responses: z.array(z.number()), elapsedMs: z.number().nonnegative().optional() })
    .optional(),
  confirmatoryFormIndex: z.number().int().min(0).optional(),
  confirmatoryRecalledAssociates: z.array(z.string()).optional(),
  confirmatoryRecalledWords: z.array(z.string()).optional(),
});
export type CognitiveBody = z.infer<typeof cognitiveBodySchema>;

/** One-time demographic profile — captured once, reused so the chat doesn't re-ask. */
export const profileBodySchema = z.object({
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD"),
  sex: z.enum(tuple(SEXES)),
  educationYears: z.number().int().min(0).max(30),
});
export type ProfileBody = z.infer<typeof profileBodySchema>;

/** Raw item responses for a validated instrument (AD8 booleans, FAQ/PHQ/GPCOG numbers). */
export const instrumentScoreBodySchema = z.object({
  responses: z.array(z.union([z.number(), z.boolean()])),
});
export type InstrumentScoreBody = z.infer<typeof instrumentScoreBodySchema>;

/**
 * A monitoring session upload (longitudinal-data-model §3). Quality gating
 * (§4) decides `qualityStatus`; only `valid` sessions enter the statistics.
 */
export const monitoringSessionBodySchema = z.object({
  sequenceIndex: z.number().int().min(1),
  phase: z.enum(["burnin", "monitoring"]),
  qualityStatus: z.enum(["pending", "valid", "discarded"]).default("valid"),
  device: z.string().optional(),
  startedAt: z.string().datetime(),
  taskResults: z
    .array(
      z.object({
        task: z.string().min(1),
        rawScore: z.number(),
        maxScore: z.number().positive(),
      }),
    )
    .min(1),
});
export type MonitoringSessionBody = z.infer<typeof monitoringSessionBodySchema>;
