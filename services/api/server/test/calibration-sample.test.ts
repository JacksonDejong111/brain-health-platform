import { describe, expect, it } from "vitest";
import { workupToCalibrationSample } from "../src/calibration-sample.js";

/**
 * The workup outcome -> labeled calibration sample mapping. This is the semantic core of the
 * prospective calibration loop: it decides which clinician determinations become case/non-case labels
 * and which per-signal outcomes ride along. The case boundaries are PLACEHOLDERS pending clinical
 * sign-off (see calibration-sample.ts) — these tests pin the current mapping so a change is deliberate.
 */
const resultWith = (over: Record<string, unknown> = {}) => ({
  testPositive: true,
  domains: {
    visuospatial: { fusionOutcome: "neg" },
    processingSpeed: { fusionOutcome: "pos" },
  },
  ...over,
});

describe("workupToCalibrationSample — outcome label mapping", () => {
  it("labels mci and dementia as cases", () => {
    expect(workupToCalibrationSample(resultWith(), "mci")?.caseStatus).toBe(true);
    expect(workupToCalibrationSample(resultWith(), "dementia")?.caseStatus).toBe(true);
  });

  it("labels no_impairment and reversible as non-cases (reversible is real symptoms, not the degenerative target)", () => {
    expect(workupToCalibrationSample(resultWith(), "no_impairment")?.caseStatus).toBe(false);
    expect(workupToCalibrationSample(resultWith(), "reversible")?.caseStatus).toBe(false);
  });

  it("returns null for unlabeled outcomes (pending / empty / unknown) — never imputes a label", () => {
    expect(workupToCalibrationSample(resultWith(), "pending")).toBeNull();
    expect(workupToCalibrationSample(resultWith(), "")).toBeNull();
    expect(workupToCalibrationSample(resultWith(), "made_up")).toBeNull();
  });

  it("extracts the independent per-signal outcomes (cognitive + interpretable domains + informant AD8)", () => {
    const sample = workupToCalibrationSample(
      resultWith({ informant: { ad8: { positive: true } } }),
      "mci",
    );
    expect(sample?.signals).toEqual({ cognitive: "pos", clock: "neg", speed: "pos", ad8: "pos" });
    expect(sample?.source).toBe("prospective");
    expect(sample?.referenceStandard).toBe("clinician_workup");
  });

  it("omits uninterpretable/missing domains (null fusionOutcome) rather than imputing them", () => {
    const sample = workupToCalibrationSample(
      { testPositive: false, domains: { visuospatial: { fusionOutcome: null }, processingSpeed: null } },
      "no_impairment",
    );
    expect(sample?.signals).toEqual({ cognitive: "neg" });
  });

  it("carries no identifying fields — only case label, signals, provenance", () => {
    const sample = workupToCalibrationSample(
      resultWith({ patientId: "abc", mrn: "MRN-9", workup: { imaging: { note: "secret" } } }),
      "dementia",
    );
    expect(Object.keys(sample ?? {}).sort()).toEqual(["caseStatus", "referenceStandard", "signals", "source"]);
  });

  it("returns null when there is no usable signal at all", () => {
    expect(workupToCalibrationSample({ domains: {} }, "mci")).toBeNull();
    expect(workupToCalibrationSample(null, "mci")).toBeNull();
  });
});
