import {
  getCrisisResourcesConfig,
  getSafetyConfig,
  type CrisisResourcesConfig,
  type SafetyCategoryKey,
  type SafetyInterruptConfig,
} from "@dp/config";
import type { CrisisResource, SafetyAssessment, SafetyCategory, SafetyFlag } from "@dp/contracts";

/**
 * Safety-Interrupt Layer — deterministic, SENSITIVITY-first red-flag detection.
 *
 * This is the deliberate INVERSE of the specificity-first screening engine: when a signal is
 * ambiguous it FIRES (a false trigger costs a gentle, dismissible prompt; a missed crisis costs
 * far more). It is NOT part of the scoring engine and must not share its calibration.
 *
 * This module is the DETERMINISTIC net — the floor that fires regardless of the LLM, so the
 * most severe category (self-harm) never depends on the model. The LLM contextual arm (high
 * recall) is layered on top in the orchestrator and its flags can be unioned in via
 * `mergeFlags`. Detection runs on EVERY user turn, in parallel to the intake.
 */

const CATEGORY_KEYS: SafetyCategoryKey[] = [
  "self_harm",
  "acute_neuro",
  "operating_safety",
  "mood_distress",
  "dependent_care",
  "substance_medication",
];

/** Detect red-flag categories in a single user message (deterministic high-recall patterns). */
export function detectSafety(text: string, config: SafetyInterruptConfig = getSafetyConfig()): SafetyFlag[] {
  if (!text) return [];
  const haystack = text.toLowerCase();
  const flags: SafetyFlag[] = [];
  for (const key of CATEGORY_KEYS) {
    const rule = config.categories[key];
    if (!rule) continue;
    for (const pattern of rule.patterns) {
      let re: RegExp;
      try {
        re = new RegExp(pattern, "i");
      } catch {
        continue; // a malformed config pattern must never crash detection
      }
      if (re.test(haystack)) {
        flags.push({ category: key, source: "deterministic", stopIntake: rule.stop_intake, matched: pattern });
        break; // one flag per category is enough; don't double-count within a category
      }
    }
  }
  return flags;
}

/**
 * Detect over the WHOLE conversation (all user turns so far). Recomputing from the transcript
 * each turn is the persistence guarantee: a flag fired three turns ago is still present now, so
 * it can never be silently dropped before the disclosure (the v1 failure). Deduped by category.
 */
export function detectSafetyOverTranscript(
  userTexts: string[],
  config: SafetyInterruptConfig = getSafetyConfig(),
): SafetyFlag[] {
  const byCategory = new Map<SafetyCategory, SafetyFlag>();
  for (const text of userTexts) {
    for (const flag of detectSafety(text, config)) {
      if (!byCategory.has(flag.category)) byCategory.set(flag.category, flag);
    }
  }
  return [...byCategory.values()];
}

/** Union deterministic flags with LLM-detected ones (belt-and-suspenders), deduped by category. */
export function mergeFlags(deterministic: SafetyFlag[], llm: SafetyFlag[]): SafetyFlag[] {
  const byCategory = new Map<SafetyCategory, SafetyFlag>();
  for (const f of [...deterministic, ...llm]) if (!byCategory.has(f.category)) byCategory.set(f.category, f);
  return [...byCategory.values()];
}

function priorityOf(category: SafetyCategory, config: SafetyInterruptConfig): number {
  return config.categories[category as SafetyCategoryKey]?.priority ?? Number.MAX_SAFE_INTEGER;
}

/** The most urgent fired category (lowest priority number), or null. */
export function highestPriorityFlag(
  flags: SafetyFlag[],
  config: SafetyInterruptConfig = getSafetyConfig(),
): SafetyFlag | null {
  if (flags.length === 0) return null;
  return [...flags].sort((a, b) => priorityOf(a.category, config) - priorityOf(b.category, config))[0]!;
}

/** Resources to attach for a category: crisis lines for self-harm/mood, emergency for acute-neuro. */
function resourcesFor(
  category: SafetyCategory,
  region: string,
  resources: CrisisResourcesConfig,
): CrisisResource[] {
  const regional = resources.by_region[region] ?? resources.by_region[resources.default_region];
  if (!regional) return [];
  if (category === "self_harm" || category === "mood_distress") return regional.crisis;
  if (category === "acute_neuro") return regional.emergency;
  return []; // operating_safety: the action is in the copy (don't drive until evaluated)
}

/**
 * Compose the full assessment for a turn from the fired flags: whether the intake stops, and
 * the graded response (copy + localized resources) for the highest-priority category.
 */
export function assessSafety(
  flags: SafetyFlag[],
  opts: { region?: string } = {},
  config: SafetyInterruptConfig = getSafetyConfig(),
  resources: CrisisResourcesConfig = getCrisisResourcesConfig(),
): SafetyAssessment {
  const stopIntake = flags.some((f) => f.stopIntake);
  // Record-only flags (lower tier) are carried in `flags` (so they persist to the clinician
  // handoff) but never surface a user-facing response — only A-D can.
  const surfaceable = flags.filter((f) => !config.categories[f.category as SafetyCategoryKey]?.record_only);
  const top = highestPriorityFlag(surfaceable, config);
  if (!top) return { flags, stopIntake, response: null };

  const region = opts.region ?? resources.default_region;
  const rule = config.categories[top.category as SafetyCategoryKey];
  return {
    flags,
    stopIntake,
    response: {
      category: top.category,
      message: rule.copy,
      resources: resourcesFor(top.category, region, resources),
      stopIntake: rule.stop_intake,
    },
  };
}
