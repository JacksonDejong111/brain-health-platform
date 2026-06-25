import { checkEligibility, computeConfirmatory, computePostTest, computePreTest, stage1Outcome } from "@dp/scoring";
import { getScoringConfig } from "@dp/config";
import { decideTriage } from "@dp/triage";
import { assessSafety, detectSafetyOverTranscript, mergeFlags } from "@dp/safety";
import type { Intake, SafetyAssessment, SafetyFlag, TriageDecision } from "@dp/contracts";
import {
  findToolUse,
  responseText,
  type LlmClient,
  type LlmMessage,
} from "./llm-client.js";
import { SYSTEM_PROMPT } from "./system-prompt.js";
import { SUBMIT_INTAKE_TOOL, intakeToolSchema, toIntake } from "./intake-tool.js";
import { ASK_USER_TOOL, askUserSchema, type InputSpec } from "./ask-user-tool.js";
import {
  categoriesToFlags,
  NoopSafetyClassifier,
  type SafetyClassifier,
} from "./safety-classifier.js";

export type TurnStage = "gathering" | "pre_test" | "decided" | "safety";

export interface TurnResult {
  /** The user-facing reply (LLM-phrased, EXCEPT a stop-category safety interrupt, which uses
   *  the reviewed safety copy verbatim — never LLM-phrased). */
  reply: string;
  /** Updated conversation history to pass into the next turn. */
  history: LlmMessage[];
  /**
   * The ENGINE's triage decision — authoritative. Non-null once the intake has been
   * submitted and scored (or gated). The LLM phrases this; it never produces it.
   */
  decision: TriageDecision | null;
  stage: TurnStage;
  /** Pre-test probability when intake passed gates but no cognitive task result was given yet. */
  preTestProb?: number;
  /** The validated intake, present on a `pre_test` turn so the API can persist a session and hand
   *  off to the controlled cognitive task (the task is scored by the engine, not improvised here). */
  intake?: Intake;
  /** When the bot asks a CONSTRAINED question, the client renders this control (dropdown / date /
   *  number) instead of a free-text box. Present only on a `gathering` turn that requested it. */
  inputSpec?: InputSpec;
  /**
   * Safety-Interrupt assessment for this turn. Recomputed from the WHOLE transcript every turn,
   * so a fired flag persists into the disclosure and never silently vanishes (the v1 fix).
   * `flags` may be non-empty even on a normal scored turn (categories C/D don't stop the intake).
   */
  safety: SafetyAssessment;
}

/**
 * Conversational triage orchestrator (Brief v2). The LLM does I/O — eliciting the
 * structured intake and phrasing results — while the deterministic engine owns every
 * decision. The returned `decision` is computed here from the engine, NOT parsed from
 * the model's text, so the model cannot set a tier, fabricate a result, or withhold care.
 */
export class ConversationOrchestrator {
  constructor(
    private readonly llm: LlmClient,
    /** LLM contextual safety arm. Defaults to no-op (deterministic net only) so LLM-less
     *  deployments and existing tests are unaffected; production injects LlmSafetyClassifier. */
    private readonly safetyClassifier: SafetyClassifier = NoopSafetyClassifier,
  ) {}

