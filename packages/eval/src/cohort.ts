import type { AgeBand, CardiometabolicCode, Intake, Sex } from "@dp/contracts";
import { getScoringConfig } from "@dp/config";
import { Prng, clamp01 } from "./prng.js";

/**
 * Synthetic-cohort generator for FACE-VALIDITY / DESIGN verification — NOT clinical validation.
 *
 * The honesty rule: if we generated people from the SAME likelihood ratios the engine assumes,
 * the engine would "pass" tautologically. So the generative model here is deliberately allowed to
 * DIFFER from the engine's assumptions, on three axes a reviewer actually cares about:
 *   1. true test operating characteristics (sens/spec) ≠ the engine's assumed LRs;
 *   2. correlation between the fused signals (the engine assumes conditional independence in §2);
 *   3. reference-standard label noise.
 * Nothing here claims to reproduce real disease. It measures how the routing DESIGN behaves at a
 * realistic base rate and how it degrades when its own assumptions are violated.
 */

/** TRUE operating characteristics of a binary test in this synthetic world. */
export interface TestTruth {
  sens: number;
  spec: number;
}

export interface CohortParams {
  n: number;
  seed: number;
  /** Multiply the engine's age-band dementia prevalence to get the TRUE base rate (1 = realistic). */
  truePrevalenceScale: number;
  /** TRUE stage-1 cognitive (Mini-Cog) operating characteristics. Engine ASSUMES LR+6.56 / LR-0.10. */
  cognitive: TestTruth;
  /** TRUE confirmatory (stage-2) operating characteristics. */
  confirmatory: TestTruth;
  /** Optional consented speech signal: truth + the fraction of people who consented to it. */
  speech?: TestTruth & { coverage: number };
  /**
   * Processing-speed task (SDMT-style) truth + coverage. Modeled as another case-associated fused
   * signal (its own sens/spec, coupled by `correlation`) — the synthetic world does NOT model distinct
   * disease subtypes, so this shows the fusion + calibration behavior, not a vascular-vs-AD split.
   */
  speed?: TestTruth & { coverage: number };
  /**
   * Latent coupling of the fused signals, 0..1. 0 = conditionally independent given case status
   * (what the engine assumes). >0 = the cognitive/confirmatory/speech signals share a latent
   * "severity", so a positive on one makes a positive on another more likely beyond what case
   * status explains — i.e. it VIOLATES the §2 independence assumption and inflates the fused LR.
   */
  correlation: number;
  /** Reference-standard imperfection: fraction of TRUE labels flipped (0..1). */
  labelNoise: number;
}

export const DEFAULT_PARAMS: CohortParams = {
  n: 20000,
  seed: 42,
  truePrevalenceScale: 1,
  // Literature-range Mini-Cog (~sens 0.76–0.99, spec 0.83–0.93); we pick mid values that do NOT
  // imply the engine's assumed LR+6.56/LR-0.10, so the comparison is non-circular.
  cognitive: { sens: 0.82, spec: 0.88 },
  confirmatory: { sens: 0.85, spec: 0.9 },
  // Everyone does the speed task in the clinic product (coverage 1). True operating chars chosen to
  // DIFFER from the engine's assumed lr_speed (2.0/0.7): sens 0.60/spec 0.72 -> LR+ ~2.14, LR- ~0.56.
  speed: { sens: 0.6, spec: 0.72, coverage: 1 },
  correlation: 0,
  labelNoise: 0,
};

export interface VirtualPerson {
  intake: Intake;
  /** Ground-truth case label (post label-noise) used to score the engine. */
  trueCase: boolean;
  /** Latent severity that drives the (optionally correlated) test signals. */
  severity: number;
  cognitivePositive: boolean;
  confirmatoryPositive: boolean;
  speech?: "pos" | "neg";
  speed?: "pos" | "neg";
}

/**
 * Age distribution of the GATED screening population (older / concerned), not the whole workforce.
 * The dementia-screening layer activates only for this subset (Brief constraint 7).
 */
const AGE_WEIGHTS: Record<AgeBand, number> = {
  "55-59": 22,
  "60-64": 22,
  "65-69": 20,
  "70-74": 16,
  "75-79": 11,
  "80-84": 6,
  "85+": 3,
};

/**
 * TRUE risk-factor associations: P(present | case) vs P(present | non-case). These encode the
 * synthetic world's reality; the engine's multipliers are its ASSUMPTIONS about them — the two
 * are intentionally not identical.
 */
