import { describe, expect, it } from "vitest";
import {
  associativeForm,
  isAssociativePositive,
  isNamingPositive,
  isRecallPositive,
  namingForm,
  recallForm,
  scoreAssociativeRecall,
  scoreNaming,
  scoreWordRecall,
} from "../src/index.js";

/**
 * Deterministic cognitive scoring — the ENGINE scores the task, not the LLM (constraint 4).
 * Encodes the v1-transcript flaw: a 1-of-3 recall must score as impaired, not be glossed over.
 */
describe("scoreWordRecall — exact recall, near-misses don't count", () => {
  const target = ["apple", "table", "penny"];

  it("scores a perfect recall 3/3 (order- and case-insensitive)", () => {
    expect(scoreWordRecall(target, ["Penny", "APPLE", "table"])).toEqual({ correct: 3, total: 3 });
  });

  it("the v1 transcript case: 'fruit table panty' scores 1/3 (semantic/phonetic near-misses are wrong)", () => {
    expect(scoreWordRecall(target, ["fruit", "table", "panty"])).toEqual({ correct: 1, total: 3 });
  });

  it("ignores punctuation and extra words", () => {
    expect(scoreWordRecall(target, ["apple,", "um", "table.", "i forget"])).toEqual({ correct: 2, total: 3 });
  });

  it("scores 0 when nothing matches", () => {
    expect(scoreWordRecall(target, ["car", "house", "dog"])).toEqual({ correct: 0, total: 3 });
  });
});

describe("isRecallPositive — sensitive cutoff (placeholder)", () => {
  it("flags impaired at or below the cutoff (0 or 1 of 3)", () => {
    expect(isRecallPositive(0)).toBe(true);
    expect(isRecallPositive(1)).toBe(true); // the v1 case -> positive (would escalate, not reassure)
  });
  it("does not flag 2 or 3 of 3", () => {
    expect(isRecallPositive(2)).toBe(false);
    expect(isRecallPositive(3)).toBe(false);
  });
});

describe("scoreAssociativeRecall — binding matters, not just item familiarity", () => {
  const pairs: [string, string][] = [["pink", "mushroom"], ["blue", "ladder"], ["heavy", "crown"]];

  it("scores 3/3 when every cued partner is recalled", () => {
    expect(scoreAssociativeRecall(pairs, ["mushroom", "ladder", "crown"])).toEqual({ correct: 3, total: 3 });
  });

  it("a SWAPPED answer fails (the items are familiar but the binding is wrong)", () => {
    // pink->"ladder" (blue's object) wrong; blue->"mushroom" (pink's) wrong; heavy->"crown" right.
    expect(scoreAssociativeRecall(pairs, ["ladder", "mushroom", "crown"])).toEqual({ correct: 1, total: 3 });
  });

  it("ignores case/punctuation and missing answers", () => {
    expect(scoreAssociativeRecall(pairs, ["Mushroom!", "", "crown"])).toEqual({ correct: 2, total: 3 });
  });

  it("isAssociativePositive flags impaired at/below the cutoff", () => {
    expect(isAssociativePositive(0)).toBe(true);
    expect(isAssociativePositive(1)).toBe(true);
    expect(isAssociativePositive(2)).toBe(false);
  });

  it("associativeForm returns attribute-object pairs and wraps by index", () => {
    const f0 = associativeForm(0);
    expect(f0[0]).toHaveLength(2);
    expect(associativeForm(0)).toEqual(associativeForm(0 + 4));
  });
});

describe("recallForm — rotating parallel forms", () => {
  it("returns a stable 3-word form by index and wraps around", () => {
    const f0 = recallForm(0);
    expect(f0).toHaveLength(3);
    expect(recallForm(0)).toEqual(f0);
    // wraps (index beyond the form count maps back round) — 6 Mini-Cog word lists
    expect(recallForm(0)).toEqual(recallForm(0 + 6));
  });
});

describe("scoreNaming — positional confrontation naming (scaffold; NOT fused into the tier)", () => {
  const target = ["apple", "chair", "elephant", "hammer"];

  it("scores each item positionally, exact-after-normalize (a near-miss is wrong)", () => {
    expect(scoreNaming(target, ["Apple", "chair", "elephant", "hammer"])).toEqual({ correct: 4, total: 4 });
    // "seat" for "chair" is a naming failure, not credit; a missing answer counts as wrong.
    expect(scoreNaming(target, ["apple", "seat", "elephant"])).toEqual({ correct: 2, total: 4 });
  });

  it("is positive (anomia) at or below the placeholder cutoff, and rotates forms", () => {
    expect(isNamingPositive(5)).toBe(true); // cutoff placeholder is 5-of-8
    expect(isNamingPositive(6)).toBe(false);
    expect(namingForm(0)).toEqual(namingForm(2)); // 2 forms -> wraps
    expect(namingForm(0)).not.toEqual(namingForm(1));
  });
});
