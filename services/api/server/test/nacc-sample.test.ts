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
  it("REFUSES to emit while the config is verified:false (unverified cutoffs never feed the fitter)", () => {
    const { samples, warnings, skipped } = mapNaccRows([normalRow, dementedRow]); // shipped config = verified:false
    expect(samples).toHaveLength(0);
    expect(skipped).toBe(2);
    expect(warnings.join(" ")).toMatch(/verified:false/i);
  });

  it("labels normal as non-case and MCI/dementia as case; excludes impaired-not-MCI and behavioral-only", () => {
    expect(naccCaseStatus(normalRow, VERIFIED)).toBe(false);
    expect(naccCaseStatus(dementedRow, VERIFIED)).toBe(true);
    expect(naccCaseStatus({ NACCUDSD: 3 }, VERIFIED)).toBe(true); // MCI = case
    expect(naccCaseStatus({ NACCUDSD: 2 }, VERIFIED)).toBeNull(); // impaired-not-MCI = exclude
    expect(naccCaseStatus({ NACCUDSD: 8 }, VERIFIED)).toBeNull(); // behavioral-only impairment = exclude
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

  it("drops MoCA on its own RDD sentinels (88 not administered, 99 education-missing), never scoring them", () => {
    // 88 and 99 are MoCA's decoded missing codes -> cognitive drops to the MMSE fallback below.
    const s88 = naccRowToCalibrationSample({ ...normalRow, NACCMOCA: 88, NACCMMSE: 27 }, VERIFIED);
    expect(s88!.signals.cognitive).toBe("neg"); // MMSE 27 >= 24
    const s99 = naccRowToCalibrationSample({ ...normalRow, NACCMOCA: 99, NACCMMSE: 27 }, VERIFIED);
    expect(s99!.signals.cognitive).toBe("neg"); // 99 (education-missing) also drops MoCA -> MMSE used
  });

  it("falls back to MMSE at ITS OWN cutoff (<24), not MoCA's 26", () => {
    // MMSE and MoCA are different scales: the fallback must use MMSE's cutoff.
    const pos = naccRowToCalibrationSample({ ...normalRow, NACCMOCA: 88, NACCMMSE: 23 }, VERIFIED);
    expect(pos!.signals.cognitive).toBe("pos"); // 23 < 24
    const neg = naccRowToCalibrationSample({ ...normalRow, NACCMOCA: 88, NACCMMSE: 24 }, VERIFIED);
    expect(neg!.signals.cognitive).toBe("neg"); // 24 is NOT < 24 (would have been "pos" under MoCA's 26 — the bug this fixes)
  });

  it("returns null when no usable signal is present (nothing to learn from)", () => {
    // All three signals decoded to their RDD sentinels: MoCA 88, Benson 95 (physical problem), TMT-A 998.
    const s = naccRowToCalibrationSample({ NACCID: "X", NACCUDSD: 4, NACCMOCA: 88, UDSBENTC: 95, TRAILA: 998 }, VERIFIED);
    expect(s).toBeNull();
  });

  it("derives the compound memory_pattern only when recall is impaired (storage=pos, retrieval=neg)", () => {
    // recall impaired (CERADJ6REC 2 < 5) AND recognition failed (10+6=16 < 18) -> STORAGE (pos, AD-specific).
    const storage = naccRowToCalibrationSample({ ...dementedRow, CERADJ6REC: 2, CERADJ7YES: 10, CERADJ7NO: 6 }, VERIFIED);
    expect(storage!.signals.memory_pattern).toBe("pos");
    // recall impaired but recognition preserved (10+10=20 >= 18) -> RETRIEVAL (neg, points to non-AD).
    const retrieval = naccRowToCalibrationSample({ ...dementedRow, CERADJ6REC: 2, CERADJ7YES: 10, CERADJ7NO: 10 }, VERIFIED);
    expect(retrieval!.signals.memory_pattern).toBe("neg");
    // recall intact (8 >= 5) -> "intact" pattern, NO memory_pattern signal (engine parity), even with recognition present.
    const intact = naccRowToCalibrationSample({ ...normalRow, CERADJ6REC: 8, CERADJ7YES: 10, CERADJ7NO: 10 }, VERIFIED);
    expect(intact!.signals.memory_pattern).toBeUndefined();
    // recall present+impaired but recognition not administered (88) -> dropped, never imputed.
    const noRecog = naccRowToCalibrationSample({ ...dementedRow, CERADJ6REC: 2, CERADJ7YES: 88, CERADJ7NO: 88 }, VERIFIED);
    expect(noRecog!.signals.memory_pattern).toBeUndefined();
  });

  it("derives the added single-variable domain signals (fluency, executive, naming) at their cutoffs", () => {
    const impaired = naccRowToCalibrationSample(
      { ...dementedRow, ANIMALS: 8, TRAILB: 240, MINTTOTS: 18 }, VERIFIED,
    );
    expect(impaired!.signals).toMatchObject({ fluency: "pos", executive: "pos", naming: "pos" }); // 8<15, 240>180, 18<26
    const normal = naccRowToCalibrationSample(
      { ...normalRow, ANIMALS: 22, TRAILB: 90, MINTTOTS: 31 }, VERIFIED,
    );
    expect(normal!.signals).toMatchObject({ fluency: "neg", executive: "neg", naming: "neg" }); // 22>=15, 90<=180, 31>=26
    // RDD sentinels drop the signal, never scored: ANIMALS 95 (physical), TRAILB 998 (refusal), MINT 95.
    const missing = naccRowToCalibrationSample(
      { ...dementedRow, ANIMALS: 95, TRAILB: 998, MINTTOTS: 95 }, VERIFIED,
    );
    expect(missing!.signals.fluency).toBeUndefined();
    expect(missing!.signals.executive).toBeUndefined();
    expect(missing!.signals.naming).toBeUndefined();
  });

  it("tags the autopsy subset (NACCAUTP=1) as top-tier reference standard, not NPFORMVER", () => {
    const s = naccRowToCalibrationSample({ ...dementedRow, NACCAUTP: 1 }, VERIFIED);
    expect(s!.referenceStandard).toBe("autopsy_neuropathology");
    // NACCAUTP=8 (not deceased) and absent both fall back to clinical consensus.
    expect(naccRowToCalibrationSample({ ...dementedRow, NACCAUTP: 8 }, VERIFIED)!.referenceStandard).toBe("clinical_consensus");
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
