import { describe, expect, it } from "vitest";
import {
  NACC_UDS4_MAPPING,
  naccCaseStatus,
  naccRowToCalibrationSample,
  mapNaccRows,
  type NaccMappingConfig,
} from "../src/nacc-sample.js";

// A verified copy for the tests (the shipped config is verified:false on purpose — see the refusal test).
const VERIFIED: NaccMappingConfig = { ...NACC_UDS4_MAPPING, verified: true };

const normalRow = { NACCID: "N1", NACCVNUM: 1, NACCUDSD: 1, NACCMOCA: 29, UDSBENTC: 17, TRAILA: 30 };
const dementedRow = { NACCID: "D1", NACCVNUM: 1, NACCUDSD: 4, NACCMOCA: 18, UDSBENTC: 9, TRAILA: 120 };

describe("NACC UDS4 -> CalibrationSample mapping", () => {
  it("REFUSES to emit while the config is verified:false (unreconciled codes/cutoffs never feed the fitter)", () => {
    const { samples, warnings, skipped } = mapNaccRows([normalRow, dementedRow]); // shipped config = verified:false
    expect(samples).toHaveLength(0);
    expect(skipped).toBe(2);
    expect(warnings.join(" ")).toMatch(/verified:false/i);
  });

  it("labels normal as non-case and MCI/dementia as case; excludes impaired-not-MCI", () => {
    expect(naccCaseStatus(normalRow, VERIFIED)).toBe(false);
    expect(naccCaseStatus(dementedRow, VERIFIED)).toBe(true);
    expect(naccCaseStatus({ NACCUDSD: 3 }, VERIFIED)).toBe(true); // MCI = case
    expect(naccCaseStatus({ NACCUDSD: 2 }, VERIFIED)).toBeNull(); // impaired-not-MCI = exclude
    expect(naccCaseStatus({ NACCUDSD: -4 }, VERIFIED)).toBeNull(); // missing label = exclude
  });

  it("derives per-signal pos/neg at the cutoffs (MoCA<26, Benson<15, TMT-A>78)", () => {
    const nrm = naccRowToCalibrationSample(normalRow, VERIFIED);
    expect(nrm).toMatchObject({ caseStatus: false, source: "NACC", signals: { cognitive: "neg", clock: "neg", speed: "neg" } });

    const dem = naccRowToCalibrationSample(dementedRow, VERIFIED);
    expect(dem).toMatchObject({ caseStatus: true, signals: { cognitive: "pos", clock: "pos", speed: "pos" } });
  });

  it("decodes per-signal missing codes -> drops that signal, never models the sentinel", () => {
    // TMT-A 998 = 'not administered' sentinel -> speed omitted; cognitive still present.
    const s = naccRowToCalibrationSample({ ...dementedRow, TRAILA: 998 }, VERIFIED);
    expect(s!.signals.speed).toBeUndefined();
    expect(s!.signals.cognitive).toBe("pos");
    // A Trail time of 88s is a REAL value (not a missing code) -> speed still scored.
    const s2 = naccRowToCalibrationSample({ ...dementedRow, TRAILA: 88 }, VERIFIED);
    expect(s2!.signals.speed).toBe("pos");
  });

  it("falls back to MMSE when MoCA is absent", () => {
    const s = naccRowToCalibrationSample({ ...normalRow, NACCMOCA: 88, NACCMMSE: 20 }, VERIFIED); // MoCA missing-coded
    expect(s!.signals.cognitive).toBe("pos"); // MMSE 20 < 26
  });

  it("returns null when no usable signal is present (nothing to learn from)", () => {
    const s = naccRowToCalibrationSample({ NACCID: "X", NACCUDSD: 4, NACCMOCA: 88, UDSBENTC: 88, TRAILA: 998 }, VERIFIED);
    expect(s).toBeNull();
  });

  it("tags the autopsy subset as top-tier reference standard", () => {
    const s = naccRowToCalibrationSample({ ...dementedRow, NPFORMVER: 11 }, VERIFIED);
    expect(s!.referenceStandard).toBe("autopsy_neuropathology");
    expect(naccRowToCalibrationSample(dementedRow, VERIFIED)!.referenceStandard).toBe("clinical_consensus");
  });

  it("dedupes to ONE visit per subject (latest) so a longitudinal cohort doesn't pseudo-replicate", () => {
    const rows = [
      { NACCID: "P1", NACCVNUM: 1, NACCUDSD: 1, NACCMOCA: 29 }, // visit 1: normal
      { NACCID: "P1", NACCVNUM: 2, NACCUDSD: 4, NACCMOCA: 18 }, // visit 2 (latest): converted to dementia
      { NACCID: "P2", NACCVNUM: 1, NACCUDSD: 1, NACCMOCA: 28 },
    ];
    const { samples, subjects } = mapNaccRows(rows, VERIFIED);
    expect(subjects).toBe(2); // two people, not three rows
    expect(samples).toHaveLength(2);
    const p1 = samples.find((s) => s.signals.cognitive === "pos");
    expect(p1!.caseStatus).toBe(true); // took the latest (dementia) visit
  });

  it("warns that the cohort is enriched (use LRs, not the base rate)", () => {
    const { warnings } = mapNaccRows([normalRow, dementedRow], VERIFIED);
    expect(warnings.join(" ")).toMatch(/enriched/i);
  });
});
