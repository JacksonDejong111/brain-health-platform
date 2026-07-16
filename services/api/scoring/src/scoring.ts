import { getScoringConfig, prevalenceFor, routeZone, zoneToTier, type ScoringConfig } from "@dp/config";
import type {
  AgeBand,
  FusionSignal,
  InformantCode,
  InsightDirection,
  InsightDiscrepancy,
  Intake,
  PostTestResult,
  PreTestResult,
  RiskFactorCode,
  ScdCode,
  Target,
  Test,
  Tier,
  Zone,
} from "@dp/contracts";

/** Odds from a probability: p / (1 - p). */
const oddsFromProb = (p: number): number => p / (1 - p);
/** Probability from odds: o / (1 + o). */
const probFromOdds = (o: number): number => o / (1 + o);

/** Look up a factor multiplier; neutral states default to 1.0 (spec §5.2). */
function multiplierFor(config: ScoringConfig, code: RiskFactorCode): number {
  return config.multipliers[code] ?? 1.0;
}

/**
 * Anchor age band. Below the floor, the only path to scoring is the §3 exception
 * (informant concern + functional decline in a younger user). The spec gives no
 * sub-55 prevalence, so we anchor that case at the lowest band as a conservative
 * floor. CALIBRATION TODO: replace with a fitted sub-55 prior if the exception
 * population grows enough to estimate one.
 */
function anchorBand(intake: Intake): AgeBand {
  return intake.ageBand ?? "55-59";
}

/** One applied risk-factor multiplier contribution (cardiometabolic collapses to a single group entry). */
export interface MultiplierPart {
  code: string;
  multiplier: number;
}

/**
 * The ordered list of risk-factor multiplier contributions actually applied to the pre-test odds
 * (spec §5.2-5.3), with the cardiometabolic factors combined and capped as ONE group (1.6) before the
 * overall cap — correlated factors multiplied as if independent would overstate risk. This is the
 * single source of truth for WHICH factors count and how the cardio group is handled: `computeMultiplier`
 * reduces it to the capped product, and the signal-trace `explainMultiplier` lists it for the user. Keep
 * them derived from here so the trace can never drift from the number that actually drove the tier.
 */
export function multiplierParts(config: ScoringConfig, intake: Intake): MultiplierPart[] {
  const parts: MultiplierPart[] = [];
  if (intake.scd !== "scd_none") parts.push({ code: intake.scd, multiplier: multiplierFor(config, intake.scd) });
  if (intake.informant === "inf_concern") parts.push({ code: "inf_concern", multiplier: multiplierFor(config, "inf_concern") });
  if (intake.functional !== "func_none") parts.push({ code: intake.functional, multiplier: multiplierFor(config, intake.functional) });
  if (intake.famhx === "famhx_yes") parts.push({ code: "famhx_yes", multiplier: multiplierFor(config, "famhx_yes") });
  if (intake.hearing === "hearing_untreated") parts.push({ code: "hearing_untreated", multiplier: multiplierFor(config, "hearing_untreated") });
  if (intake.cardiometabolic.length) {
    let cardio = 1.0;
    for (const code of intake.cardiometabolic) cardio *= multiplierFor(config, code);
    parts.push({ code: "cardiometabolic", multiplier: Math.min(cardio, config.multipliers.cardiometabolic_cap) });
  }
  return parts;
}

/**
 * Capped product of the applied risk-factor multipliers (spec §5.2-5.3). See {@link multiplierParts}
 * for the per-factor selection + the cardiometabolic grouping this reduces over.
 */
export function computeMultiplier(config: ScoringConfig, intake: Intake): number {
  const m = multiplierParts(config, intake).reduce((acc, p) => acc * p.multiplier, 1.0);
  return Math.min(m, config.MULTIPLIER_CAP);
}

/** Ordinal severity of self-reported concern, for the awareness-discrepancy contrast. */
const SCD_RANK: Record<ScdCode, number> = { scd_none: 0, scd_mild: 1, scd_definite: 2 };
/** Ordinal severity of informant-reported concern. */
const INF_RANK: Record<InformantCode, number> = { inf_none: 0, inf_low: 1, inf_concern: 2 };

/**
 * Self-vs-informant awareness discrepancy (brief v3). A deterministic contrast of the patient's own
 * concern (`self`) against an informant's (`informant`) — distinct from the two prior multipliers that
 * model each in isolation. `informant === null` means no informant was assessed (the clinic self-screen,
 * before the clinician records the AD8) → not computable, so `direction` is null. `reducedInsight` —
 * informant clearly concerned while the patient reports little or none — is the pattern that flags the
 * person who does not report their own decline. SURFACED to the clinician; NOT (yet) fused into the tier:
 * see scoring.v0_1.json fusion.lr_insight_discrepancy (placeholder, OFF pending calibration + sign-off).
 */
