import rawV0_1 from "./scoring.v0_1.json" with { type: "json" };
import rawGovernanceV0_1 from "./governance.v0_1.json" with { type: "json" };
import rawDiagnosticTiersV0_1 from "./diagnostic-tiers.v0_1.json" with { type: "json" };
import rawTriageRulesV0_1 from "./triage-rules.v0_1.json" with { type: "json" };
import rawAdaptationV0_1 from "./adaptation.v0_1.json" with { type: "json" };
import rawConsentCopyV0_1 from "./consent-copy.v0_1.json" with { type: "json" };
import rawClinicConsentCopyV0_1 from "./clinic-consent-copy.v0_1.json" with { type: "json" };
import rawSignoffsV0_1 from "./signoffs.v0_1.json" with { type: "json" };
import rawSafetyV0_1 from "./safety-interrupt.v0_1.json" with { type: "json" };
import rawCrisisResourcesV0_1 from "./crisis-resources.v0_1.json" with { type: "json" };
import rawCognitiveTasksV0_1 from "./cognitive-tasks.v0_1.json" with { type: "json" };
import rawInstrumentsV0_1 from "./instruments.v0_1.json" with { type: "json" };
import rawMonitoringV0_1 from "./monitoring.v0_1.json" with { type: "json" };
import rawPrognosisV0_1 from "./prognosis.v0_1.json" with { type: "json" };
import rawCognitiveProfileV0_1 from "./cognitive-profile.v0_1.json" with { type: "json" };
import rawFwtV0_1 from "./fwt.v0_1.json" with { type: "json" };
import rawEligibilityCopyV0_1 from "./eligibility-copy.v0_1.json" with { type: "json" };
import type { ScoringConfig } from "./schema.js";

export type { ScoringConfig, Stage1Outcome } from "./schema.js";
export { prevalenceFor, routeZone, zoneToTier, stage1Outcome } from "./schema.js";

/** Data-governance constants (k-anonymity floor, etc.). Calibration/policy placeholders. */
export interface GovernanceConfig {
  version: string;
  status: string;
  note?: string;
  MIN_AGGREGATE_CELL: number;
  /** Minimum labeled outcomes before the in-app calibration view shows candidate LRs (below it, only a
   *  running count is shown) — a privacy floor + a "don't show meaningless fits" floor. PLACEHOLDER. */
  CALIBRATION_MIN_DISPLAY_N: number;
  /** Retention period (days) for completed clinical screenings before they're eligible for purge. */
  CLINIC_RETENTION_DAYS: number;
  /** Retention window (days) for employee chat-transcript content before it's eligible for purge. */
  CHAT_TRANSCRIPT_RETENTION_DAYS: number;
  /** Statistical thresholds for the calibration fitter (fitCalibration). PLACEHOLDERS pending sign-off. */
  CALIBRATION_FIT: {
    /** Smallest raw 2x2 cell count before a signal's LR is flagged provisional (+ default minPerCell). */
    MIN_PER_CELL: number;
    /** Dataset prevalence at/above which the sample is flagged enriched (LRs transport, base rate does not). */
    ENRICHED_PREVALENCE_WARN: number;
    /** Total-N below which all estimates are flagged unstable. */
    SMALL_N_WARN: number;
  };
}

const GOVERNANCE_CONFIGS: Record<string, GovernanceConfig> = {
  "0.1.0": rawGovernanceV0_1 as GovernanceConfig,
};

export function getGovernanceConfig(version: string = "0.1.0"): GovernanceConfig {
  const config = GOVERNANCE_CONFIGS[version];
  if (!config) throw new Error(`Unknown governance config version: ${version}`);
  return config;
}

/**
 * Diagnostic cost/value tiers (Brief v2 constraints 3, 9). PLACEHOLDER pending clinical
 * sign-off. Content/policy the triage layer phrases — NOT a decision the LLM makes.
 */
export interface DiagnosticProcedure {
  key: string;
  label: string;
  catches?: string[];
}
export interface DiagnosticTiersConfig {
  version: string;
  status: string;
  note?: string;
  deferral_framing: string;
  never: string;
  cheap_first_line_always_encourage: DiagnosticProcedure[];
  expensive_defer_for_low_risk: DiagnosticProcedure[];
}

const DIAGNOSTIC_TIERS_CONFIGS: Record<string, DiagnosticTiersConfig> = {
  "0.1.0": rawDiagnosticTiersV0_1 as DiagnosticTiersConfig,
};

