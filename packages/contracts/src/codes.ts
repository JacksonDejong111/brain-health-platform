/**
 * Scoring codes — the contract between the user-facing question copy
 * (intake-questions-and-copy §1-4) and the scoring spec (intake-scoring-spec §4-5).
 *
 * Each intake option maps to exactly one of these codes. Keep this file in sync
 * with both documents: a code here that no question emits, or a question option
 * with no code here, is a contract break.
 */

// Item 1 — Age band (sets the prevalence anchor, scoring spec §5.1)
export const AGE_BANDS = [
  "55-59",
  "60-64",
  "65-69",
  "70-74",
  "75-79",
  "80-84",
  "85+",
] as const;
export type AgeBand = (typeof AGE_BANDS)[number];

/** Below the age floor (scoring spec §3). Not an age band — gated before scoring. */
export const AGE_BELOW_FLOOR = "below-55" as const;

// Item 2 — Self-reported cognitive concern (SCD)
export const SCD_CODES = ["scd_none", "scd_mild", "scd_definite"] as const;
export type ScdCode = (typeof SCD_CODES)[number];

// Item 3 — Informant concern (AD8 short-form). inf_none also flags reduced confidence.
export const INFORMANT_CODES = ["inf_none", "inf_low", "inf_concern"] as const;
export type InformantCode = (typeof INFORMANT_CODES)[number];

// Item 4 — Functional change (instrumental activities)
export const FUNCTIONAL_CODES = ["func_none", "func_one", "func_multi"] as const;
export type FunctionalCode = (typeof FUNCTIONAL_CODES)[number];

// Item 5 — Family history (first-degree relative)
export const FAMHX_CODES = ["famhx_yes", "famhx_no"] as const;
export type FamhxCode = (typeof FAMHX_CODES)[number];

// Item 6 — Cardiometabolic factors (multi-select; combined contribution is capped)
export const CARDIOMETABOLIC_CODES = ["hypertension", "diabetes"] as const;
export type CardiometabolicCode = (typeof CARDIOMETABOLIC_CODES)[number];

// Item 7 — Hearing
export const HEARING_CODES = ["hearing_untreated", "hearing_ok"] as const;
export type HearingCode = (typeof HEARING_CODES)[number];

// Demographics (features for normalization; reduce confound-driven false positives).
export const SEXES = ["M", "F", "other"] as const;
export type Sex = (typeof SEXES)[number];

// Targets and tests
export const TARGETS = ["dementia", "mci"] as const;
export type Target = (typeof TARGETS)[number];

export const TESTS = ["mini_cog", "moca"] as const;
export type Test = (typeof TESTS)[number];

// Routing tiers (scoring spec §7) — retained for result-string selection.
export const TIERS = [0, 1, 2, 3] as const;
export type Tier = (typeof TIERS)[number];

// Two-cutoff, three-zone routing (Spec Amendments v3 §1). Cross-sectional routing zone.
export const ZONES = ["rule_out", "monitor", "rule_in"] as const;
export type Zone = (typeof ZONES)[number];

/**
 * Every risk-factor code that carries a multiplier in scoring spec §5.2.
 * Neutral states (scd_none, inf_none, inf_low, func_none, famhx_no, hearing_ok)
 * carry a multiplier of 1.0 and so are intentionally absent from the config's
 * multiplier table — they are looked up with a default of 1.0.
 */
export type RiskFactorCode =
  | ScdCode
  | InformantCode
  | FunctionalCode
  | FamhxCode
  | CardiometabolicCode
  | HearingCode;
