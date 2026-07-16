import { describe, expect, it } from "vitest";
import { computeConfirmatory, computePostTest, stage1Outcome } from "../src/index.js";
import { getScoringConfig, routeZone, zoneToTier } from "@dp/config";
import { baseIntake } from "./fixtures.js";

const config = getScoringConfig();

/** §2 — independent-signal fusion. */
describe("post-test fusion (Amendments v3 §2)", () => {
  const intake = baseIntake({ ageBand: "75-79", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes" });

  it("defaults to the cognitive signal alone (back-compatible)", () => {
    const r = computePostTest(intake, true);
    expect(r.signals).toHaveLength(1);
    expect(r.signals[0]!.source).toBe("cognitive");
    expect(r.fusedLikelihoodRatio).toBeCloseTo(r.likelihoodRatio, 5);
  });

  it("fuses a consented positive speech signal, capped at FUSION_MULTIPLIER_CAP", () => {
    const r = computePostTest(intake, true, { speech: "pos" });
    expect(r.signals.map((s) => s.source)).toEqual(["cognitive", "speech"]);
    // 6.56 (mini_cog +) × 3.0 (speech +) = 19.68 → capped to 8.0
    expect(r.fusedLikelihoodRatio).toBeCloseTo(config.fusion.FUSION_MULTIPLIER_CAP, 5);
    expect(r.postTestProb).toBeGreaterThan(computePostTest(intake, true).postTestProb);
  });

  it("a negative speech signal pulls the fused LR down (no lower cap needed)", () => {
    const r = computePostTest(intake, true, { speech: "neg" });
    expect(r.fusedLikelihoodRatio).toBeCloseTo(6.56 * 0.4, 5);
  });

  it("fuses a consented eye-tracking signal (instruction-free, down-weighted)", () => {
    const r = computePostTest(intake, true, { eyeTracking: "pos" });
    expect(r.signals.map((s) => s.source)).toContain("eye_tracking");
    // 6.56 × 2.0 = 13.12 → capped to 8.0
    expect(r.fusedLikelihoodRatio).toBeCloseTo(config.fusion.FUSION_MULTIPLIER_CAP, 5);
  });

  it("stacks multiple independent signals (cognitive + speech + eye-tracking)", () => {
    const r = computePostTest(intake, true, { speech: "pos", eyeTracking: "pos" });
    expect(r.signals.map((s) => s.source)).toEqual(["cognitive", "speech", "eye_tracking"]);
  });
});

/** Multi-domain assessment (brief v3): domains fuse as features, never gates. */
describe("multi-domain fusion (brief v3)", () => {
  const intake = baseIntake({ ageBand: "70-74", informant: "inf_concern", functional: "func_one" });

  it("recognition storage pattern boosts vs retrieval pattern (recall positive)", () => {
    const base = computePostTest(intake, true).postTestProb;
    const storage = computePostTest(intake, true, { memoryPattern: "storage" }).postTestProb;
    const retrieval = computePostTest(intake, true, { memoryPattern: "retrieval" }).postTestProb;
    // Storage (recognition does NOT rescue) is AD-specific -> higher; retrieval (recognition preserved) -> lower.
    expect(storage).toBeGreaterThan(base);
    expect(retrieval).toBeLessThan(base);
    expect(storage).toBeGreaterThan(retrieval);
  });

  it("the clock task fuses as one visuospatial+executive observation", () => {
    const pos = computePostTest(intake, true, { clock: "pos" });
    const neg = computePostTest(intake, true, { clock: "neg" });
    expect(pos.signals.map((s) => s.source)).toContain("clock");
    expect(pos.postTestProb).toBeGreaterThan(neg.postTestProb);
  });

  it("the processing-speed task fuses independently (the vascular/subcortical detector)", () => {
    const pos = computePostTest(intake, true, { speed: "pos" });
    const neg = computePostTest(intake, true, { speed: "neg" });
    expect(pos.signals.map((s) => s.source)).toContain("processing_speed");
    expect(pos.postTestProb).toBeGreaterThan(neg.postTestProb);
    // It fuses even on a NEGATIVE memory test — its whole purpose is to catch cases a memory test misses.
    const onNegMemory = computePostTest(intake, false, { speed: "pos" });
    expect(onNegMemory.signals.map((s) => s.source)).toContain("processing_speed");
  });

  it("the executive contrast (Trails B-minus-A) fuses independently, even on a negative memory test", () => {
    const pos = computePostTest(intake, true, { executive: "pos" });
    const neg = computePostTest(intake, true, { executive: "neg" });
    expect(pos.signals.map((s) => s.source)).toContain("executive");
    expect(pos.postTestProb).toBeGreaterThan(neg.postTestProb);
    // Like speed, it catches cases a memory test misses — so it fuses on a negative memory result too.
    const onNegMemory = computePostTest(intake, false, { executive: "pos" });
    expect(onNegMemory.signals.map((s) => s.source)).toContain("executive");
  });

  it("the storage contrast is weighted more strongly than the other domain features", () => {
    expect(config.fusion.lr_memory_pattern.storage).toBeGreaterThan(config.fusion.lr_clock.pos);
    expect(config.fusion.lr_memory_pattern.storage).toBeGreaterThan(config.fusion.lr_profile);
  });

  it("a coherent cross-domain profile is a specificity-boosting feature", () => {
    const withProfile = computePostTest(intake, true, { coherentProfile: true }).postTestProb;
    const without = computePostTest(intake, true).postTestProb;
    expect(withProfile).toBeGreaterThan(without);
  });

  it("stacked domain signals never exceed the fusion cap (no runaway from gating)", () => {
    const r = computePostTest(intake, true, { memoryPattern: "storage", clock: "pos", speed: "pos", executive: "pos", coherentProfile: true, speech: "pos" });
    expect(r.fusedLikelihoodRatio).toBeLessThanOrEqual(config.fusion.FUSION_MULTIPLIER_CAP + 1e-9);
    expect(r.signals.map((s) => s.source)).toEqual(["cognitive", "speech", "memory_pattern", "clock", "processing_speed", "executive", "profile"]);
  });

  it("omitted domains are simply not fused (single-task screening unchanged)", () => {
    const r = computePostTest(intake, true);
    expect(r.signals).toHaveLength(1);
  });
});

/** Two-stage sequential screening (specificity-maximization). */
describe("two-stage sequential screening", () => {
  const intake = baseIntake({ ageBand: "75-79", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes" });

  it("stage 1 clears most (rule_out), monitors the middle, and refers positives to confirmation", () => {
    expect(stage1Outcome(0.05, config)).toBe("rule_out");
    expect(stage1Outcome(0.2, config)).toBe("monitor"); // between RULE_OUT and STAGE1_RULE_IN
    expect(stage1Outcome(0.77, config)).toBe("needs_confirmation");
  });

  it("a stage-1 positive does NOT route to a clinician — it needs a distinct confirmatory test", () => {
    const stage1 = computePostTest(intake, true); // prob ~0.77
    expect(stage1Outcome(stage1.postTestProb, config)).toBe("needs_confirmation");
  });

  it("rule_in (clinician) is reachable ONLY via a positive confirmatory stage", () => {
    const stage1 = computePostTest(intake, true);
    const confirmedPos = computeConfirmatory(stage1, true);
    expect(confirmedPos.confirmed).toBe(true);
    expect(confirmedPos.zone).toBe("rule_in");
    expect(confirmedPos.tier).toBe(3);

    const confirmedNeg = computeConfirmatory(stage1, false);
    expect(confirmedNeg.confirmed).toBe(false);
    expect(confirmedNeg.tier).toBe(1); // steps back to monitor, never a clinician route
  });

  it("missing signals are omitted, never imputed", () => {
    const r = computePostTest(intake, false); // negative test, no extra signals
    expect(r.signals).toHaveLength(1);
  });
});

/** §1 — two-cutoff, three-zone routing. */
describe("zone routing (Amendments v3 §1)", () => {
  it("classifies by the two calibrated cutoffs", () => {
    expect(routeZone(0.05, config)).toBe("rule_out");
    expect(routeZone(0.3, config)).toBe("monitor");
    expect(routeZone(0.7, config)).toBe("rule_in");
  });

  it("boundary values fall into the monitor zone (strict cutoffs)", () => {
    expect(routeZone(config.zones.RULE_OUT_CUT, config)).toBe("monitor"); // 0.10 is not < 0.10
    expect(routeZone(config.zones.RULE_IN_CUT, config)).toBe("monitor"); // 0.50 is not > 0.50
  });

  it("maps zones to provisional result-string tiers", () => {
    expect(zoneToTier("rule_out")).toBe(0);
    expect(zoneToTier("monitor")).toBe(1);
    expect(zoneToTier("rule_in")).toBe(3);
  });

  it("Example A: +ve test is rule_in (Tier 3), -ve test is rule_out (Tier 0)", () => {
    const intake = baseIntake({ ageBand: "75-79", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes" });
    const pos = computePostTest(intake, true);
    expect(pos.zone).toBe("rule_in");
    expect(pos.tier).toBe(3);
    const neg = computePostTest(intake, false);
    expect(neg.zone).toBe("rule_out");
    expect(neg.tier).toBe(0);
  });
});

/** Graded cognitive scoring (checklist §3): the raw score selects a per-band LR instead of pos/neg. */
describe("graded cognitive scoring", () => {
  const intake = baseIntake({ ageBand: "75-79", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes" });
  const bands = config.lr.mini_cog!.dementia!.bands!;
  const lrAt = (score: number) => bands.find((b) => score <= b.max_score)!.lr;

  it("is fully backward-compatible: no cognitiveScore -> the binary pos/neg LR (unchanged)", () => {
    expect(computePostTest(intake, true).likelihoodRatio).toBeCloseTo(config.lr.mini_cog!.dementia!.pos, 5);
    expect(computePostTest(intake, false).likelihoodRatio).toBeCloseTo(config.lr.mini_cog!.dementia!.neg, 5);
  });

  it("uses the per-score band LR when a raw cognitiveScore is supplied", () => {
    for (const score of [0, 1, 2, 3, 4, 5]) {
      const r = computePostTest(intake, score <= 3, { cognitiveScore: score });
      expect(r.likelihoodRatio).toBeCloseTo(lrAt(score), 5);
      expect(r.signals[0]!.source).toBe("cognitive");
      expect(r.signals[0]!.lr).toBeCloseTo(lrAt(score), 5);
    }
  });

  it("grades severity: worse recall -> higher post-test probability (monotonic)", () => {
    const probs = [0, 1, 2, 3, 4, 5].map((s) => computePostTest(intake, s <= 3, { cognitiveScore: s }).postTestProb);
    for (let i = 1; i < probs.length; i++) expect(probs[i]!).toBeLessThanOrEqual(probs[i - 1]! + 1e-9);
    expect(probs[0]!).toBeGreaterThan(probs[3]!); // recall 0 clearly worse than recall 3
    expect(probs[5]!).toBeLessThan(probs[4]!); // recall 5 more protective than recall 4
  });

  it("recovers information the single cutoff discards: recall 0 vs recall 3 differ though both are 'positive'", () => {
    const worst = computePostTest(intake, true, { cognitiveScore: 0 }).postTestProb;
    const borderline = computePostTest(intake, true, { cognitiveScore: 3 }).postTestProb;
    const binaryBoth = computePostTest(intake, true).postTestProb; // no score -> both map to the same pos LR
    expect(worst).toBeGreaterThan(borderline); // graded separates them
    expect(worst).toBeGreaterThan(binaryBoth); // recall 0 is worse than the flat binary positive
  });

  it("still fuses the other signals on top of the graded cognitive LR", () => {
    const r = computePostTest(intake, true, { cognitiveScore: 0, speed: "pos" });
    expect(r.signals.map((s) => s.source)).toEqual(["cognitive", "processing_speed"]);
    expect(r.signals[0]!.lr).toBeCloseTo(lrAt(0), 5);
  });
});
