import type { AgeBand, Target, Test, Zone } from "@dp/contracts";

/** Shape of a versioned scoring config payload (scoring spec §10). */
export interface ScoringConfig {
  version: string;
  status: "draft" | "shadow" | "active" | "retired";
  note?: string;
  target: Target;
  /** MCI prevalence = dementia prevalence × mci_scale, clamped to < 0.95 (spec §5.1). */
  mci_scale: number;
  MULTIPLIER_CAP: number;
  age_prevalence: {
    dementia: Record<AgeBand, number>;
  };
  /**
   * Risk-factor multipliers (spec §5.2). Neutral 1.0 states are intentionally
   * omitted and looked up with a default of 1.0. `cardiometabolic_cap` is the
   * group cap, not a per-factor multiplier.
   */
  multipliers: Record<string, number> & { cardiometabolic_cap: number };
  /**
   * Cognitive-test likelihood ratios. `pos`/`neg` is the binary (single-cutoff) path, always present.
   * Optional `bands` enables GRADED scoring: when the caller passes the raw score, the LR is looked up by
   * score band (the first band whose `max_score` is ≥ the score) instead of collapsing to pos/neg — recovering
   * the discrimination a single cutoff throws away (benchmark §16 / graded:nacc §18). Placeholder, sign-off gated.
   */
  lr: Record<Test, Partial<Record<Target, { pos: number; neg: number; score_max?: number; bands?: Array<{ max_score: number; lr: number }> }>>>;
  // --- Spec Amendments v3 (all placeholders pending calibration) ---
  zones: {
    RULE_OUT_CUT: number;
    /** Stage-1 sensitive cutoff: above this, a stage-2 confirmatory test is required (no clinician route yet). */
    STAGE1_RULE_IN_CUT: number;
    RULE_IN_CUT: number;
    RULE_OUT_NPV_TARGET: number;
    RULE_IN_PPV_TARGET: number;
  };
  /** Two-stage confirmatory test LRs (distinct, more-specific stage 2). */
  confirmatory: { lr: Record<Target, { pos: number; neg: number }> };
  fusion: {
    // Informant is modeled in the prior, not fused (see scoring.v0_1.json fusion._note).
    lr_speech: { pos: number; neg: number };
    lr_eye_tracking: { pos: number; neg: number };
    // Multi-domain assessment (brief v3): domain signals fused into the ONE model, never gates.
    lr_memory_pattern: { storage: number; retrieval: number };
    lr_clock: { pos: number; neg: number };
    /** Processing-speed task (SDMT-style) — the vascular/subcortical/mixed detector, gaming-resistant. */
    lr_speed: { pos: number; neg: number };
    /** Executive / set-shifting = the Trail-Making B-minus-A CONTRAST (isolated from raw speed). Fused
     *  per the NACC incremental-validity analysis (docs/nacc-mapping.md §10). Placeholder LR pending sign-off. */
    lr_executive: { pos: number; neg: number };
    lr_profile: number;
    FUSION_MULTIPLIER_CAP: number;
  };
}

/** Stage-1 (sensitive) routing outcome of two-stage sequential screening. */
export type Stage1Outcome = "rule_out" | "monitor" | "needs_confirmation";

/**
 * Stage-1 routing (specificity-maximization): clears most (rule_out, high NPV), monitors
 * the middle, and sends stage-1 positives (> STAGE1_RULE_IN_CUT) to a distinct stage-2
 * confirmatory test — it NEVER routes to a clinician on stage 1 alone.
 */
export function stage1Outcome(prob: number, config: ScoringConfig): Stage1Outcome {
  if (prob < config.zones.RULE_OUT_CUT) return "rule_out";
  if (prob > config.zones.STAGE1_RULE_IN_CUT) return "needs_confirmation";
  return "monitor";
}

/**
 * Two-cutoff, three-zone routing (Amendments v3 §1). Cross-sectional routing uses these
 * cutoffs (calibrated to NPV/PPV targets), not the legacy 4-tier thresholds.
 */
export function routeZone(prob: number, config: ScoringConfig): Zone {
  if (prob < config.zones.RULE_OUT_CUT) return "rule_out";
  if (prob > config.zones.RULE_IN_CUT) return "rule_in";
  return "monitor";
}

/**
 * Map a routing zone to a result-string tier. PROVISIONAL mapping pending clinical /
 * lived-experience sign-off (Amendments v3 §5): rule_out→0 (reassure+monitor),
 * monitor→1 (PCP first-line, basic bloodwork), rule_in→3 (clinician promptly). Tier 2
 * is not reached cross-sectionally under the two-cutoff design.
 */
export function zoneToTier(zone: Zone): 0 | 1 | 2 | 3 {
  return zone === "rule_out" ? 0 : zone === "monitor" ? 1 : 3;
}

/**
 * Prevalence for a target/age band. For MCI, the dementia anchor is scaled by
 * `mci_scale` and clamped just below 1.0 (spec §5.1).
 */
export function prevalenceFor(
  config: ScoringConfig,
  target: Target,
  ageBand: AgeBand,
): number {
  const base = config.age_prevalence.dementia[ageBand];
  if (target === "dementia") return base;
  return Math.min(base * config.mci_scale, 0.95);
}
