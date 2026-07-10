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

/**
 * Capped product of risk-factor multipliers (spec §5.2-5.3). Cardiometabolic
 * factors are combined and capped as a group (1.6) before the overall cap (8.0),
 * because correlated factors multiplied as if independent overstate risk.
 */
export function computeMultiplier(config: ScoringConfig, intake: Intake): number {
  let m = 1.0;

  if (intake.scd !== "scd_none") m *= multiplierFor(config, intake.scd);
  if (intake.informant === "inf_concern") m *= multiplierFor(config, intake.informant);
  if (intake.functional !== "func_none") m *= multiplierFor(config, intake.functional);
  if (intake.famhx === "famhx_yes") m *= multiplierFor(config, intake.famhx);
  if (intake.hearing === "hearing_untreated") m *= multiplierFor(config, intake.hearing);

  // Cardiometabolic group: combine present factors, then cap the group at 1.6.
  let cardio = 1.0;
  for (const code of intake.cardiometabolic) cardio *= multiplierFor(config, code);
  cardio = Math.min(cardio, config.multipliers.cardiometabolic_cap);
  m *= cardio;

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
 * Stage 2 — likelihood-ratio update once the cognitive test has run (spec §2, §9
 * step 4). Multiplies pre-test odds by LR+ (positive) or LR- (negative).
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
    coherentProfile?: boolean;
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
  const likelihoodRatio = testPositive ? lrPair.pos : lrPair.neg;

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

/** Map a post-test probability to a routing tier (spec §7). First band whose `max` it falls under. */
export function routeTier(prob: number, config: ScoringConfig): 0 | 1 | 2 | 3 {
  for (const band of config.tiers) {
    if (prob < band.max) return band.tier;
  }
  return config.tiers[config.tiers.length - 1]!.tier;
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
