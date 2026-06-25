import { describe, expect, it } from "vitest";
import { DEFAULT_PARAMS, generateCohort, runFullEval, summarizeCrossSectional, type CohortParams } from "../src/index.js";

const PARAMS: CohortParams = { ...DEFAULT_PARAMS, n: 6000, seed: 123 };

describe("synthetic-cohort evaluation harness (design verification)", () => {
  it("is deterministic: same seed → identical headline metrics", () => {
    const a = summarizeCrossSectional(generateCohort(PARAMS));
    const b = summarizeCrossSectional(generateCohort(PARAMS));
    expect(a.aucStage1).toBe(b.aucStage1);
    expect(a.clinicianReferral.sensitivity).toBe(b.clinicianReferral.sensitivity);
    expect(a.funnel).toEqual(b.funnel);
  });

  it("conserves the cohort across the triage funnel (every person lands somewhere)", () => {
    const cs = summarizeCrossSectional(generateCohort(PARAMS));
    const f = cs.funnel;
    // rule_out + monitor_direct + (confirmed_clinician + confirm_back_to_monitor == needs_confirmation)
    expect(f.confirmedClinician + f.confirmBackToMonitor).toBe(f.needsConfirmation);
    expect(f.ruleOut + f.monitorDirect + f.needsConfirmation).toBe(cs.n);
  });

  it("produces valid operating characteristics in [0,1]", () => {
    const cs = summarizeCrossSectional(generateCohort(PARAMS));
    for (const v of [
      cs.aucStage1,
      cs.missedCaseRate,
      cs.clinicianReferral.sensitivity,
      cs.clinicianReferral.specificity,
      cs.clinicianReferral.ppv,
      cs.clinicianReferral.npv,
    ]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    // Specificity-first design: the clinician route should be highly specific.
    expect(cs.clinicianReferral.specificity).toBeGreaterThan(0.95);
    // Stage-1 should discriminate well in the clean baseline world.
    expect(cs.aucStage1).toBeGreaterThan(0.8);
  });

  it("calibration loop recovers the TRUE cognitive LR+ (not the engine's placeholder)", () => {
    const rep = runFullEval(PARAMS);
    const cog = rep.calibration.signals.find((s) => s.signal.startsWith("cognitive"));
    expect(cog).toBeTruthy();
    // Recovered LR+ should track the true generative LR+ within sampling tolerance,
    // and need NOT equal the engine's assumed placeholder — that's the whole point.
    const relErr = Math.abs(cog!.recoveredLrPos - cog!.trueLrPos) / cog!.trueLrPos;
    expect(relErr).toBeLessThan(0.2);
  });

  it("robustness: reference-standard label noise degrades discrimination", () => {
    const rep = runFullEval(PARAMS);
    const baseline = rep.robustness.find((s) => s.key === "baseline")!;
    const noisy = rep.robustness.find((s) => s.key === "label_noise")!;
    expect(noisy.aucStage1).toBeLessThan(baseline.aucStage1);
  });
});
