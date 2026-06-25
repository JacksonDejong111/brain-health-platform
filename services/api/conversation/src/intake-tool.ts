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
  type Intake,
} from "@dp/contracts";
import type { LlmToolDefinition } from "./llm-client.js";

const tuple = <T extends readonly [string, ...string[]]>(a: T) => a;

/**
 * Validator for the structured intake the LLM elicits. The LLM fills this through
 * conversation; the orchestrator re-validates here (LLM output is untrusted) and only
 * then hands clean data to the deterministic engine.
 */
export const intakeToolSchema = z.object({
  ageBand: z.enum([...AGE_BANDS, "below-55"] as [string, ...string[]]),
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
  /**
   * Outcome of the short cognitive task, if it has been administered in this conversation.
   * Omitted while only intake has been gathered — the engine then returns the pre-test
   * stage and the bot routes the user to complete the task.
   */
  testPositive: z.boolean().optional(),
  /** Stage-2 confirmatory test result — included only after a stage-1 positive follow-up. */
  confirmatoryPositive: z.boolean().optional(),
});

export type IntakeToolInput = z.infer<typeof intakeToolSchema>;

export function toIntake(input: IntakeToolInput): Intake {
  return {
    ageBand: input.ageBand === "below-55" ? null : (input.ageBand as Intake["ageBand"]),
    scd: input.scd as Intake["scd"],
    informant: input.informant as Intake["informant"],
    functional: input.functional as Intake["functional"],
    famhx: input.famhx as Intake["famhx"],
    cardiometabolic: input.cardiometabolic as Intake["cardiometabolic"],
    hearing: input.hearing as Intake["hearing"],
    educationYears: input.educationYears,
    sex: (input.sex ?? null) as Intake["sex"],
    acuteOnset: input.acuteOnset,
    lowLanguageFluency: input.lowLanguageFluency,
    sensoryBlock: input.sensoryBlock,
    moodScreenPositive: input.moodScreenPositive,
  };
}

/** The tool the LLM calls once it has gathered the intake. The engine — not the model — scores it. */
export const SUBMIT_INTAKE_TOOL: LlmToolDefinition = {
  name: "submit_intake",
  description:
    "Submit the gathered brain-health intake for scoring. Call this ONCE you have the person's answers. The system computes the result; you do not. Map each answer to the listed code. Include testPositive only if the short cognitive task has actually been completed in this conversation.",
  input_schema: {
    type: "object",
    additionalProperties: false,
    properties: {
      ageBand: {
        type: "string",
        enum: [...AGE_BANDS, "below-55"],
        description: "Age band from date of birth; 'below-55' if under 55.",
      },
      scd: { type: "string", enum: [...SCD_CODES], description: "Self-reported concern about memory/thinking." },
      informant: {
        type: "string",
        enum: [...INFORMANT_CODES],
        description: "Informant (AD8) signal; inf_none if no informant participated.",
      },
      functional: { type: "string", enum: [...FUNCTIONAL_CODES], description: "New functional difficulty count." },
      famhx: { type: "string", enum: [...FAMHX_CODES], description: "First-degree family history of a memory condition." },
      cardiometabolic: {
        type: "array",
        items: { type: "string", enum: [...CARDIOMETABOLIC_CODES] },
        description: "Cardiometabolic conditions that apply.",
      },
      hearing: { type: "string", enum: [...HEARING_CODES] },
      educationYears: { type: ["integer", "null"], description: "Years of formal education, or null." },
      sex: { type: ["string", "null"], enum: [...SEXES, null], description: "Sex (for demographic normalization), or null." },
      acuteOnset: { type: "boolean", description: "Did the change come on suddenly (days to a couple of weeks)?" },
      lowLanguageFluency: { type: "boolean", description: "Not comfortable taking this in the test language." },
      sensoryBlock: { type: "boolean", description: "Uncorrected vision/hearing that would prevent completing tasks." },
      moodScreenPositive: { type: "boolean", description: "Brief mood screen (PHQ-2) is positive." },
      testPositive: { type: "boolean", description: "Stage-1 cognitive task result, ONLY if administered this conversation." },
      confirmatoryPositive: { type: "boolean", description: "Stage-2 confirmatory test result, ONLY after a stage-1 positive follow-up." },
    },
    required: ["ageBand", "scd", "informant", "functional", "famhx", "hearing"],
  },
};
