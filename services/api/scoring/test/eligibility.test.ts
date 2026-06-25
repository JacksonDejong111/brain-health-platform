import { describe, expect, it } from "vitest";
import { checkEligibility, scoreIntake } from "../src/index.js";
import { baseIntake } from "./fixtures.js";

/** Hard eligibility gates (scoring spec §3), evaluated before any scoring. */
describe("eligibility gates §3", () => {
  it("acute onset diverts to urgent care — wins over everything else", () => {
    const gate = checkEligibility(baseIntake({ acuteOnset: true, ageBand: null }));
    expect(gate.status).toBe("DIVERT");
    expect(gate.reason).toBe("acute_onset");
  });

  it("low language fluency blocks (test would be invalid)", () => {
    const gate = checkEligibility(baseIntake({ lowLanguageFluency: true }));
    expect(gate.status).toBe("BLOCK");
    expect(gate.reason).toBe("low_language_fluency");
  });

  it("sensory block blocks (score would reflect impairment, not cognition)", () => {
    const gate = checkEligibility(baseIntake({ sensoryBlock: true }));
    expect(gate.status).toBe("BLOCK");
    expect(gate.reason).toBe("sensory_block");
  });

  it("below the age floor with no informant concern and no functional change blocks", () => {
    const gate = checkEligibility(
      baseIntake({ ageBand: null, informant: "inf_none", functional: "func_none" }),
    );
    expect(gate.status).toBe("BLOCK");
    expect(gate.reason).toBe("age_below_floor");
  });

  it("§3 exception: a younger user with informant concern AND functional decline proceeds", () => {
    const intake = baseIntake({
      ageBand: null,
      informant: "inf_concern",
      functional: "func_multi",
    });
    expect(checkEligibility(intake).status).toBe("PASS");

    // ...and scoring runs, anchored at the conservative 55-59 floor.
    const result = scoreIntake(intake, { testPositive: null });
    expect(result.stage).toBe("pre_test");
  });

  it("a positive mood screen does NOT block — it flags and routes to care regardless", () => {
    const intake = baseIntake({ moodScreenPositive: true });
    expect(checkEligibility(intake).status).toBe("PASS");

    const result = scoreIntake(intake, { testPositive: true });
    expect(result.stage).toBe("post_test");
    if (result.stage === "post_test") expect(result.moodFlag).toBe(true);
  });
});

/** scoreIntake orchestration (spec §9 reference implementation). */
describe("scoreIntake orchestration", () => {
  it("returns the gate result and never scores when a gate fails", () => {
    const result = scoreIntake(baseIntake({ acuteOnset: true }), { testPositive: true });
    expect(result.stage).toBeUndefined();
    expect("status" in result && result.status).toBe("DIVERT");
  });

  it("returns the pre-test stage when the test has not run", () => {
    const result = scoreIntake(baseIntake(), { testPositive: null });
    expect(result.stage).toBe("pre_test");
  });

  it("flags reduced confidence when no informant is available (inf_none)", () => {
    const result = scoreIntake(baseIntake({ informant: "inf_none" }), { testPositive: false });
    if (result.stage === "post_test") expect(result.lowConfidence).toBe(true);
  });
});
