import type {
  AgeBand,
  CardiometabolicCode,
  FamhxCode,
  FunctionalCode,
  HearingCode,
  InformantCode,
  ScdCode,
  Sex,
  Target,
  Test,
  Tier,
  Zone,
} from "./codes.js";

/** A fused likelihood-ratio signal applied at the post-test update (Amendments v3 §2). */
export interface FusionSignal {
  /**
   * Which signal. cognitive = the primary memory-recall test; memory_pattern = the recognition-trial
   * storage-vs-retrieval refinement; clock = the clock-drawing task (visuospatial + executive, one
   * observation); processing_speed = the SDMT-style speeded task (vascular/subcortical detector);
   * executive = the Trail-Making B-minus-A CONTRAST (set-shifting isolated from raw speed);
   * profile = the cross-domain coherence feature (brief v3 multi-domain assessment); plus consented
   * passive speech and eye-tracking. Informant is in the prior, not fused.
   */
  source:
    | "cognitive"
    | "informant"
    | "speech"
    | "eye_tracking"
    | "memory_pattern"
    | "clock"
    | "processing_speed"
    | "executive"
    | "profile";
  lr: number;
}

/**
 * The scored intake (scoring spec §4 items 1-8) plus the non-scored gate inputs
 * (§3). `ageBand` is `null` when the user is below the age floor — the eligibility
 * gate consumes that case before any scoring runs.
 */
export interface Intake {
  // Item 1 (anchor) — null means below the age floor (< 55)
  ageBand: AgeBand | null;

  // Items 2-7 (risk multipliers)
  scd: ScdCode;
  informant: InformantCode;
  functional: FunctionalCode;
  famhx: FamhxCode;
  cardiometabolic: CardiometabolicCode[]; // multi-select, may be empty
  hearing: HearingCode;

  // Item 8 — modifier, NOT a prior multiplier (adjusts test cutoff / recorded as confound)
  educationYears: number | null;

  // Demographics as features for normalization (optional; reduce confound-driven false
  // positives). Age is the prior anchor (ageBand); sex is optional and used only by the
  // cross-sectional normative comparison.
  sex?: Sex | null;

  // --- Non-scored gate inputs (scoring spec §3) ---
  /** G2 — did the change come on suddenly (days / a couple of weeks)? */
  acuteOnset: boolean;
  /** G3 — self-rated fluency in the test language is too low to test validly. */
  lowLanguageFluency: boolean;
  /** Uncorrected severe sensory deficit that prevents completing the tasks. */
  sensoryBlock: boolean;
  /** G4 — brief 2-item mood screen (PHQ-2) is positive. A flag, not a block. */
  moodScreenPositive: boolean;
}

export type GateStatus = "PASS" | "BLOCK" | "DIVERT";

/** Result of the hard eligibility gates (scoring spec §3), evaluated before scoring. */
export interface GateResult {
  status: GateStatus;
  /** Machine-readable reason; maps to a routing/copy path. */
  reason?:
    | "age_below_floor"
    | "acute_onset"
    | "low_language_fluency"
    | "sensory_block";
  /** Human-readable explanation (clinician-reviewable copy lives in routing). */
  message?: string;
}

/** Pre-test stage output: risk profile converted to a probability, no test yet. */
export interface PreTestResult {
  stage: "pre_test";
  target: Target;
  anchorOdds: number;
  /** Capped product of risk multipliers actually applied. */
  appliedMultiplier: number;
  preTestOdds: number;
  preTestProb: number;
  /** True when no informant was available (inf_none) — reduced confidence. */
  lowConfidence: boolean;
  /** PHQ-2 positive — depression confound; route to care regardless of result. */
  moodFlag: boolean;
}

/** Post-test stage output: pre-test prior updated by the cognitive-test likelihood ratio. */
export interface PostTestResult {
  stage: "post_test";
  target: Target;
  test: Test;
  testPositive: boolean;
  appliedMultiplier: number;
  preTestProb: number;
  /** The cognitive-test likelihood ratio (the primary signal). */
  likelihoodRatio: number;
  /** Capped product of ALL fused signal LRs actually applied (Amendments v3 §2). */
  fusedLikelihoodRatio: number;
  /** The independent signals fused into the post-test update. */
  signals: FusionSignal[];
  postTestOdds: number;
  postTestProb: number;
  /** Two-cutoff routing zone (Amendments v3 §1) — the primary cross-sectional routing output. */
  zone: Zone;
  /** Tier retained for result-string selection (derived from the zone). */
  tier: Tier;
  lowConfidence: boolean;
  moodFlag: boolean;
}

/**
 * Self-vs-informant awareness discrepancy (project brief v3 — the reduced-insight / denial case).
 * Self-report (`scd`) and informant report (`informant`) already enter the prior as separate
 * multipliers; this is their CONTRAST — the signal that catches the person who does not report their
 * own decline. `informant` is null when no informant has been assessed yet (the clinic self-screen has
 * none until the clinician records the AD8), and a discrepancy is not computable then.
 *
 *   informant_exceeds_self — informant reports more concern than the patient (reduced-insight pattern).
 *   self_exceeds_informant — the patient reports more concern than the informant (worried-well leaning).
 *   concordant             — self and informant agree.
 *
 * `reducedInsight` is the sharp, decision-relevant flag: the informant is clearly concerned
 * (inf_concern) while the patient reports little or none. SURFACED to the clinician; NOT fused into the
 * tier yet (pending calibration + clinical sign-off — scoring.v0_1.json fusion.lr_insight_discrepancy).
 */
export type InsightDirection = "informant_exceeds_self" | "self_exceeds_informant" | "concordant";
export interface InsightDiscrepancy {
  /** The patient's own concern level. */
  self: ScdCode;
  /** The informant's concern level, or null when no informant has been assessed yet. */
  informant: InformantCode | null;
  /** null exactly when `informant` is null (not computable without an informant). */
  direction: InsightDirection | null;
  /** Informant clearly concerned (inf_concern) while the patient reports little/none. */
  reducedInsight: boolean;
}

export type ScoreResult = GateResult | PreTestResult | PostTestResult;