export function getDiagnosticTiersConfig(version: string = "0.1.0"): DiagnosticTiersConfig {
  const config = DIAGNOSTIC_TIERS_CONFIGS[version];
  if (!config) throw new Error(`Unknown diagnostic-tiers config version: ${version}`);
  return config;
}

/**
 * Triage routing rules (Brief v2 constraints 3, 4, 9). PLACEHOLDER pending clinical
 * sign-off. The deterministic engine applies these; the LLM never does.
 */
export interface TierTriageRule {
  action: string;
  encourage: string[];
  defer_expensive: boolean;
  route_to_clinician: boolean;
  monitor: boolean;
}
export interface TriageRulesConfig {
  version: string;
  status: string;
  note?: string;
  by_tier: Record<"0" | "1" | "2" | "3", TierTriageRule>;
  mood_flag_override: { encourage_add: string[]; route_to_clinician: boolean };
  gate_divert_action: string;
  gate_block_action: string;
}

const TRIAGE_RULES_CONFIGS: Record<string, TriageRulesConfig> = {
  "0.1.0": rawTriageRulesV0_1 as TriageRulesConfig,
};

export function getTriageRulesConfig(version: string = "0.1.0"): TriageRulesConfig {
  const config = TRIAGE_RULES_CONFIGS[version];
  if (!config) throw new Error(`Unknown triage-rules config version: ${version}`);
  return config;
}

/** Adaptive-difficulty staircase + normative norms (placeholders pending clinical review). */
export interface AdaptationConfig {
  version: string;
  status: string;
  note?: string;
  start_difficulty: number;
  min_difficulty: number;
  max_difficulty: number;
  step_up: number;
  step_down: number;
  min_items: number;
  max_items: number;
  min_reversals: number;
  normative: Record<string, { mean: number; sd: number } | string>;
  dual_task?: { enabled: boolean; load_level: string; load_factor: number; _note?: string };
  demographics?: {
    education_years_reference: number;
    education_per_year_adj: number;
    sex_adj: Record<string, number>;
    _note?: string;
  };
}

const ADAPTATION_CONFIGS: Record<string, AdaptationConfig> = {
  "0.1.0": rawAdaptationV0_1 as AdaptationConfig,
};

export function getAdaptationConfig(version: string = "0.1.0"): AdaptationConfig {
  const config = ADAPTATION_CONFIGS[version];
  if (!config) throw new Error(`Unknown adaptation config version: ${version}`);
  return config;
}

/**
 * Versioned consent wording (Brief constraint 10). PLACEHOLDER pending LEGAL sign-off.
 * The version is stored on each consent record so a person's record always reflects the
 * exact text they agreed to; bump the version when wording changes (never edit in place).
 */
export type ConsentScope = "passive_speech" | "clinician_share";
export interface ConsentCopyConfig {
  version: string;
  status: string;
  note?: string;
  texts: Record<ConsentScope, string>;
}

const CONSENT_COPY_CONFIGS: Record<string, ConsentCopyConfig> = {
  "0.1.0": rawConsentCopyV0_1 as ConsentCopyConfig,
};

export function getConsentCopy(version: string = "0.1.0"): ConsentCopyConfig {
  const config = CONSENT_COPY_CONFIGS[version];
  if (!config) throw new Error(`Unknown consent-copy config version: ${version}`);
  return config;
}

/** Patient-facing eligibility-gate copy (spec §3), keyed locale -> reason. PLACEHOLDER pending sign-off. */
export type EligibilityGateReason = "age_below_floor" | "acute_onset" | "low_language_fluency" | "sensory_block";
export interface EligibilityCopyConfig {
  version: string;
  status: string;
  note?: string;
  messages: Record<string, Partial<Record<EligibilityGateReason, string>>>;
}

const ELIGIBILITY_COPY_CONFIGS: Record<string, EligibilityCopyConfig> = {
  "0.1.0": rawEligibilityCopyV0_1 as EligibilityCopyConfig,
};

export function getEligibilityCopy(version: string = "0.1.0"): EligibilityCopyConfig {
  const config = ELIGIBILITY_COPY_CONFIGS[version];
  if (!config) throw new Error(`Unknown eligibility-copy config version: ${version}`);
  return config;
}

