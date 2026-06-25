import { getAdaptationConfig, type AdaptationConfig } from "@dp/config";
import type { AgeBand, Sex } from "@dp/contracts";

/**
 * Adaptive-difficulty cognitive task control + scoring (project addition; consistent
 * with Brief v3 and the spec amendments).
 *
 * A staircase scales difficulty to performance — harder after a correct response, easier
 * after an error — so the task hovers near the person's threshold instead of bottoming
 * out (floor) or topping out (ceiling). That yields a precise per-session ability
 * estimate from the staircase reversals, which is a SPECIFICITY gain: it helps separate
 * true impairment from a single off day, and (via the conclusiveness guard) refuses to
 * over-interpret a short or unstable session.
 *
 * Two outputs:
 *  - `ability` → the per-session score that feeds the WITHIN-PERSON longitudinal z (the
 *    core model, Brief constraint 8).
 *  - `normativeZ` → an OPTIONAL alongside comparison to age-band norms. It is context /
 *    confidence only — never a standalone cross-sectional verdict for the general population.
 *
 * Pure and config-driven: the client uses `nextDifficulty`/`shouldStop` to drive item
 * selection, and the analytics/engine uses `estimateAbility`/`normativeZ` to score.
 */
export interface TaskResponse {
  difficulty: number;
  correct: boolean;
}

export type AbilityReason =
  | "stable"
  | "insufficient_evidence"
  | "ceiling"
  | "floor"
  | "no_reversals"
  | "empty";

export interface AbilityEstimate {
  /** Threshold ability on the difficulty scale (mean reversal difficulty), or null if undefined. */
  ability: number | null;
  /** True only when the session is long and stable enough to interpret (off-day guard). */
  conclusive: boolean;
  reason: AbilityReason;
  nItems: number;
  nReversals: number;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** The next difficulty to present: harder after a correct response, easier after an error. */
export function nextDifficulty(history: TaskResponse[], config: AdaptationConfig = getAdaptationConfig()): number {
  if (history.length === 0) return config.start_difficulty;
  const last = history[history.length - 1]!;
  const next = last.correct ? last.difficulty + config.step_up : last.difficulty - config.step_down;
  return clamp(next, config.min_difficulty, config.max_difficulty);
}

/** Stop when the staircase is stable enough, or at the item cap. */
export function shouldStop(history: TaskResponse[], config: AdaptationConfig = getAdaptationConfig()): boolean {
  if (history.length >= config.max_items) return true;
  return history.length >= config.min_items && countReversals(history) >= config.min_reversals;
}

/** Difficulties at staircase reversals (a correctness flip between consecutive items). */
function reversalDifficulties(history: TaskResponse[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < history.length; i++) {
    if (history[i]!.correct !== history[i - 1]!.correct) out.push(history[i]!.difficulty);
  }
  return out;
}

export function countReversals(history: TaskResponse[]): number {
  return reversalDifficulties(history).length;
}

/**
 * Estimate threshold ability from the staircase. Returns `conclusive: false` (with a
 * reason) for short, ceiling, floor, or unstable sessions — the off-day guard. The
 * within-person longitudinal model is what catches the cases a single inconclusive
 * session can't settle.
 */
export function estimateAbility(
  history: TaskResponse[],
  config: AdaptationConfig = getAdaptationConfig(),
): AbilityEstimate {
  const n = history.length;
  if (n === 0) return { ability: null, conclusive: false, reason: "empty", nItems: 0, nReversals: 0 };

  if (history.every((h) => h.correct)) {
    return { ability: config.max_difficulty, conclusive: false, reason: "ceiling", nItems: n, nReversals: 0 };
  }
  if (history.every((h) => !h.correct)) {
    return { ability: config.min_difficulty, conclusive: false, reason: "floor", nItems: n, nReversals: 0 };
  }

  const revs = reversalDifficulties(history);
  if (revs.length === 0) {
    return { ability: null, conclusive: false, reason: "no_reversals", nItems: n, nReversals: 0 };
  }

  const ability = mean(revs);
  const conclusive = revs.length >= config.min_reversals && n >= config.min_items;
  return {
    ability,
    conclusive,
    reason: conclusive ? "stable" : "insufficient_evidence",
    nItems: n,
    nReversals: revs.length,
  };
}

/**
 * OPTIONAL normative comparison: ability vs the age-band norm, as a z-score (negative =
 * below the age norm). Context/confidence only — not a cross-sectional verdict. Returns
 * null if ability is undefined or no norm exists for the band.
 */
export function normativeZ(
  ability: number | null,
  ageBand: AgeBand,
  config: AdaptationConfig = getAdaptationConfig(),
): number | null {
  if (ability === null) return null;
  const norm = config.normative[ageBand];
  if (!norm || typeof norm === "string" || norm.sd === 0) return null;
  return (ability - norm.mean) / norm.sd;
}

export interface Demographics {
  ageBand: AgeBand;
  sex?: Sex | null;
  educationYears?: number | null;
}

/**
 * Demographic-normalized z (specificity-maximization: demographics as features). Adjusts
 * the age-band norm mean for sex and education before computing the z, so a diverse
 * workforce's confounds (e.g. lower formal education) don't drive false positives. Still
 * an OPTIONAL alongside signal — never a standalone cross-sectional verdict (Brief
 * constraint 8); the within-person baseline needs no demographic normalization.
 */
export function demographicNormativeZ(
  ability: number | null,
  demo: Demographics,
  config: AdaptationConfig = getAdaptationConfig(),
): number | null {
  if (ability === null) return null;
  const norm = config.normative[demo.ageBand];
  if (!norm || typeof norm === "string" || norm.sd === 0) return null;

  const d = config.demographics;
  let adjustedMean = norm.mean;
  if (d) {
    if (demo.educationYears != null) {
      adjustedMean += (demo.educationYears - d.education_years_reference) * d.education_per_year_adj;
    }
    if (demo.sex && d.sex_adj[demo.sex] != null) {
      adjustedMean += d.sex_adj[demo.sex]!;
    }
  }
  return (ability - adjustedMean) / norm.sd;
}