export function insightDiscrepancy(self: ScdCode, informant: InformantCode | null): InsightDiscrepancy {
  if (informant === null) return { self, informant: null, direction: null, reducedInsight: false };
  const gap = INF_RANK[informant] - SCD_RANK[self];
  const direction: InsightDirection =
    gap > 0 ? "informant_exceeds_self" : gap < 0 ? "self_exceeds_informant" : "concordant";
  // "Clearly concerned" = inf_concern specifically; an inf_low gap is too weak to call reduced insight.
  const reducedInsight = informant === "inf_concern" && (self === "scd_none" || self === "scd_mild");
  return { self, informant, direction, reducedInsight };
}

/**
 * Stage 1 — pre-test probability from the risk profile (spec §2, §9 steps 2-3).
 * Run AFTER eligibility gates pass. Does not require the cognitive test.
 */
export function computePreTest(
  intake: Intake,
  options: { target?: Target; version?: string } = {},
): PreTestResult {
  const target = options.target ?? "dementia";
  const config = getScoringConfig(options.version);

  const prevalence = prevalenceFor(config, target, anchorBand(intake));
  const anchorOdds = oddsFromProb(prevalence);
  const appliedMultiplier = computeMultiplier(config, intake);
  const preTestOdds = anchorOdds * appliedMultiplier;

  return {
    stage: "pre_test",
    target,
    anchorOdds,
    appliedMultiplier,
    preTestOdds,
    preTestProb: probFromOdds(preTestOdds),
    lowConfidence: intake.informant === "inf_none",
    moodFlag: intake.moodScreenPositive,
  };
}

/**
 * Graded cognitive LR: the LR of the first band whose `max_score` is >= the score (bands ascending by
 * max_score); a score above the top band clamps to the last band. Lets the engine use the full score
 * instead of a single pos/neg cutoff. Falls back to 1.0 only if bands are empty (caller guards that).
 */
function gradedCognitiveLr(score: number, bands: Array<{ max_score: number; lr: number }>): number {
  const sorted = [...bands].sort((a, b) => a.max_score - b.max_score);
  for (const b of sorted) if (score <= b.max_score) return b.lr;
  return sorted.length ? sorted[sorted.length - 1]!.lr : 1;
}

/**
 * Stage 2 — likelihood-ratio update once the cognitive test has run (spec §2, §9
 * step 4). Multiplies pre-test odds by LR+ (positive) or LR- (negative), or — when a raw cognitive
 * score + a band table are supplied — a GRADED per-score LR (checklist §3 / graded:nacc §18).
 */