/**
 * Patient-facing GDPR consent copy for the clinical screening (the /screen flow). Special-category
 * health data under GDPR Art. 9 -> explicit consent; the CLINIC is the controller and this platform
 * is the processor. Versioned + multilingual; the exact text + version is stored on each screening's
 * consent record so it reflects what the patient actually agreed to. PLACEHOLDER pending legal sign-off.
 */
export interface ClinicConsentLangCopy {
  title: string;
  /** Plain-language summary lines shown up top (Priority 5); full legal text stays in `intro`.. below. */
  summary?: string[];
  intro: string;
  purpose: string;
  dataUse: string;
  rights: string;
  requiredLabel: string;
  secondaryLabel: string;
  /** Optional voice-recording opt-in (Priority 1); shown only when the browser can record. */
  audioLabel?: string;
  cookieNotice: string;
  dismiss: string;
}
export interface ClinicConsentCopyConfig {
  version: string;
  status: string;
  controllerModel: string;
  byLang: Record<string, ClinicConsentLangCopy>;
}

const CLINIC_CONSENT_COPY_CONFIGS: Record<string, ClinicConsentCopyConfig> = {
  "0.1.0": rawClinicConsentCopyV0_1 as ClinicConsentCopyConfig,
};

export function getClinicConsentCopy(version: string = "0.1.0"): ClinicConsentCopyConfig {
  const config = CLINIC_CONSENT_COPY_CONFIGS[version];
  if (!config) throw new Error(`Unknown clinic-consent-copy config version: ${version}`);
  return config;
}

/**
 * Clinical/legal sign-off registry: which config versions have been formally reviewed + approved.
 * The approval is honour-based prose today (all null); this makes it a first-class RECORD + a boot
 * gate (CONFIG_ENFORCE_SIGNOFF) so an unsigned config can be refused in production.
 */
export interface ConfigSignoff {
  approvedVersion: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  /** Reviewer disciplines that must sign this config before it can be relied on (so "pending sign-off"
   *  names WHO, not no-one). Documentary until each role is filled by a named reviewer in `approvedBy`. */
  requiredRoles?: string[];
}
export interface SignoffsConfig {
  version: string;
  status: string;
  configs: Record<string, ConfigSignoff>;
}
export function getConfigSignoffs(): SignoffsConfig {
  return rawSignoffsV0_1 as SignoffsConfig;
}
/** Which clinical/legal configs lack a recorded sign-off. `allSigned` gates production boot. */
export function getConfigSignoffStatus(): { allSigned: boolean; unsigned: string[] } {
  const configs = getConfigSignoffs().configs;
  const unsigned = Object.keys(configs).filter((k) => !configs[k]?.approvedVersion);
  return { allSigned: unsigned.length === 0, unsigned };
}

/**
 * Safety-Interrupt Layer config (sensitivity-first; INVERSE calibration of scoring).
 * Patterns are the deterministic high-recall net; copy is PLACEHOLDER pending clinician +
 * crisis-specialist review (release blocker). Categories A-D in descending urgency.
 */
export type SafetyCategoryKey =
  | "self_harm"
  | "acute_neuro"
  | "rapid_onset"
  | "operating_safety"
  | "mood_distress"
  | "dependent_care"
  | "substance_medication";
export interface SafetyCategoryRule {
  priority: number;
  stop_intake: boolean;
  /** Record-only: detected + persisted to the clinician handoff, but never interrupts or shows a user card. */
  record_only?: boolean;
  copy: string;
  patterns: string[];
}
/**
 * Which safety items the structured clinical form (/screen) may render live. `self_harm_item_enabled`
 * stays false until crisis-specialist sign-off (release blocker) — the pipeline that HANDLES a
 * self-harm response is built regardless; only the live patient-facing question is gated.
 */
export interface FormSafetyConfig {
  self_harm_item_enabled: boolean;
  driving_item_enabled: boolean;
  acute_onset_item_enabled: boolean;
}
export interface SafetyInterruptConfig {
  version: string;
  status: string;
  note?: string;
  llm_detection_bias: string;
  auto_notify_third_parties: boolean;
  persist_to_disclosure: boolean;
  form_safety: FormSafetyConfig;
  categories: Record<SafetyCategoryKey, SafetyCategoryRule>;
}

const SAFETY_CONFIGS: Record<string, SafetyInterruptConfig> = {
  "0.1.0": rawSafetyV0_1 as SafetyInterruptConfig,
};

