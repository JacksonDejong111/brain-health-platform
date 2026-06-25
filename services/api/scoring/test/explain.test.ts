import { describe, expect, it } from "vitest";
import { explainScreening } from "../src/index.js";
import { baseIntake } from "./fixtures.js";

/**
 * Signal trace — the transparent "how we read your answers" view. Locks the bug seen live
 * (raw codes leaking instead of friendly labels) and the cap + confirmatory accuracy fixes.
 */
const highRisk = baseIntake({
  ageBand: "70-74",
  scd: "scd_definite",
  informant: "inf_concern",
  functional: "func_multi",
  famhx: "famhx_yes",
});

describe("explainScreening", () => {
  it("uses friendly labels for every factor — never the raw code", () => {
    const t = explainScreening(highRisk);
    for (const f of t.factors) {
      expect(f.label).not.toBe(f.code); // e.g. scd_definite -> 'You're definitely concerned...'
    }
    expect(t.factors.map((f) => f.label)).toContain("Family history of dementia");
    expect(t.factors.some((f) => f.code === "scd_definite" && f.label.length > 12)).toBe(true);
  });

  it("flags when the combined multiplier was capped (factors overstate the real effect)", () => {
    const t = explainScreening(highRisk);
    const rawProduct = t.factors.reduce((a, f) => a * f.multiplier, 1);
    expect(rawProduct).toBeGreaterThan(t.appliedMultiplier); // raw exceeds applied
    expect(t.multiplierCapped).toBe(true);
  });

  it("shows the confirmatory step so the final % and tier reconcile with a rule_in result", () => {
    const stage1 = explainScreening(highRisk, { testPositive: true });
    expect(stage1.signals?.map((s) => s.source)).toEqual(["cognitive"]);

    const confirmed = explainScreening(highRisk, { testPositive: true, confirmatoryPositive: true });
    expect(confirmed.signals?.map((s) => s.source)).toContain("confirmatory");
    expect(confirmed.tier).toBe(3); // rule_in only reached via the confirmatory step
    expect(confirmed.postTestPercent).toBeGreaterThan(stage1.postTestPercent!);
  });

  it("omits the post-test step until the cognitive test has run", () => {
    const t = explainScreening(highRisk);
    expect(t.signals).toBeUndefined();
    expect(t.postTestPercent).toBeUndefined();
  });
});