export function computePostTest(
  intake: Intake,
  testPositive: boolean,
  options: {
    target?: Target;
    test?: Test;
    version?: string;
    /**
     * Optional consented passive-speech signal to fuse (Amendments v3 §2). OFF by default
     * (the default behavior is the cognitive test alone).
     *
     * DECISION (resolved): the informant (AD8) signal is modeled ONCE — in the pre-test
     * prior (`inf_concern`), per the original scoring spec — and is deliberately NOT a
     * fusion signal here, to avoid double-counting it. Only genuinely independent signals
     * not already in the prior are fused: the cognitive test, consented passive speech,
     * and consented camera-based eye-tracking (instruction-free, literacy-independent).
     */
    speech?: "pos" | "neg";
    eyeTracking?: "pos" | "neg";
    /**
     * Multi-domain assessment (project brief v3). Each is a DOWN-WEIGHTED fusion feature into the one
     * model — never a per-domain pass/fail gate (that would multiply false positives). All optional /
     * off by default so single-task screenings are unchanged.
     *   memoryPattern — from the recognition trial: "storage" (recall fails AND recognition does NOT
     *     rescue) is the AD-specific pattern (boost); "retrieval" (recognition preserved) points to
     *     non-AD causes (down-weight). Only meaningful when the memory test is positive.
     *   clock — the clock-drawing task (visuospatial + executive) as ONE observation.
     *   speed — a speeded processing-speed task (SDMT-style symbol matching). The vascular / subcortical /
     *     mixed-dementia detector that a memory test cannot see (research: memory-only screens miss ~30%
     *     of vascular cases); intrinsically gaming-resistant (a timed task can't be faked faster). "pos" =
     *     slowed for age/education.
     *   coherentProfile — the cross-domain PATTERN feature: a coherent multi-domain profile is more
     *     specific to real disease than any single low score. Specificity-boosting when true.
     */
    memoryPattern?: "storage" | "retrieval";
    clock?: "pos" | "neg";
    speed?: "pos" | "neg";
    /**
     *   executive — set-shifting from the Trail-Making B-minus-A CONTRAST (not raw Trail B, which would
     *     double-count the `speed` signal). NACC UDS4 incremental validity (docs/nacc-mapping.md §10) showed
     *     this adds decisively beyond the fused memory+speed set and rescues executive/vascular cases those
     *     screens clear. "pos" = disproportionate set-shifting cost for age. Down-weighted placeholder LR.
     */
    executive?: "pos" | "neg";
    coherentProfile?: boolean;
    /**
     * GRADED cognitive scoring (checklist §3): the raw cognitive score (e.g. Five-Word-Test total recall,
     * 0-5). When provided AND the config has a `bands` table for this test, the cognitive LR is looked up by
     * score band instead of the binary pos/neg — recovering the discrimination a single cutoff discards
     * (graded:nacc §18: +0.064 AUC for the 0-5 recall). OMIT it and the engine uses pos/neg exactly as before
     * (fully backward-compatible). `testPositive` still gates the memory-pattern / coherent-profile features.
     */
    cognitiveScore?: number;
  } = {},
): PostTestResult {
  const target = options.target ?? "dementia";
  const test = options.test ?? "mini_cog";
  const config = getScoringConfig(options.version);

  const pre = computePreTest(intake, { target, version: options.version });

  const lrPair = config.lr[test]?.[target];
  if (!lrPair) {
    throw new Error(`No likelihood ratio configured for test=${test}, target=${target}`);
  }
  // Graded path when a raw score + a band table are both present; else the binary pos/neg step (unchanged).
  const likelihoodRatio =
    options.cognitiveScore != null && lrPair.bands && lrPair.bands.length > 0
      ? gradedCognitiveLr(options.cognitiveScore, lrPair.bands)
      : testPositive
        ? lrPair.pos
        : lrPair.neg;

  // §2 multiplicative fusion of independent signals. Missing signals are omitted (×1.0),
  // never imputed. Two-or-more agreeing signals are what should push past RULE_IN_CUT.
  const signals: FusionSignal[] = [{ source: "cognitive", lr: likelihoodRatio }];
  if (options.speech) {
    signals.push({ source: "speech", lr: config.fusion.lr_speech[options.speech] });
  }
  if (options.eyeTracking) {
    signals.push({ source: "eye_tracking", lr: config.fusion.lr_eye_tracking[options.eyeTracking] });
  }
  // Multi-domain fusion (brief v3) — each a down-weighted feature, all bounded by the cap below.
  if (options.memoryPattern) {
    signals.push({ source: "memory_pattern", lr: config.fusion.lr_memory_pattern[options.memoryPattern] });
  }
  if (options.clock) {
    signals.push({ source: "clock", lr: config.fusion.lr_clock[options.clock] });
  }
  if (options.speed) {
    signals.push({ source: "processing_speed", lr: config.fusion.lr_speed[options.speed] });
  }
  if (options.executive) {
    signals.push({ source: "executive", lr: config.fusion.lr_executive[options.executive] });
  }
  if (options.coherentProfile) {
    signals.push({ source: "profile", lr: config.fusion.lr_profile });
  }
  const rawFused = signals.reduce((acc, s) => acc * s.lr, 1);
  // Correlated signals overstate confidence; cap the upside as for the intake multipliers.
  const fusedLikelihoodRatio = Math.min(rawFused, config.fusion.FUSION_MULTIPLIER_CAP);

  const postTestOdds = pre.preTestOdds * fusedLikelihoodRatio;
  const postTestProb = probFromOdds(postTestOdds);
  const zone = routeZone(postTestProb, config);

  return {
    stage: "post_test",
    target,
    test,
    testPositive,
    appliedMultiplier: pre.appliedMultiplier,
    preTestProb: pre.preTestProb,
    likelihoodRatio,
    fusedLikelihoodRatio,
    signals,
    postTestOdds,
    postTestProb,
    zone,
    tier: zoneToTier(zone),
    lowConfidence: pre.lowConfidence,
    moodFlag: pre.moodFlag,
  };
}

export interface ConfirmatoryResult {
  stage: "confirmatory";
  target: Target;
  confirmatoryPositive: boolean;
  confirmatoryLr: number;
  stage1PostTestProb: number;
  postTestProb: number;
  zone: Zone;
  tier: Tier;
  /** True only when the confirmed (stage-2) probability reaches rule_in — the ONLY route to a clinician. */
  confirmed: boolean;
}

/**
 * Stage 2 of two-stage sequential screening. Runs ONLY on stage-1 positives. Fuses a
 * distinct, more-specific confirmatory test onto the stage-1 odds; rule_in (clinician) is
 * reached only if the confirmed probability clears RULE_IN_CUT (high PPV). Stage 1 alone
 * can never produce rule_in — this function is the only path to it.
 */
export function computeConfirmatory(
  stage1: PostTestResult,
  confirmatoryPositive: boolean,
  options: { version?: string } = {},
): ConfirmatoryResult {
  const config = getScoringConfig(options.version);
  const lrPair = config.confirmatory.lr[stage1.target];
  if (!lrPair) {
    throw new Error(`No confirmatory LR configured for target=${stage1.target}`);
  }
  const confirmatoryLr = confirmatoryPositive ? lrPair.pos : lrPair.neg;
  const postTestOdds = stage1.postTestOdds * confirmatoryLr;
  const postTestProb = probFromOdds(postTestOdds);
  const zone = routeZone(postTestProb, config);
  return {
    stage: "confirmatory",
    target: stage1.target,
    confirmatoryPositive,
    confirmatoryLr,
    stage1PostTestProb: stage1.postTestProb,
    postTestProb,
    zone,
    // Confirmed rule_in → Tier 3; otherwise step back to monitor (Tier 1), never higher.
    tier: zone === "rule_in" ? 3 : 1,
    confirmed: zone === "rule_in",
  };
}