const RF = {
  scdDefinite: { case: 0.5, ctrl: 0.05 },
  scdMild: { case: 0.3, ctrl: 0.25 },
  infConcern: { case: 0.55, ctrl: 0.08 },
  funcMulti: { case: 0.4, ctrl: 0.03 },
  funcOne: { case: 0.3, ctrl: 0.12 },
  famhx: { case: 0.45, ctrl: 0.3 },
  htn: { case: 0.5, ctrl: 0.35 },
  dm: { case: 0.3, ctrl: 0.15 },
  hearing: { case: 0.4, ctrl: 0.25 },
} as const;

/** Probability of a positive test for a person, given truth + latent severity coupling. */
function positiveProb(isCase: boolean, truth: TestTruth, severity: number, correlation: number): number {
  const base = isCase ? truth.sens : 1 - truth.spec;
  // Shared-severity nudge: same latent shifts every coupled signal in the same direction.
  return clamp01(base + correlation * 0.18 * severity);
}

export function generateCohort(params: CohortParams): VirtualPerson[] {
  const config = getScoringConfig();
  const rng = new Prng(params.seed);
  const people: VirtualPerson[] = [];

  for (let i = 0; i < params.n; i++) {
    const ageBand = rng.pick(AGE_WEIGHTS);
    const truePrev = clamp01(config.age_prevalence.dementia[ageBand] * params.truePrevalenceScale);
    let isCase = rng.bernoulli(truePrev);

    // Latent severity shared across the fused signals (only bites when correlation > 0).
    const severity = (isCase ? 1 : -0.4) + rng.normal();

    // --- Risk factors (drive the Bayesian PRIOR; their truth ≠ the engine's multipliers) ---
    const scd = rng.bernoulli(isCase ? RF.scdDefinite.case : RF.scdDefinite.ctrl)
      ? "scd_definite"
      : rng.bernoulli(isCase ? RF.scdMild.case : RF.scdMild.ctrl)
        ? "scd_mild"
        : "scd_none";
    const informant = rng.bernoulli(isCase ? RF.infConcern.case : RF.infConcern.ctrl) ? "inf_concern" : "inf_none";
    const functional = rng.bernoulli(isCase ? RF.funcMulti.case : RF.funcMulti.ctrl)
      ? "func_multi"
      : rng.bernoulli(isCase ? RF.funcOne.case : RF.funcOne.ctrl)
        ? "func_one"
        : "func_none";
    const famhx = rng.bernoulli(isCase ? RF.famhx.case : RF.famhx.ctrl) ? "famhx_yes" : "famhx_no";
    const cardiometabolic: CardiometabolicCode[] = [];
    if (rng.bernoulli(isCase ? RF.htn.case : RF.htn.ctrl)) cardiometabolic.push("hypertension");
    if (rng.bernoulli(isCase ? RF.dm.case : RF.dm.ctrl)) cardiometabolic.push("diabetes");
    const hearing = rng.bernoulli(isCase ? RF.hearing.case : RF.hearing.ctrl) ? "hearing_untreated" : "hearing_ok";

    const sex: Sex = rng.bernoulli(0.5) ? "F" : "M";
    const educationYears = Math.round(Math.max(6, Math.min(22, 13 + 3 * rng.normal())));

    const intake: Intake = {
      ageBand,
      scd,
      informant,
      functional,
      famhx,
      cardiometabolic,
      hearing,
      educationYears,
      sex,
      // Gates are out of scope for this routing evaluation; keep them non-triggering.
      acuteOnset: false,
      lowLanguageFluency: false,
      sensoryBlock: false,
      moodScreenPositive: false,
    };

    // --- Test signals (these are what §2 fuses; correlation couples them) ---
    const cognitivePositive = rng.bernoulli(positiveProb(isCase, params.cognitive, severity, params.correlation));
    const confirmatoryPositive = rng.bernoulli(
      positiveProb(isCase, params.confirmatory, severity, params.correlation),
    );
    let speech: "pos" | "neg" | undefined;
    if (params.speech && rng.bernoulli(params.speech.coverage)) {
      speech = rng.bernoulli(positiveProb(isCase, params.speech, severity, params.correlation)) ? "pos" : "neg";
    }
    let speed: "pos" | "neg" | undefined;
    if (params.speed && rng.bernoulli(params.speed.coverage)) {
      speed = rng.bernoulli(positiveProb(isCase, params.speed, severity, params.correlation)) ? "pos" : "neg";
    }

    // --- Reference-standard label noise (applied AFTER signals, like an imperfect gold standard) ---
    if (params.labelNoise > 0 && rng.bernoulli(params.labelNoise)) isCase = !isCase;

    people.push({ intake, trueCase: isCase, severity, cognitivePositive, confirmatoryPositive, speech, speed });
  }

  return people;
}
