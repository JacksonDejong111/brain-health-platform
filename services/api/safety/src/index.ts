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
  "rapid_onset",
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

/** Resources to attach for a category: crisis lines for self-harm/mood, emergency (911) ONLY for the acute
 *  focal-sign category. rapid_onset (sudden onset, no focal signs) and operating_safety carry no resource
 *  card — the action is in the copy (see a doctor soon / don't drive) — so the urgent path is NOT a 911 card. */
function resourcesFor(
  category: SafetyCategory,
  region: string,
  resources: CrisisResourcesConfig,
): CrisisResource[] {
  const regional = resources.by_region[region] ?? resources.by_region[resources.default_region];
  if (!regional) return [];
  if (category === "self_harm" || category === "mood_distress") return regional.crisis;
  if (category === "acute_neuro") return regional.emergency; // reserved for genuine acute focal signs
  return []; // rapid_onset / operating_safety: the action is in the copy, no emergency resource card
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

/**
 * Structured-FORM safety (clinical /screen path). Maps explicit questionnaire fields onto the safety
 * categories DETERMINISTICALLY — unlike detectSafety (regex over free text), this reads boolean fields:
 * there is no free text on the clinical form and NO LLM. It reuses assessSafety to compose the graded
 * response (reviewed copy + localized resources) for the highest-priority fired category, so the form
 * path routes identically to the chat path. `selfHarm` is only ever set when the sign-off-gated self-harm
 * item is enabled and answered yes — this pipeline is built and tested regardless of whether it's live.
 */
export interface FormSafetyInput {
  /** Reported SUDDEN onset of the cognitive/memory change (the form's "did this come on suddenly?" item).
   *  Routes to `rapid_onset` (urgent — see a doctor soon, NOT 911); the copy still directs to emergency
   *  services if acute focal signs are also present. Genuine focal signs route to `acute_neuro` (911). */
  acuteOnset?: boolean;
  /** New difficulty / unsafe moments driving or operating machinery. */
  operatingConcern?: boolean;
  /** Positive PHQ-2 / PHQ-9 mood screen. */
  moodScreenPositive?: boolean;
  /** Self-harm item positive (only present when the gated self-harm item is enabled). */
  selfHarm?: boolean;
}

export function assessFormSafety(
  input: FormSafetyInput,
  opts: { region?: string } = {},
  config: SafetyInterruptConfig = getSafetyConfig(),
  resources: CrisisResourcesConfig = getCrisisResourcesConfig(),
): SafetyAssessment {
  const flags: SafetyFlag[] = [];
  const fire = (category: SafetyCategoryKey) => {
    const rule = config.categories[category];
    if (rule) flags.push({ category, source: "deterministic", stopIntake: rule.stop_intake });
  };
  // Order is irrelevant (assessSafety re-sorts by priority); listed most-urgent first for readability.
  if (input.selfHarm) fire("self_harm");
  // Sudden onset (form item) -> rapid_onset (urgent, not 911). The most acute signs reach acute_neuro via
  // the free-text patterns (chat) — the form has no focal-signs item today, so it routes to urgent care.
  if (input.acuteOnset) fire("rapid_onset");
  if (input.operatingConcern) fire("operating_safety");
  if (input.moodScreenPositive) fire("mood_distress");
  return assessSafety(flags, opts, config, resources);
}
