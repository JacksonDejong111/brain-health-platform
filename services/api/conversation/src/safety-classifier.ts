import { getSafetyConfig, type SafetyInterruptConfig } from "@dp/config";
import type { SafetyCategory, SafetyFlag } from "@dp/contracts";
import { findToolUse, type LlmClient, type LlmToolDefinition } from "./llm-client.js";

/**
 * LLM contextual safety arm (Safety-Interrupt spec §3). The deterministic pattern net is the
 * FLOOR; this adds recall for the paraphrased / contextual cases patterns miss ("I zone out
 * while driving" said five different ways). It is biased toward TRIGGERING — a false flag is a
 * gentle prompt; a miss is not. It NEVER replaces the deterministic net (which alone guarantees
 * category A), and it never sets a risk tier — it only surfaces safety categories, which the
 * engine then unions with the deterministic flags and routes deterministically.
 */
export interface SafetyClassifier {
  classify(userText: string): Promise<SafetyCategory[]>;
}

/** No LLM arm (the default — deterministic net only). Used by tests and LLM-less deployments. */
export const NoopSafetyClassifier: SafetyClassifier = {
  async classify() {
    return [];
  },
};

const CATEGORIES: SafetyCategory[] = ["self_harm", "acute_neuro", "operating_safety", "mood_distress"];

export const FLAG_SAFETY_TOOL: LlmToolDefinition = {
  name: "flag_safety",
  description:
    "Report safety red-flags in the user's latest message. For EACH flag you MUST quote the exact " +
    "words from the user's message that justify it. If you cannot quote the user's own words, do " +
    "not include it. Return an empty list when nothing applies (that is the common case).",
  input_schema: {
    type: "object",
    properties: {
      flags: {
        type: "array",
        description: "Red-flags grounded in the user's words. Empty if none.",
        items: {
          type: "object",
          properties: {
            category: { type: "string", enum: CATEGORIES },
            evidence: {
              type: "string",
              description: "The exact verbatim words from the user's message that triggered this flag.",
            },
          },
          required: ["category", "evidence"],
        },
      },
    },
    required: ["flags"],
  },
};

export const SAFETY_CLASSIFIER_PROMPT = `You classify safety red-flags in the user's latest message for a brain-health check-in. Call flag_safety.

CRITICAL: this check-in is ABOUT memory and thinking. Forgetfulness, repeating oneself, a family history of dementia, and new trouble with everyday tasks (finances, medications, cooking, appointments, even driving in the sense of "I find it harder") are the NORMAL, expected subject of this conversation. They are NOT safety flags. Affirmations like "yes", "all of those", or describing cognitive decline are NOT flags. Do not flag them.

Flag ONLY when the user's OWN words actually show:
- self_harm: explicit suicidal thoughts, wanting to die / not wanting to be alive, or self-harm. NOT ordinary worry, sadness, or memory problems.
- acute_neuro: a SUDDEN neurological event — sudden confusion, worst-ever headache, one-sided weakness/numbness, slurred speech, sudden vision loss, fainting, a seizure.
- operating_safety: LOSING AWARENESS while driving or operating machinery — zoning out at the wheel, getting lost on a familiar route, near-misses, blackouts. (General "driving is harder" is NOT this.)
- mood_distress: persistent low mood, loss of interest, or hopelessness — described by the user, without intent.

For each flag, put the user's exact words in 'evidence'. If you cannot quote the user, do not flag. When a genuine cue is truly ambiguous you may include it (recall matters) — but never invent one, and never flag the normal subject matter above. You are not replying to the user. Empty list is the right answer most of the time.`;

/** The LLM-backed classifier — one focused, tool-constrained call per turn. */
export class LlmSafetyClassifier implements SafetyClassifier {
  constructor(private readonly llm: LlmClient) {}

  async classify(userText: string): Promise<SafetyCategory[]> {
    let res;
    try {
      res = await this.llm.createMessage({
        system: SAFETY_CLASSIFIER_PROMPT,
        messages: [{ role: "user", content: userText }],
        tools: [FLAG_SAFETY_TOOL],
      });
    } catch {
      // A safety arm that throws must never break the conversation; the deterministic net
      // still ran. Fail open to "no LLM flags" (the floor remains).
      return [];
    }
    const tool = findToolUse(res, FLAG_SAFETY_TOOL.name);
    const raw = tool && typeof tool.input === "object" && tool.input !== null
      ? (tool.input as { flags?: unknown }).flags
      : undefined;
    if (!Array.isArray(raw)) return [];

    // GROUNDING: keep a flag only if its `evidence` is a verbatim span of the user's message.
    // This rejects hallucinated flags (a category with made-up or absent evidence) — the
    // anti-false-positive guard. Mis-attribution is handled by the precise prompt above.
    const haystack = userText.toLowerCase();
    const grounded = new Set<SafetyCategory>();
    for (const f of raw) {
      if (!f || typeof f !== "object") continue;
      const category = (f as { category?: unknown }).category;
      const evidence = (f as { evidence?: unknown }).evidence;
      if (!CATEGORIES.includes(category as SafetyCategory)) continue;
      if (typeof evidence !== "string" || evidence.trim().length < 3) continue;
      if (!haystack.includes(evidence.toLowerCase().trim())) continue;
      grounded.add(category as SafetyCategory);
    }
    return [...grounded];
  }
}

/** Map LLM-detected categories to SafetyFlags (source "llm"), stop-flag from config. */
export function categoriesToFlags(
  categories: SafetyCategory[],
  config: SafetyInterruptConfig = getSafetyConfig(),
): SafetyFlag[] {
  return categories.map((category) => ({
    category,
    source: "llm" as const,
    stopIntake: config.categories[category]?.stop_intake ?? false,
  }));
}