export function getSafetyConfig(version: string = "0.1.0"): SafetyInterruptConfig {
  const config = SAFETY_CONFIGS[version];
  if (!config) throw new Error(`Unknown safety-interrupt config version: ${version}`);
  return config;
}

/** Which safety items the structured clinical form may render live (self-harm gated off until sign-off). */
export function getFormSafetyConfig(version: string = "0.1.0"): FormSafetyConfig {
  return getSafetyConfig(version).form_safety;
}

/**
 * Localized crisis/safety resources (Safety-Interrupt spec §7). PLACEHOLDER pending
 * crisis-specialist review (release blocker). Keyed by region; never hardcode one number.
 */
export interface CrisisResourceEntry {
  label: string;
  contact: string;
  note?: string;
}
export interface CrisisResourcesConfig {
  version: string;
  status: string;
  note?: string;
  default_region: string;
  by_region: Record<string, { crisis: CrisisResourceEntry[]; emergency: CrisisResourceEntry[] }>;
}

const CRISIS_RESOURCES_CONFIGS: Record<string, CrisisResourcesConfig> = {
  "0.1.0": rawCrisisResourcesV0_1 as CrisisResourcesConfig,
};

export function getCrisisResourcesConfig(version: string = "0.1.0"): CrisisResourcesConfig {
  const config = CRISIS_RESOURCES_CONFIGS[version];
  if (!config) throw new Error(`Unknown crisis-resources config version: ${version}`);
  return config;
}

/**
 * Cognitive task content + deterministic scoring cutoffs (Brief constraint 4 — the engine
 * scores the task, never the LLM). PLACEHOLDER content/cutoffs pending clinical review.
 */
export interface CognitiveTasksConfig {
  version: string;
  status: string;
  note?: string;
  word_recall: { forms: string[][]; positive_if_recalled_at_most: number; _note?: string };
  associative_recall: { forms: string[][][]; positive_if_pairs_recalled_at_most: number; _note?: string };
  naming: { forms: string[][]; positive_if_named_at_most: number; _note?: string };
  mini_cog: { positive_if_total_at_most: number; clock_normal_if_serial_correct_at_least: number; _note?: string };
  serial: { type: string; start: number; step: number; n_steps: number; time_limit_seconds: number; _note?: string };
}

const COGNITIVE_TASKS_CONFIGS: Record<string, CognitiveTasksConfig> = {
  "0.1.0": rawCognitiveTasksV0_1 as CognitiveTasksConfig,
};

export function getCognitiveTasksConfig(version: string = "0.1.0"): CognitiveTasksConfig {
  const config = COGNITIVE_TASKS_CONFIGS[version];
  if (!config) throw new Error(`Unknown cognitive-tasks config version: ${version}`);
  return config;
}

/**
 * Retest cadence for longitudinal monitoring. Interval by risk band, a minimum-interval floor (guards
 * against practice effects on early retest), and the "due soon" window. PLACEHOLDER intervals pending
 * clinical sign-off; clinician-overridable per patient.
 */
export interface MonitoringConfig {
  version: string;
  status: string;
  intervalDaysByBand: { low: number; some: number; elevated: number };
  minIntervalDays: number;
  dueSoonWindowDays: number;
  reliableChange: { recallDropPoints: number; postProbRisePct: number; confirmConsecutive: number };
  /** Model-risk spread (percentage points) at/above which a patient's screenings are flagged inconsistent. */
  inconsistentSpreadPct: number;
}
const MONITORING_CONFIGS: Record<string, MonitoringConfig> = {
  "0.1.0": rawMonitoringV0_1 as MonitoringConfig,
};
export function getMonitoringConfig(version: string = "0.1.0"): MonitoringConfig {
  const config = MONITORING_CONFIGS[version];
  if (!config) throw new Error(`Unknown monitoring config version: ${version}`);
  return config;
}

/** Prognostic monitoring-risk stratifier — the universal/longitudinal layer (NOT the screening tier).
 *  Relative stratum only, clinician-only, drives re-screen cadence. All placeholders pending sign-off +
 *  own-data calibration (validated approach: NACC longitudinal conversion analysis, docs/nacc-mapping.md §9). */