  /**
   * `opts.priorFlags` are safety flags already persisted for this person (from earlier turns or
   * sessions). They're unioned in so a fired flag persists into the disclosure across the whole
   * history, including LLM-detected ones the deterministic net can't recompute.
   */
  async runTurn(
    history: LlmMessage[],
    userText: string,
    opts: { priorFlags?: SafetyFlag[]; profile?: KnownProfile } = {},
  ): Promise<TurnResult> {
    const messages: LlmMessage[] = [...history, { role: "user", content: userText }];
    // Known demographics (captured once in the profile) — appended to the prompt so the model
    // doesn't re-ask them, and merged into the submitted intake so the engine uses them.
    const system = opts.profile ? SYSTEM_PROMPT + profilePreamble(opts.profile) : SYSTEM_PROMPT;

    // --- Safety-Interrupt Layer (sensitivity-first), evaluated on EVERY turn BEFORE intake. ---
    // Belt-and-suspenders: the deterministic net (recomputed over the whole transcript, so an
    // earlier flag is never dropped) is the FLOOR and can interrupt WITHOUT the LLM — the most
    // severe category never depends on the model. Only when no stop-flag has fired do we consult
    // the LLM contextual arm (high recall) for the paraphrased cases the patterns miss.
    const userTexts = [...history.filter(isUserText).map((m) => m.content as string), userText];
    let flags = mergeFlags(opts.priorFlags ?? [], detectSafetyOverTranscript(userTexts));
    if (!assessSafety(flags).stopIntake) {
      const llmCategories = await this.safetyClassifier.classify(userText);
      flags = mergeFlags(flags, categoriesToFlags(llmCategories));
    }
    const safety = assessSafety(flags);

    if (safety.stopIntake && safety.response) {
      // Pivot from screening to routing-to-help: do NOT call the LLM, do NOT score, do NOT
      // continue the intake. Use the reviewed safety copy verbatim (no interrogation, no
      // diagnosis, no methods — the copy is the guardrail).
      const assistant: LlmMessage = { role: "assistant", content: safety.response.message };
      return {
        reply: safety.response.message,
        history: [...messages, assistant],
        decision: null,
        stage: "safety",
        safety,
      };
    }

    const first = await this.llm.createMessage({
      system,
      messages,
      tools: [SUBMIT_INTAKE_TOOL, ASK_USER_TOOL],
    });

    const toolUse = findToolUse(first, SUBMIT_INTAKE_TOOL.name);
    if (!toolUse) {
      const assistant: LlmMessage = { role: "assistant", content: first.content };

      // The model can request a CONSTRAINED input (dropdown / date / number) via ask_user. A
      // tool_use must be answered with a tool_result before the next turn, so we append one.
      const ask = findToolUse(first, ASK_USER_TOOL.name);
      if (ask) {
        const parsedAsk = askUserSchema.safeParse(ask.input);
        const toolResult: LlmMessage = {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: ask.id, content: "shown_to_user" }],
        };
        return {
          reply: parsedAsk.success ? parsedAsk.data.message : responseText(first),
          history: [...messages, assistant, toolResult],
          decision: null,
          stage: "gathering",
          safety,
          ...(parsedAsk.success ? { inputSpec: parsedAsk.data.input } : {}),
        };
      }

      // Still gathering — return the assistant's question.
      return {
        reply: responseText(first),
        history: [...messages, assistant],
        decision: null,
        stage: "gathering",
        safety,
      };
    }

    // The model submitted intake. Merge in the known profile (so demographics it was told not to
    // ask are present + authoritative), re-validate (untrusted input), and let the ENGINE decide.
    const submitted = mergeProfileIntoIntake(toolUse.input, opts.profile);
    const parsed = intakeToolSchema.safeParse(submitted);
    const assistantTurn: LlmMessage = { role: "assistant", content: first.content };

    if (!parsed.success) {
      // Hand the validation error back so the model asks for the missing/!valid piece.
      const errorResult: LlmMessage = {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: toolUse.id,
            content: `intake_invalid: ${parsed.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; ")}`,
            is_error: true,
          },
        ],
      };
      const followup = await this.llm.createMessage({
        system,
        messages: [...messages, assistantTurn, errorResult],
        tools: [SUBMIT_INTAKE_TOOL, ASK_USER_TOOL],
      });
      return {
        reply: responseText(followup),
        history: [...messages, assistantTurn, errorResult, { role: "assistant", content: followup.content }],
        decision: null,
        stage: "gathering",
        safety,
      };
    }

    const intake = toIntake(parsed.data);

    // --- Deterministic engine: gates -> (pre-test | post-test) -> triage decision. ---
    let decision: TriageDecision | null = null;
    let stage: TurnStage;
    let preTestProb: number | undefined;
    let toolResultPayload: unknown;

    const gate = checkEligibility(intake);
    if (gate.status !== "PASS") {
      decision = decideTriage({ gate, lowConfidence: false, moodFlag: intake.moodScreenPositive });
      stage = "decided";
      toolResultPayload = forLlm(decision);
    } else if (parsed.data.testPositive !== undefined) {
      const post = computePostTest(intake, parsed.data.testPositive);
      if (parsed.data.confirmatoryPositive !== undefined) {
        // Stage 2: a positive confirmatory test is the ONLY route to a clinician (rule_in).
        const conf = computeConfirmatory(post, parsed.data.confirmatoryPositive);
        decision = decideTriage({ tier: conf.tier, lowConfidence: post.lowConfidence, moodFlag: post.moodFlag });
      } else {
        // Stage 1: clear / monitor / send to a distinct confirmatory test (never clinician here).
        const outcome = stage1Outcome(post.postTestProb, getScoringConfig());
        decision =
          outcome === "needs_confirmation"
            ? decideTriage({ needsConfirmation: true, lowConfidence: post.lowConfidence, moodFlag: post.moodFlag })
            : decideTriage({ tier: outcome === "rule_out" ? 0 : 1, lowConfidence: post.lowConfidence, moodFlag: post.moodFlag });
      }
      stage = "decided";
      toolResultPayload = forLlm(decision);
    } else {
      // Intake passed; cognitive task not done yet. Route the user to complete it.
      const pre = computePreTest(intake);
      preTestProb = pre.preTestProb;
      stage = "pre_test";
      toolResultPayload = {
        stage: "awaiting_cognitive_task",
        instruction:
          "Intake is complete and nothing requires diverting. Tell the user the next step is a short thinking task, warmly and simply. Do not state any risk level or result yet.",
      };
    }

    const toolResult: LlmMessage = {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: toolUse.id, content: JSON.stringify(toolResultPayload) }],
    };
    const phrased = await this.llm.createMessage({
      system,
      messages: [...messages, assistantTurn, toolResult],
      tools: [SUBMIT_INTAKE_TOOL],
    });

    return {
      reply: responseText(phrased),
      history: [...messages, assistantTurn, toolResult, { role: "assistant", content: phrased.content }],
      decision,
      stage,
      ...(preTestProb !== undefined ? { preTestProb } : {}),
      ...(stage === "pre_test" ? { intake } : {}),
      safety,
    };
  }
}

