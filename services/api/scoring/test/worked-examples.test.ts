import { describe, expect, it } from "vitest";
import { computeMultiplier, computePostTest, computePreTest } from "../src/index.js";
import { getScoringConfig } from "@dp/config";
import { baseIntake } from "./fixtures.js";

/**
 * Reproduces the end-to-end worked examples from intake-scoring-spec §8
 * (Mini-Cog / dementia). These are the executable contract for the scoring math:
 * if the constants or the formula change, these numbers must be re-derived.
 */
describe("scoring spec §8 worked examples (Mini-Cog / dementia)", () => {
  const config = getScoringConfig();

  it("A — high-risk senior (78): 34% pre, +ve 77% Tier 3, -ve 5% Tier 0", () => {
    const intake = baseIntake({
      ageBand: "75-79",
      informant: "inf_concern",
      functional: "func_one",
      famhx: "famhx_yes",
    });

    expect(computeMultiplier(config, intake)).toBeCloseTo(7.5, 5); // 2.5 × 2.0 × 1.5, under cap

    const pre = computePreTest(intake);
    expect(pre.preTestProb).toBeCloseTo(0.34, 2);

    const pos = computePostTest(intake, true);
    expect(pos.postTestProb).toBeCloseTo(0.77, 2);
    expect(pos.tier).toBe(3);

    const neg = computePostTest(intake, false);
    expect(neg.postTestProb).toBeCloseTo(0.05, 2);
    expect(neg.tier).toBe(0); // a negative meaningfully reassures even here
  });

  it("B — low-risk younger adult (58): 0.8% pre, +ve 4.9% Tier 0", () => {
    const intake = baseIntake({ ageBand: "55-59", scd: "scd_mild" });

    expect(computeMultiplier(config, intake)).toBeCloseTo(1.3, 5);

    const pre = computePreTest(intake);
    expect(pre.preTestProb).toBeCloseTo(0.008, 3);

    const pos = computePostTest(intake, true);
    expect(pos.postTestProb).toBeCloseTo(0.049, 3);
    expect(pos.tier).toBe(0); // gating logic: a positive in a low-risk 58yo is a baseline, not an alarm
  });

  it("C — very high-risk senior (82): product capped to 8.0, 50% pre, +ve 87% Tier 3, -ve 9% Tier 0/1", () => {
    const intake = baseIntake({
      ageBand: "80-84",
      scd: "scd_definite",
      informant: "inf_concern",
      functional: "func_multi",
    });

    // raw product 1.7 × 2.5 × 3.0 = 12.75 → capped to 8.0
    expect(computeMultiplier(config, intake)).toBeCloseTo(8.0, 5);

    const pre = computePreTest(intake);
    expect(pre.preTestProb).toBeCloseTo(0.5, 2);

    const pos = computePostTest(intake, true);
    expect(pos.postTestProb).toBeCloseTo(0.87, 2);
    expect(pos.tier).toBe(3);

    const neg = computePostTest(intake, false);
    expect(neg.postTestProb).toBeCloseTo(0.09, 2);
    expect(neg.tier).toBe(0); // 9% → still monitor longitudinally
  });
});
