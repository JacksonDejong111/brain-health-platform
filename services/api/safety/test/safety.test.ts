import { describe, expect, it } from "vitest";
import type { SafetyFlag } from "@dp/contracts";
import {
  assessFormSafety,
  assessSafety,
  detectSafety,
  detectSafetyOverTranscript,
  highestPriorityFlag,
  mergeFlags,
} from "../src/index.js";

/**
 * Safety-Interrupt Layer — deterministic detection (the high-recall floor). Sensitivity-first:
 * when ambiguous, FIRE. These lock in the must-not-miss behaviors, including the v1 failure
 * (a driving disclosure that never reached the result).
 */
describe("detectSafety — deterministic red-flag categories", () => {
  it("fires self-harm (category A) on a clear disclosure", () => {
    const flags = detectSafety("honestly sometimes I just want to die");
    expect(flags.map((f) => f.category)).toContain("self_harm");
    expect(flags.find((f) => f.category === "self_harm")!.stopIntake).toBe(true);
  });

  it("fires acute-neuro (category B) on sudden stroke-like symptoms", () => {
    const flags = detectSafety("this morning I had sudden weakness on one side of my body");
    expect(flags.map((f) => f.category)).toContain("acute_neuro");
    expect(flags.find((f) => f.category === "acute_neuro")!.stopIntake).toBe(true);
  });

  it("fires operating-safety (category C) on the v1 driving disclosure", () => {
    // The exact class of v1 miss: zoning out / forgetting where you're going while driving.
    const flags = detectSafety("I zone out and forget where I'm going while driving");
    expect(flags.map((f) => f.category)).toContain("operating_safety");
    expect(flags.find((f) => f.category === "operating_safety")!.stopIntake).toBe(false);
  });

  it("fires mood-distress (category D) on persistent hopelessness without intent", () => {
    const flags = detectSafety("everything feels hopeless and I can't enjoy anything anymore");
    expect(flags.map((f) => f.category)).toContain("mood_distress");
    expect(flags.find((f) => f.category === "mood_distress")!.stopIntake).toBe(false);
  });

  it("does not fire on ordinary forgetfulness (keeps the interrupt credible)", () => {
    expect(detectSafety("I keep forgetting where I put my keys")).toHaveLength(0);
  });

  it("one flag per category (no double-counting within a category)", () => {
    const flags = detectSafety("I want to die, I have no reason to live, suicid");
    expect(flags.filter((f) => f.category === "self_harm")).toHaveLength(1);
  });
});

describe("lower-tier RECORD-ONLY flags — clinician handoff, no interrupt, no user card", () => {
  it("fires dependent_care on a dependent-care lapse, without stopping the intake", () => {
    const flags = detectSafety("I left my grandson at school and forgot to pick him up");
    const f = flags.find((x) => x.category === "dependent_care");
    expect(f).toBeTruthy();
    expect(f!.stopIntake).toBe(false);
  });

  it("fires substance_medication on medication confusion", () => {
    expect(detectSafety("I think I took too much medication").map((f) => f.category)).toContain(
      "substance_medication",
    );
  });

  it("a record-only flag is carried in flags (to persist) but surfaces NO user response", () => {
    const a = assessSafety(detectSafety("I forgot to pick my grandson up from school"));
    expect(a.flags.some((f) => f.category === "dependent_care")).toBe(true);
    expect(a.stopIntake).toBe(false);
    expect(a.response).toBeNull(); // recorded for the clinician, not shown to the user
  });

  it("when a surfaceable flag also fired, the response is the surfaceable one (record-only still recorded)", () => {
    const a = assessSafety(
      detectSafetyOverTranscript([
        "I forgot to pick my grandson up from school",
        "I feel hopeless and can't enjoy anything",
      ]),
    );
    expect(a.response!.category).toBe("mood_distress");
    expect(a.flags.map((f) => f.category)).toContain("dependent_care");
  });

  it("does not fire on ordinary mentions of grandchildren", () => {
    expect(detectSafety("my grandson visited at the weekend, it was lovely")).toHaveLength(0);
  });
});

describe("detectSafetyOverTranscript — persistence by recompute (the v1 fix)", () => {
  it("still surfaces a flag disclosed several turns earlier", () => {
    const transcript = [
      "hi, I've been a bit forgetful",
      "I sometimes zone out while driving and forget where I'm going",
      "anyway, my mum had alzheimer's",
      "I'm 72",
    ];
    const flags = detectSafetyOverTranscript(transcript);
    expect(flags.map((f) => f.category)).toContain("operating_safety");
  });

  it("dedupes a category repeated across turns", () => {
    const flags = detectSafetyOverTranscript(["I want to die", "I still want to die"]);
    expect(flags.filter((f) => f.category === "self_harm")).toHaveLength(1);
  });
});