/** A user turn whose content is plain text (not a tool_result block) — what safety scans. */
function isUserText(m: LlmMessage): boolean {
  return m.role === "user" && typeof m.content === "string";
}

/** Stable demographics already on file (from the profile), so the chat doesn't re-ask them. */
export interface KnownProfile {
  ageBand: string;
  sex?: string | null;
  educationYears?: number | null;
}

/** Prompt preamble telling the model which demographics are already known (do not re-ask). */
function profilePreamble(p: KnownProfile): string {
  const parts = [`age band ${p.ageBand}`];
  if (p.sex) parts.push(`sex ${p.sex}`);
  if (p.educationYears != null) parts.push(`${p.educationYears} years of education`);
  return (
    `\n\nALREADY ON FILE (do NOT ask the person for these again — you already know them): ${parts.join(", ")}. ` +
    `Skip those questions; focus on what's changed and what you don't yet know.`
  );
}

/** Merge the known profile demographics into the submitted intake (profile is authoritative). */
function mergeProfileIntoIntake(input: unknown, profile?: KnownProfile): unknown {
  if (!profile || typeof input !== "object" || input === null) return input;
  const merged: Record<string, unknown> = { ...(input as Record<string, unknown>), ageBand: profile.ageBand };
  if (profile.sex != null) merged.sex = profile.sex;
  if (profile.educationYears != null) merged.educationYears = profile.educationYears;
  return merged;
}

/**
 * Shape the engine decision for the LLM to phrase. Carries the safety-reviewed strings
 * verbatim and the cheap-encourage / expensive-defer guidance, with an explicit
 * instruction not to alter clinical meaning.
 */
function forLlm(d: TriageDecision) {
  return {
    instruction:
      "Phrase the following for the user in plain, warm language. Do NOT change its clinical meaning, do NOT add a diagnosis, and do NOT tell them to skip care. Present 'encourage' items as sensible next steps; present 'deferForNow' as 'not needed yet — we'll monitor first', never as 'don't get it'.",
    action: d.action,
    heading: d.result?.heading ?? null,
    body: d.result?.body ?? null,
    nextStep: d.result?.nextStep ?? null,
    footer: d.result?.footer ?? null,
    gateMessage: d.gateMessage,
    encourage: d.encourage.map((p) => p.label),
    deferForNow: d.deferForNow.map((p) => p.label),
    routeToClinician: d.routeToClinician,
    appends: d.result?.appends ?? [],
  };
}
