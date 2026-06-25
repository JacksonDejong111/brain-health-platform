import { describe, expect, it } from "vitest";
import {
  countReversals,
  demographicNormativeZ,
  estimateAbility,
  nextDifficulty,
  normativeZ,
  shouldStop,
  type TaskResponse,
} from "../src/index.js";
import { getAdaptationConfig } from "@dp/config";

const config = getAdaptationConfig();
const r = (difficulty: number, correct: boolean): TaskResponse => ({ difficulty, correct });

describe("adaptive staircase — difficulty scales to performance", () => {
  it("starts at the configured difficulty", () => {
    expect(nextDifficulty([])).toBe(config.start_difficulty);
  });

  it("goes harder after a correct response, easier after an error (clamped)", () => {
    expect(nextDifficulty([r(3, true)])).toBe(4);
    expect(nextDifficulty([r(3, false)])).toBe(2);
    expect(nextDifficulty([r(config.max_difficulty, true)])).toBe(config.max_difficulty); // ceiling clamp
    expect(nextDifficulty([r(config.min_difficulty, false)])).toBe(config.min_difficulty); // floor clamp
  });

  it("stops at the item cap or once the staircase is stable", () => {
    const cap = Array.from({ length: config.max_items }, () => r(4, true));
    expect(shouldStop(cap)).toBe(true);
    expect(shouldStop([r(4, true)])).toBe(false);
  });
});

describe("ability estimate (reversal threshold) + off-day guard", () => {
  it("estimates ability from reversals on a stable staircase", () => {
    // Alternating around difficulty ~4 produces many reversals.
    const hist = [r(3, true), r(4, false), r(3, true), r(4, false), r(3, true), r(4, false)];
    const est = estimateAbility(hist);
    expect(est.conclusive).toBe(true);
    expect(est.reason).toBe("stable");
    expect(est.nReversals).toBeGreaterThanOrEqual(config.min_reversals);
    // reversal difficulties [4,3,4,3,4] → mean 3.6
    expect(est.ability).toBeCloseTo(3.6, 5);
  });

  it("is INCONCLUSIVE for a short/unstable session (don't over-interpret a single off day)", () => {
    const est = estimateAbility([r(3, true), r(4, false)]);
    expect(est.conclusive).toBe(false);
    expect(est.reason).toBe("insufficient_evidence");
  });

  it("flags ceiling and floor as inconclusive", () => {
    expect(estimateAbility([r(7, true), r(7, true), r(7, true)]).reason).toBe("ceiling");
    expect(estimateAbility([r(1, false), r(1, false), r(1, false)]).reason).toBe("floor");
    expect(estimateAbility([]).reason).toBe("empty");
  });

  it("counts reversals as correctness flips", () => {
    expect(countReversals([r(3, true), r(4, false), r(3, true)])).toBe(2);
    expect(countReversals([r(3, true), r(4, true)])).toBe(0);
  });
});

describe("optional normative comparison (alongside within-person; never a standalone verdict)", () => {
  it("returns a z-score vs the age-band norm (negative = below norm)", () => {
    // 75-79 norm mean 4.3, sd 1.1; ability 3.2 -> z = (3.2-4.3)/1.1 ≈ -1.0
    expect(normativeZ(3.2, "75-79")).toBeCloseTo((3.2 - 4.3) / 1.1, 5);
    expect(normativeZ(5.5, "75-79")).toBeGreaterThan(0);
  });

  it("returns null when ability is undefined", () => {
    expect(normativeZ(null, "75-79")).toBeNull();
  });
});

describe("demographic normalization (age/sex/education as features) — reduces confound false positives", () => {
  it("adjusts the age-band norm for education (lower education shouldn't look like impairment)", () => {
    // education_per_year_adj 0.05, reference 12. Fewer years lowers the expected-norm mean,
    // so the same ability scores LESS negative than against the unadjusted age norm.
    const plain = normativeZ(4.0, "75-79")!;
    const lowEd = demographicNormativeZ(4.0, { ageBand: "75-79", educationYears: 6 })!;
    expect(lowEd).toBeGreaterThan(plain);
  });

  it("falls back to the age norm when no demographic detail is given", () => {
    expect(demographicNormativeZ(4.0, { ageBand: "75-79" })).toBeCloseTo(normativeZ(4.0, "75-79")!, 5);
  });

  it("returns null when ability is undefined", () => {
    expect(demographicNormativeZ(null, { ageBand: "75-79", sex: "F", educationYears: 16 })).toBeNull();
  });
});
