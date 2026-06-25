import { describe, expect, it } from "vitest";
import { getDiagnosticTiersConfig } from "../src/index.js";

/**
 * The diagnostic-tier list is content pending clinical sign-off; this just locks the
 * contract the triage layer will read (Brief v2 constraints 3, 9). It does NOT validate
 * the clinical correctness of the list — that requires clinician review.
 */
describe("diagnostic_tiers config", () => {
  const cfg = getDiagnosticTiersConfig();

  it("is a draft placeholder, not yet signed off", () => {
    expect(cfg.status).toBe("draft");
    expect(cfg.note).toMatch(/CLINICAL SIGN-OFF/i);
  });

  it("encodes both the cheap-always and expensive-defer lists", () => {
    expect(cfg.cheap_first_line_always_encourage.length).toBeGreaterThan(0);
    expect(cfg.expensive_defer_for_low_risk.length).toBeGreaterThan(0);

    const cheap = cfg.cheap_first_line_always_encourage.map((p) => p.key);
    expect(cheap).toEqual(expect.arrayContaining(["basic_bloodwork", "p_tau217", "primary_care_visit"]));

    const expensive = cfg.expensive_defer_for_low_risk.map((p) => p.key);
    expect(expensive).toEqual(
      expect.arrayContaining(["mri", "fdg_pet", "eeg", "lumbar_puncture", "specialist_referral"]),
    );
  });

  it("frames deferral as 'not yet / monitor first', never care-avoidance", () => {
    expect(cfg.deferral_framing).toBe("not_yet_monitor_first");
    expect(cfg.never.toLowerCase()).toContain("never");
  });
});
