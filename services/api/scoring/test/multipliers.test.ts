import { describe, expect, it } from "vitest";
import { computeMultiplier, computePostTest, computePreTest } from "../src/index.js";
import { getScoringConfig, prevalenceFor } from "@dp/config";
import { baseIntake } from "./fixtures.js";

const config = getScoringConfig();

describe("risk multipliers §5.2-5.3", () => {
  it("cardiometabolic group is capped at 1.6 (1.3 × 1.3 = 1.69 → 1.6)", () => {
    const both = baseIntake({ cardiometabolic: ["hypertension", "diabetes"] });
    expect(computeMultiplier(config, both)).toBeCloseTo(1.6, 5);
  });

  it("a single cardiometabolic factor contributes 1.3", () => {
    const one = baseIntake({ cardiometabolic: ["hypertension"] });
    expect(computeMultiplier(config, one)).toBeCloseTo(1.3, 5);
  });

  it("neutral states contribute nothing (multiplier 1.0)", () => {
    expect(computeMultiplier(config, baseIntake())).toBeCloseTo(1.0, 5);
  });

  it("the overall product is capped at MULTIPLIER_CAP (8.0)", () => {
    const stacked = baseIntake({
      scd: "scd_definite", // 1.7
      informant: "inf_concern", // 2.5
      functional: "func_multi", // 3.0
      famhx: "famhx_yes", // 1.5
      hearing: "hearing_untreated", // 1.5
      cardiometabolic: ["hypertension", "diabetes"], // 1.6
    });
    // raw product is well over 40; must clamp to the cap
    expect(computeMultiplier(config, stacked)).toBeCloseTo(8.0, 5);
  });
});

describe("targets and tests §5.1, §6", () => {
  it("MCI prevalence scales the dementia anchor by mci_scale (2.2), clamped < 0.95", () => {
    expect(prevalenceFor(config, "mci", "65-69")).toBeCloseTo(0.022 * 2.2, 5);
    expect(prevalenceFor(config, "mci", "85+")).toBeCloseTo(Math.min(0.27 * 2.2, 0.95), 5);
  });

  it("MoCA/MCI scores end to end without throwing", () => {
    const intake = baseIntake({ ageBand: "75-79", scd: "scd_definite" });
    const pre = computePreTest(intake, { target: "mci" });
    expect(pre.preTestProb).toBeGreaterThan(0);

    const post = computePostTest(intake, true, { target: "mci", test: "moca" });
    expect(post.likelihoodRatio).toBe(3.56);
    expect(post.postTestProb).toBeGreaterThan(pre.preTestProb);
  });

  it("throws when no likelihood ratio is configured for the test/target pair", () => {
    expect(() => computePostTest(baseIntake(), true, { target: "mci", test: "mini_cog" })).toThrow();
  });
});