export interface PrognosisConfig {
  version: string;
  status: string;
  _note?: string;
  weights: { age: number; executive: number; memory: number; fluency: number; speed: number };
  age_risk_by_band: Record<string, number>;
  memory: { ref_mean: number; sd: number };
  strata: { typical_at: number; elevated_at: number };
  cadence_factor: Record<string, number>;
}
const PROGNOSIS_CONFIGS: Record<string, PrognosisConfig> = {
  "0.1.0": rawPrognosisV0_1 as PrognosisConfig,
};
export function getPrognosisConfig(version: string = "0.1.0"): PrognosisConfig {
  const config = PROGNOSIS_CONFIGS[version];
  if (!config) throw new Error(`Unknown prognosis config version: ${version}`);
  return config;
}

/** CLINICIAN-ONLY cognitive-profile read — where impairment falls (the profile SHAPE), NOT a diagnosis,
 *  subtype, or stage. Decision support only; emitted for impaired screens. All placeholders pending sign-off
 *  + own-data calibration (validated approach: NACC subtype-separability analysis, docs/nacc-mapping.md §11). */
export interface CognitiveProfileConfig {
  version: string;
  status: string;
  _note?: string;
  /** Which domain keys inform each profile pole (amnestic vs dysexecutive) + the non-specific set. */
  poles: { amnestic: string[]; dysexecutive: string[]; nonspecific: string[] };
  /** Display order of domains in the detail table. */
  domain_order: string[];
  /** Delayed-recall impairment-z norm: z = (ref_mean - recall) / sd. */
  memory: { ref_mean: number; sd: number; _note?: string };
  /** Per-domain impairment-z severity bands (higher z = worse). */
  severity: { mild_z_at_least: number; marked_z_at_least: number; _note?: string };
  /** Two-way lean contrast thresholds. Confidence is capped at low/moderate (never high). */
  lean: { scale: number; label_threshold: number; confident_at: number; min_domains_for_moderate: number; _note?: string };
}
const COGNITIVE_PROFILE_CONFIGS: Record<string, CognitiveProfileConfig> = {
  "0.1.0": rawCognitiveProfileV0_1 as CognitiveProfileConfig,
};
export function getCognitiveProfileConfig(version: string = "0.1.0"): CognitiveProfileConfig {
  const config = COGNITIVE_PROFILE_CONFIGS[version];
  if (!config) throw new Error(`Unknown cognitive-profile config version: ${version}`);
  return config;
}

/**
 * Validated informant (AD8/IQCODE) + functional (FAQ) instruments as LR-ready signals.
 * PLACEHOLDER item wording/cutoffs/LRs pending licensing + calibration + clinical review.
 * NOT yet fused (would double-count the prior's informant/functional) — see scoring/instruments.
 */
export interface InstrumentLr { pos: number; neg: number }
export type InstrumentScoreMethod = "count_yes" | "sum" | "mean" | "sum_points";
export type InstrumentPositiveWhen = "at_or_above" | "at_or_below" | "below";
export interface InstrumentDef {
  name: string;
  domain: string;
  respondent?: string;
  scale: string;
  score_method: InstrumentScoreMethod;
  cutoff: number;
  positive_when: InstrumentPositiveWhen;
  lr: InstrumentLr;
  instruction?: string;
  /** Items: strings, or {text,max_points} for points-scored instruments (GPCOG). */
  items: Array<string | { text: string; max_points: number }>;
  self_harm_item_index?: number;
  severity?: Array<{ min: number; label: string }>;
  _evidence?: string;
  _safety_note?: string;
}
export interface InstrumentsConfig {
  version: string;
  status: string;
  note?: string;
  instruments: Record<string, InstrumentDef>;
}

const INSTRUMENTS_CONFIGS: Record<string, InstrumentsConfig> = {
  "0.1.0": rawInstrumentsV0_1 as InstrumentsConfig,
};

export function getInstrumentsConfig(version: string = "0.1.0"): InstrumentsConfig {
  const config = INSTRUMENTS_CONFIGS[version];
  if (!config) throw new Error(`Unknown instruments config version: ${version}`);
  return config;
}

/**
 * Five-Word Test / recognition / clock / fluency scoring constants + stimulus content for the clinic
 * questionnaire (Brief constraint 9 — the clinical cutoffs + word lists a reviewer must sign off live
 * in versioned config, not in code). PLACEHOLDER values pending clinician + localization review.
 */
export interface FwtWordForm {
  en: string[];
  es: string[];
  fr: string[];
  de: string[];
}
/** One naming item: the target `answer`, a `prompt` (description shown until a validated line drawing is
 *  added), and an optional `image` (a data-URI/asset path that makes it true visual confrontation naming). */
