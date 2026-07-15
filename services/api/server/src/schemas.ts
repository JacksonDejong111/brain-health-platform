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

/**
 * Patient clinical questionnaire answers (public, token-gated /screening/:token). Bounded on every
 * field (audit): a public endpoint must reject malformed/oversized input rather than 500 or burn CPU.
 * Word/recognition/fluency ENTRIES are length-capped so the O(n·m) fuzzy matcher can't be driven
 * quadratic by a giant "word"; clock strokes are count-capped. Unknown keys are stripped.
 */
const shortWord = z.string().max(100);
export const screeningAnswersBodySchema = z.object({
  sex: z.enum(tuple(SEXES)).optional(),
  educationYears: z.number().int().min(0).max(120).optional(),
  memoryConcern: z.enum(["none", "mild", "definite"]).optional(),
  familyHistory: z.enum(["yes", "no"]).optional(),
  functionalDifficulty: z.enum(["none", "one", "multi"]).optional(),
  conditions: z.array(z.string().max(50)).max(20).optional(),
  hearing: z.enum(["untreated", "ok"]).optional(),
  phq2LittleInterest: z.number().int().min(0).max(3).optional(),
  phq2Down: z.number().int().min(0).max(3).optional(),
  // Rule-based safety fields (deterministic). `selfHarm` is only sent when the sign-off-gated item is live.
  acuteOnset: z.boolean().optional(),
  operatingConcern: z.boolean().optional(),
  selfHarm: z.boolean().optional(),
  immediateCued: z.array(shortWord).max(10).optional(),
  freeRecall: z.array(shortWord).max(20).optional(),
  delayedCued: z.array(shortWord).max(10).optional(),
  recognition: z.array(shortWord).max(30).optional(),
  clock: z
    .object({
      strokes: z
        .array(z.array(z.object({ x: z.number(), y: z.number(), t: z.number() }).strip()).max(2000))
        .max(100)
        .optional(),
      width: z.number().positive().max(10000).optional(),
      height: z.number().positive().max(10000).optional(),
      elapsedMs: z.number().nonnegative().max(3_600_000).optional(),
    })
    .strip()
    .optional(),
  speed: z
    .object({
      responses: z
        .array(z.object({ symbol: z.string().max(8), answer: z.number(), t: z.number().optional() }).strip())
        .max(1000)
        .optional(),
      elapsedMs: z.number().nonnegative().max(3_600_000).optional(),
    })
    .strip()
    .optional(),
  trail: z
    .object({
      a: z
        .object({
          taps: z.array(z.object({ id: z.string().max(4), t: z.number() }).strip()).max(300).optional(),
          elapsedMs: z.number().nonnegative().max(3_600_000).optional(),
        })
        .strip()
        .optional(),
      b: z
        .object({
          taps: z.array(z.object({ id: z.string().max(4), t: z.number() }).strip()).max(300).optional(),
          elapsedMs: z.number().nonnegative().max(3_600_000).optional(),
        })
        .strip()
        .optional(),
    })
    .strip()
    .optional(),
  fluencyAnimals: z.array(z.string().max(50)).max(200).optional(),
  // Naming: one answer per shown item (positional). Capped like the other verbal tasks.
  naming: z.array(z.string().max(60)).max(40).optional(),
  freeRecallElapsedMs: z.number().nonnegative().max(3_600_000).optional(),
  delayMs: z.number().nonnegative().max(3_600_000).optional(),
  // Response latencies per recall/recognition task (Priority 3): time-on-task + time-to-first-response.
  latencies: z
    .record(
      z.string().max(20),
      z.object({
        elapsedMs: z.number().nonnegative().max(3_600_000).optional(),
        firstResponseMs: z.number().nonnegative().max(3_600_000).nullable().optional(),
      }),
    )
    .optional(),
  lang: z.string().max(5).optional(),
  consent: z
    .object({
      accepted: z.boolean().optional(),
      secondaryUse: z.boolean().optional(),
      audioRecording: z.boolean().optional(),
      version: z.string().max(40).optional(),
    })
    .optional(),
});
export type ScreeningAnswersBody = z.infer<typeof screeningAnswersBodySchema>;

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
