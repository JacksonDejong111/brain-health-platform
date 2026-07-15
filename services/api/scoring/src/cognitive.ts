import { getCognitiveTasksConfig, type CognitiveTasksConfig } from "@dp/config";

/**
 * Deterministic cognitive-task scoring (Brief constraint 4: the ENGINE scores the task, never
 * the LLM). The conversational layer collects the person's raw answers; THIS computes the
 * objective score and whether the screen is positive — so a lenient or over-eager model can't
 * decide the result (the v1 transcript flaw, where a 1-of-3 recall was glossed as fine).
 *
 * Word matching is exact-token after light normalization (lowercase, letters only). Semantic or
 * phonetic near-misses are WRONG on purpose — "fruit" for "apple" or "panty" for "penny" are
 * recall failures, not credit.
 */
const norm = (w: string): string => w.toLowerCase().replace(/[^a-z]/g, "");

export interface RecallScore {
  correct: number;
  total: number;
}

/** Score delayed word recall: how many target words the person actually reproduced. */
export function scoreWordRecall(target: string[], recalled: string[]): RecallScore {
  const said = new Set(recalled.map(norm).filter((w) => w.length > 0));
  const correct = target.filter((t) => said.has(norm(t))).length;
  return { correct, total: target.length };
}

/**
 * Is the recall screen positive (impaired)? Positive when recall is at or below the configured
 * cutoff. PLACEHOLDER cutoff pending clinical review; sensitivity-leaning by design.
 */
export function isRecallPositive(correct: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): boolean {
  return correct <= config.word_recall.positive_if_recalled_at_most;
}

/** The word-recall form for a session, chosen by index (rotating parallel forms). */
export function recallForm(formIndex: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): string[] {
  const forms = config.word_recall.forms;
  return forms[((formIndex % forms.length) + forms.length) % forms.length]!;
}

export type AssociativePair = [string, string];

/** The associative-recall form (attribute–object pairs) for a session, by rotating index. */
export function associativeForm(formIndex: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): AssociativePair[] {
  const forms = config.associative_recall.forms;
  const form = forms[((formIndex % forms.length) + forms.length) % forms.length]!;
  // Config is typed loosely as string[][]; the data is attribute-object pairs.
  return form.map((p) => [p[0] ?? "", p[1] ?? ""] as AssociativePair);
}

/**
 * Score cued associative recall. `recalledObjects[i]` is the person's answer to the cue
 * `pairs[i][0]` (the attribute); it's correct only if it matches the bound object `pairs[i][1]`.
 * This tests the BINDING — recalling the right partner — not just item familiarity.
 */
export function scoreAssociativeRecall(pairs: AssociativePair[], recalledObjects: string[]): RecallScore {
  const correct = pairs.reduce(
    (n, [, object], i) => n + (norm(recalledObjects[i] ?? "") === norm(object) ? 1 : 0),
    0,
  );
  return { correct, total: pairs.length };
}

/** Is associative recall positive (impaired)? Positive at or below the configured cutoff. */
export function isAssociativePositive(correct: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): boolean {
  return correct <= config.associative_recall.positive_if_pairs_recalled_at_most;
}

/**
 * Score confrontation naming POSITIONALLY: item i (a shown object) is named correctly only if the
 * person's answer for that item matches the target `target[i]`. Exact-after-normalize, like word recall
 * (a semantic near-miss — "seat" for "chair" — is a naming failure, not credit). NEW domain, motivated by
 * the NACC UDS4 fit (MINT LR+ ~7.5); content + cutoff are PLACEHOLDERS pending clinical + licensing sign-off,
 * and it is NOT fused into the tier yet (scaffold only).
 */
export function scoreNaming(target: string[], named: string[]): RecallScore {
  const correct = target.reduce((n, t, i) => n + (norm(named[i] ?? "") === norm(t) ? 1 : 0), 0);
  return { correct, total: target.length };
}

/** Is the naming screen positive (anomia)? Positive at or below the configured cutoff. PLACEHOLDER. */
export function isNamingPositive(correct: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): boolean {
  return correct <= config.naming.positive_if_named_at_most;
}

/** The naming form for a session, chosen by rotating index (parallel forms limit practice effects). */
export function namingForm(formIndex: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): string[] {
  const forms = config.naming.forms;
  return forms[((formIndex % forms.length) + forms.length) % forms.length]!;
}

export interface SerialScore {
  correct: number;
  total: number;
}

export interface MiniCogResult {
  recall: number;
  clockNormal: boolean;
  total: number;
  positive: boolean;
}

/**
 * Mini-Cog composite: 3-item recall (0-3) + clock (normal = 2, abnormal = 0); total 0-5,
 * positive (impaired screen) at or below the configured cutoff. NOTE: clock drawing needs a
 * drawing+scoring UI not built here, so the live task substitutes the TIMED serial-7s as the
 * executive/clock component (a real MMSE/SLUMS item) — `clockNormal` is derived from it.
 */
export function scoreMiniCog(
  recallCorrect: number,
  clockNormal: boolean,
  config: CognitiveTasksConfig = getCognitiveTasksConfig(),
): MiniCogResult {
  const total = recallCorrect + (clockNormal ? 2 : 0);
  return { recall: recallCorrect, clockNormal, total, positive: total <= config.mini_cog.positive_if_total_at_most };
}

/** Derive the clock-substitute normal/abnormal flag from the timed serial-7s score. */
export function serialClockNormal(serialCorrect: number, config: CognitiveTasksConfig = getCognitiveTasksConfig()): boolean {
  return serialCorrect >= config.mini_cog.clock_normal_if_serial_correct_at_least;
}

/**
 * Serial subtraction (e.g. 7s from 100). Standard scoring: each step is correct if it equals the
 * PREVIOUS answer minus the step, so a single early slip doesn't cascade. Supplementary signal —
 * captured + scored, but the recall task drives `testPositive` for now (combining cutoffs are
 * uncalibrated). MUST be administered timed (the UI enforces this); typing at leisure is invalid.
 */
export function scoreSerialSevens(responses: number[], config: CognitiveTasksConfig = getCognitiveTasksConfig()): SerialScore {
  const { start, step, n_steps } = config.serial;
  let prev = start;
  let correct = 0;
  for (const r of responses.slice(0, n_steps)) {
    if (r === prev - step) correct++;
    prev = r;
  }
  return { correct, total: n_steps };
}