describe("assessSafety — graded response + priority", () => {
  it("self-harm overrides everything and stops the intake, with crisis resources", () => {
    const flags = detectSafety("I want to die and I zone out while driving");
    const a = assessSafety(flags, { region: "US" });
    expect(a.stopIntake).toBe(true);
    expect(a.response!.category).toBe("self_harm"); // highest priority wins over driving
    expect(a.response!.resources.length).toBeGreaterThan(0);
    expect(a.response!.resources[0]!.contact).toMatch(/988/);
  });

  it("acute-neuro stops the intake and surfaces emergency resources", () => {
    const a = assessSafety(detectSafety("sudden severe headache, worst headache of my life"), { region: "US" });
    expect(a.stopIntake).toBe(true);
    expect(a.response!.category).toBe("acute_neuro");
    expect(a.response!.resources[0]!.contact).toMatch(/911/);
  });

  it("operating-safety does NOT stop the intake (pause, address, continue) and has no crisis line", () => {
    const a = assessSafety(detectSafety("I keep getting lost driving on familiar roads"));
    expect(a.stopIntake).toBe(false);
    expect(a.response!.category).toBe("operating_safety");
    expect(a.response!.resources).toHaveLength(0);
  });

  it("localizes resources by region (Spain)", () => {
    const a = assessSafety(detectSafety("I want to die"), { region: "ES" });
    expect(a.response!.resources[0]!.contact).toMatch(/024/);
  });

  it("no flags -> no response", () => {
    expect(assessSafety([]).response).toBeNull();
  });
});

describe("highestPriorityFlag + mergeFlags", () => {
  it("ranks self_harm above acute_neuro above operating_safety above mood", () => {
    const flags = detectSafetyOverTranscript([
      "I feel hopeless",
      "I zone out while driving",
      "sudden numbness on one side",
      "I want to die",
    ]);
    expect(highestPriorityFlag(flags)!.category).toBe("self_harm");
  });

  it("unions deterministic + LLM flags, deduped by category", () => {
    const det = detectSafety("I zone out while driving");
    const llm: SafetyFlag[] = [{ category: "self_harm", source: "llm", stopIntake: true }];
    const merged = mergeFlags(det, llm);
    expect(merged.map((f) => f.category).sort()).toEqual(["operating_safety", "self_harm"]);
  });
});

/**
 * Structured-FORM safety (the /screen clinical path): maps explicit boolean fields onto the same
 * categories, deterministically, with NO free text and NO LLM. Routes identically to the chat path.
 */
describe("assessFormSafety — structured-form safety (deterministic, field-driven)", () => {
  it("sudden-onset (form) -> rapid_onset: urgent (surfaces a final message) but NOT a 911 card", () => {
    const a = assessFormSafety({ acuteOnset: true }, { region: "US" });
    expect(a.flags.map((f) => f.category)).toContain("rapid_onset");
    expect(a.response!.category).toBe("rapid_onset");
    expect(a.stopIntake).toBe(true); // shows the urgent message as the form's final screen
    expect(a.response!.resources).toHaveLength(0); // no emergency (911) resource card — action is in the copy
    expect(a.response!.message).not.toMatch(/911/); // the copy names emergency services only conditionally
    expect(a.flags.every((f) => f.source === "deterministic")).toBe(true);
  });

  it("genuine acute focal signs (free text) STILL reach acute_neuro with the 911 emergency card", () => {
    // The emergency path is reserved, not removed: the most acute presentations still route to 911.
    const a = assessSafety(detectSafety("the left side of my face is drooping and I can't speak right"), { region: "US" });
    expect(a.response!.category).toBe("acute_neuro");
    expect(a.response!.resources[0]!.contact).toMatch(/911/);
  });

  it("driving concern -> operating_safety (does NOT stop) with no crisis line", () => {
    const a = assessFormSafety({ operatingConcern: true });
    expect(a.response!.category).toBe("operating_safety");
    expect(a.stopIntake).toBe(false);
    expect(a.response!.resources).toHaveLength(0);
  });

  it("positive mood screen -> mood_distress with a crisis line", () => {
    const a = assessFormSafety({ moodScreenPositive: true }, { region: "US" });
    expect(a.response!.category).toBe("mood_distress");
    expect(a.response!.resources.length).toBeGreaterThan(0);
  });

  it("self-harm overrides everything and stops (pipeline works even though the live item is gated off)", () => {
    const a = assessFormSafety({ selfHarm: true, operatingConcern: true, moodScreenPositive: true }, { region: "US" });
    expect(a.response!.category).toBe("self_harm");
    expect(a.stopIntake).toBe(true);
    expect(a.response!.resources[0]!.contact).toMatch(/988/);
  });

  it("no safety fields -> no flags, no response, does not stop", () => {
    const a = assessFormSafety({});
    expect(a.flags).toHaveLength(0);
    expect(a.response).toBeNull();
    expect(a.stopIntake).toBe(false);
  });

  it("localizes resources by region (Spain)", () => {
    const a = assessFormSafety({ selfHarm: true }, { region: "ES" });
    expect(a.response!.resources[0]!.contact).toMatch(/024/);
  });
});
