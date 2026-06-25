import { describe, expect, it } from "vitest";
import { fitCalibration } from "../src/index.js";
import type { CalibrationSample } from "@dp/contracts";

/** The calibration fitter turns labeled samples into empirical priors + LRs (shadow candidates). */
function samples(caseCount: number, controlCount: number, sig: (isCase: boolean, i: number) => "pos" | "neg"): CalibrationSample[] {
  const out: CalibrationSample[] = [];
  for (let i = 0; i < caseCount; i++) out.push({ caseStatus: true, referenceStandard: "clinical_consensus", signals: { cognitive: sig(true, i) } });
  for (let i = 0; i < controlCount; i++) out.push({ caseStatus: false, referenceStandard: "clinical_consensus", signals: { cognitive: sig(false, i) } });
  return out;
}

describe("fitCalibration", () => {
  it("returns a clear empty report with no data", () => {
    const r = fitCalibration([]);
    expect(r.n).toBe(0);
    expect(r.warnings[0]).toMatch(/no calibration samples/i);
  });

  it("a perfectly separating signal yields a high LR+ and low LR-", () => {
    // 40 cases all positive, 40 controls all negative.
    const r = fitCalibration(samples(40, 40, (isCase) => (isCase ? "pos" : "neg")));
    const c = r.perSignal.cognitive!;
    expect(c.counts).toEqual({ truePos: 40, falseNeg: 0, trueNeg: 40, falsePos: 0 });
    expect(c.lrPos).toBeGreaterThan(10);
    expect(c.lrNeg).toBeLessThan(0.1);
    expect(r.prevalence).toBe(0.5);
  });

  it("an uninformative signal yields LRs near 1", () => {
    // Same positive rate (~50%) in cases and controls.
    const r = fitCalibration(samples(50, 50, (_isCase, i) => (i % 2 === 0 ? "pos" : "neg")));
    expect(r.perSignal.cognitive!.lrPos).toBeGreaterThan(0.7);
    expect(r.perSignal.cognitive!.lrPos).toBeLessThan(1.4);
  });

  it("warns when the dataset is enriched (don't use its prevalence as the deployment prior)", () => {
    const r = fitCalibration(samples(60, 40, (isCase) => (isCase ? "pos" : "neg")));
    expect(r.warnings.some((w) => /enriched|base rate/i.test(w))).toBe(true);
  });

  it("warns when a 2x2 cell is too sparse to trust", () => {
    const r = fitCalibration(samples(3, 3, (isCase) => (isCase ? "pos" : "neg")), { minPerCell: 5 });
    expect(r.warnings.some((w) => /cell below 5/i.test(w))).toBe(true);
  });

  it("omits a missing signal rather than imputing it", () => {
    const data: CalibrationSample[] = [
      { caseStatus: true, referenceStandard: "biomarker", signals: { cognitive: "pos", speech: "pos" } },
      { caseStatus: false, referenceStandard: "biomarker", signals: { cognitive: "neg" } }, // no speech
    ];
    const r = fitCalibration(data);
    expect(r.perSignal.speech!.counts).toEqual({ truePos: 1, falseNeg: 0, trueNeg: 0, falsePos: 0 });
    expect(r.perSignal.cognitive!.counts.trueNeg).toBe(1);
  });
});
