import { describe, expect, it } from "vitest";
import { computeCalibrationStatus } from "../src/calibration-status.js";

/**
 * The read-only calibration status (derive-on-read). Uses a fake outcome source so it can exercise the
 * "past the display floor" state without creating dozens of real screenings. Verifies the collecting
 * floor, the candidate-vs-current placeholder comparison, and that only aggregate/de-identified fields
 * leave the helper.
 */
const row = (isCase: boolean, over: Record<string, unknown> = {}) => ({
  result: {
    testPositive: isCase,
    domains: {
      visuospatial: { fusionOutcome: isCase ? "pos" : "neg" },
      processingSpeed: { fusionOutcome: isCase ? "pos" : "neg" },
    },
    informant: { ad8: { positive: isCase } },
    ...over,
  },
  outcome: isCase ? "dementia" : "no_impairment",
});
const fakeStore = (rows: Array<{ result: unknown; outcome: string }>) => ({
  listWorkupOutcomesForCalibration: async () => rows,
});

describe("computeCalibrationStatus (derive-on-read)", () => {
  it("stays in the collecting state below the display floor (count only, no candidate numbers)", async () => {
    const s = await computeCalibrationStatus(fakeStore([row(true), row(false), row(true)]));
    expect(s.n).toBe(3);
    expect(s.ready).toBe(false);
    expect(s.signals).toEqual([]);
    expect(s.minDisplayN).toBeGreaterThan(3);
  });

  it("shows candidate LRs against the current placeholders once past the floor", async () => {
    const rows = [
      ...Array.from({ length: 14 }, () => row(true)),
      ...Array.from({ length: 14 }, () => row(false)),
    ];
    const s = await computeCalibrationStatus(fakeStore(rows));
    expect(s.n).toBe(28);
    expect(s.ready).toBe(true);

    const cog = s.signals.find((x) => x.key === "cognitive");
    expect(cog?.fused).toBe(true);
    expect(cog?.current).not.toBeNull(); // compared against the live engine placeholder
    expect(typeof cog?.candidate.lrPos).toBe("number");
    expect(Number.isFinite(cog?.candidate.lrPos)).toBe(true);

    // AD8 is not fused (informant concern sits in the pre-test prior), so there's no current LR to
    // compare — the candidate still shows, flagged not-fused.
    const ad8 = s.signals.find((x) => x.key === "ad8");
    expect(ad8?.fused).toBe(false);
    expect(ad8?.current).toBeNull();
  });

  it("returns only aggregate / de-identified fields — never per-patient data", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => row(i % 2 === 0, { patientId: `p${i}`, mrn: `MRN-${i}` }));
    const s = await computeCalibrationStatus(fakeStore(rows));
    const json = JSON.stringify(s);
    expect(json).not.toContain("MRN");
    expect(json).not.toContain("patientId");
  });
});
