import { describe, expect, it } from "vitest";
import { scoreAD8, scoreFAQ, scoreGPCOG, scoreIQCODE, scorePHQ2, scorePHQ9 } from "../src/index.js";

/** Real, freely-usable instruments scored to published cutoffs; LRs literature-seeded (placeholders). */
describe("scoreAD8 — informant screen (8 yes/no, cutoff >= 2)", () => {
  it("is positive at/above the cutoff and carries LR+", () => {
    const r = scoreAD8([true, true, false, false, false, false, false, false]);
    expect(r.score).toBe(2);
    expect(r.positive).toBe(true);
    expect(r.lr).toBe(3.5);
  });
  it("is negative below the cutoff and carries LR-", () => {
    const r = scoreAD8([true, false, false, false, false, false, false, false]);
    expect(r.score).toBe(1);
    expect(r.positive).toBe(false);
    expect(r.lr).toBe(0.2);
  });
});

describe("scoreFAQ — functional scale (10 items 0-3, cutoff >= 9)", () => {
  it("sums items; positive at/above the cutoff", () => {
    const r = scoreFAQ([3, 3, 3, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.score).toBe(9);
    expect(r.positive).toBe(true);
    expect(r.lr).toBe(3.5);
  });
  it("is negative below the cutoff", () => {
    const r = scoreFAQ([1, 1, 1, 0, 0, 0, 0, 0, 0, 0]);
    expect(r.positive).toBe(false);
    expect(r.lr).toBe(0.3);
  });
});

describe("scoreIQCODE — informant change scale (16 items 1-5, mean cutoff >= 3.31)", () => {
  it("is positive when the mean change reaches the cutoff", () => {
    const r = scoreIQCODE(Array(16).fill(3.5));
    expect(r.score).toBeCloseTo(3.5, 5);
    expect(r.positive).toBe(true);
    expect(r.lr).toBe(3.0);
  });
  it("is negative for no perceived change (all 3 = 'no change')", () => {
    const r = scoreIQCODE(Array(16).fill(3));
    expect(r.positive).toBe(false);
    expect(r.lr).toBe(0.4);
  });
});

describe("scorePHQ2 / scorePHQ9 — mood (sum, real cutoffs)", () => {
  it("PHQ-2 positive at >= 3", () => {
    expect(scorePHQ2([2, 1]).positive).toBe(true);
    expect(scorePHQ2([1, 1]).positive).toBe(false);
  });
  it("PHQ-9 positive at >= 10 with a severity band", () => {
    const r = scorePHQ9([2, 2, 2, 2, 2, 0, 0, 0, 0]); // sum 10
    expect(r.score).toBe(10);
    expect(r.positive).toBe(true);
    expect(r.interpretation).toBe("moderate");
  });
  it("PHQ-9 flags the self-harm item (handled by the safety layer, not bot-asked)", () => {
    const r = scorePHQ9([0, 0, 0, 0, 0, 0, 0, 0, 2]); // item 9 (index 8) > 0
    expect(r.selfHarm).toBe(true);
  });
});

describe("scoreGPCOG — cognitive (points, LOWER is worse: positive below cutoff 5)", () => {
  it("a low total is a positive (impaired) screen", () => {
    const r = scoreGPCOG([2, 0, 1, 0, 0]); // total 3 of 9
    expect(r.score).toBe(3);
    expect(r.positive).toBe(true);
    expect(r.lr).toBe(5.0);
  });
  it("a high total is negative", () => {
    const r = scoreGPCOG([5, 1, 1, 1, 1]); // total 9
    expect(r.positive).toBe(false);
    expect(r.lr).toBe(0.2);
  });
});