export interface FwtNamingItem {
  answer: string;
  prompt: string;
  image?: string;
}
export interface FwtConfig {
  version: string;
  status: string;
  note?: string;
  recall: {
    total_recall_positive_at_most: number;
    free_recall_intact_at_least: number;
    encoding_valid_at_least: number;
    _note?: string;
  };
  recognition: { intact_at_least: number; max_false_alarms: number; _note?: string };
  /** Session-validity time thresholds (audit M20). Drive a "retest" recommendation only — never the score. */
  validity: { recall_suspicious_ms: number; delay_min_ms: number; _note?: string };
  clock: { min_points: number; min_coverage: number; hesitation_gap_ms: number; target_times: number[][]; _note?: string };
  fuzzy_match: { exact_max_len: number; long_min_len: number; tol_default: number; tol_long: number; _note?: string };
  fluency: {
    sd: number;
    reference_education_years: number;
    education_adj_per_year: number;
    education_adj_clamp_min: number;
    education_adj_clamp_max: number;
    band_within_z_at_least: number;
    band_borderline_z_at_least: number;
    base_by_age: Record<string, number>;
    _note?: string;
  };
  /** SDMT-style processing-speed task (the vascular/subcortical detector). */
  processing_speed: {
    time_limit_seconds: number;
    symbols: string[];
    min_attempts_valid: number;
    positive_if_z_at_most: number;
    sd: number;
    reference_education_years: number;
    education_adj_per_year: number;
    education_adj_clamp_min: number;
    education_adj_clamp_max: number;
    expected_by_age: Record<string, number>;
    _note?: string;
  };
  /** Trail Making Test (executive / set-shifting) — the domain SDMT speed + memory miss. NOT auto-fused. */
  trail_making: {
    targets_a: number;
    targets_b: number;
    min_targets_valid: number;
    positive_if_z_at_least: number;
    sd_seconds: number;
    reference_education_years: number;
    education_adj_per_year: number;
    education_adj_clamp_min: number;
    education_adj_clamp_max: number;
    expected_b_seconds_by_age: Record<string, number>;
    /** B-minus-A executive CONTRAST norm — the FUSED executive signal (isolated from raw speed; NACC §10). */
    contrast: {
      expected_b_minus_a_seconds_by_age: Record<string, number>;
      sd_seconds: number;
      positive_if_z_at_least: number;
      _note?: string;
    };
    _note?: string;
  };
  /** Confrontation/responsive NAMING (anomia) — supplementary, NOT fused. Normed like fluency; items are
   *  per-language (es/fr/de may be empty pending localization, in which case naming is skipped for them). */
  naming: {
    sd: number;
    reference_education_years: number;
    education_adj_per_year: number;
    education_adj_clamp_min: number;
    education_adj_clamp_max: number;
    band_within_z_at_least: number;
    band_borderline_z_at_least: number;
    base_by_age: Record<string, number>;
    items: { en: FwtNamingItem[]; es: FwtNamingItem[]; fr: FwtNamingItem[]; de: FwtNamingItem[] };
    _note?: string;
  };
  categories: FwtWordForm & { _note?: string };
  forms: FwtWordForm[];
}

const FWT_CONFIGS: Record<string, FwtConfig> = {
  "0.1.0": rawFwtV0_1 as FwtConfig,
};

export function getFwtConfig(version: string = "0.1.0"): FwtConfig {
  const config = FWT_CONFIGS[version];
  if (!config) throw new Error(`Unknown FWT config version: ${version}`);
  return config;
}

/**
 * Versioned scoring configs. This package is the single source of truth for
 * every statistical constant in the system (system-architecture §6 / §8):
 * /services/api/scoring and (later) /services/analytics/detection both read
 * from here — neither hardcodes constants.
 */
export const SCORING_CONFIGS: Record<string, ScoringConfig> = {
  "0.1.0": rawV0_1 as ScoringConfig,
};

/** The config version currently used for live scoring. */
export const ACTIVE_VERSION = "0.1.0";

export function getScoringConfig(version: string = ACTIVE_VERSION): ScoringConfig {
  const config = SCORING_CONFIGS[version];
  if (!config) {
    throw new Error(`Unknown scoring config version: ${version}`);
  }
  return config;
}
