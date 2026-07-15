import { describe, expect, it } from "vitest";
import { computePrognosis } from "../src/index.js";

/**
 * Prognostic monitoring-risk stratifier — a RELATIVE stratum (low/typical/elevated), never a probability.
 * Weighted mean of the available baseline risk-z's + age; missing domains are omitted (weight redistributed).
 * All weights/thresholds are placeholders (config), so these assert the MECHANISM, not the exact numbers.
 */
describe("computePrognosis — relative monitoring-risk stratum (not a probability)", () => {
  it("a low-risk baseline profile -> 'low'", () => {
    const p = computePrognosis({ ageRisk: -1, memoryRisk: -0.5, fluencyRisk: -1, speedRisk: -1, executiveRisk: -1 });
    expect(p.stratum).toBe("low");
    expect(p.componentsUsed).toEqual(["age", "memory", "fluency", "speed", "executive"]);
  });

  it("a high-risk baseline profile -> 'elevated'", () => {
    const p = computePrognosis({ ageRisk: 2, memoryRisk: 2.5, fluencyRisk: 2, speedRisk: 2, executiveRisk: 2 });
    expect(p.stratum).toBe("elevated");
  });

  it("omits un-administered domains (weight redistributed), age always present", () => {
    // Age-only (stage-1 rule-out with nothing else) still yields a stratum from the age term alone.
    const p = computePrognosis({ ageRisk: 0.5 });
    expect(p.componentsUsed).toEqual(["age"]);
    expect(["low", "typical", "elevated"]).toContain(p.stratum);
    // Adding a domain changes the index (it's a weighted mean, not ignored).
    const p2 = computePrognosis({ ageRisk: 0.5, memoryRisk: 3 });
    expect(p2.index).toBeGreaterThan(p.index);
    expect(p2.componentsUsed).toContain("memory");
  });

  it("returns an index (for the clinician/audit) but the surfaced value is the stratum, not a probability", () => {
    const p = computePrognosis({ ageRisk: 0 });
    expect(typeof p.index).toBe("number");
    expect(p).not.toHaveProperty("probability");
  });
});
