import { describe, expect, it } from "vitest";
import { fwtSpecForToken, scoreQuestionnaire, type QuestionnaireAnswers } from "../src/clinic-scoring.js";

// Rule-out decision-support signals (A–C). These are supplementary and never change the tier.
const TOKEN = "tok-scoring-test";
const WORDS = fwtSpecForToken(TOKEN).words.en;

// A worried-well profile: young-ish, no family history / functional issues, and a NEGATIVE cognitive
// test (recalls all five words) -> the engine rules out.
function worriedWell(over: Partial<QuestionnaireAnswers> = {}): QuestionnaireAnswers {
  return {
    sex: "F", educationYears: 16, familyHistory: "no", functionalDifficulty: "none", conditions: [], hearing: "ok",
    memoryConcern: "mild", phq2LittleInterest: 0, phq2Down: 0,
    immediateCued: WORDS, freeRecall: WORDS, delayedCued: ["", "", "", "", ""],
    fluencyAnimals: ["dog", "cat", "cow", "pig", "hen", "ox", "ewe", "ram", "sow", "fox", "owl", "bee", "ant", "eel"],
    lang: "en",
    ...over,
  };
}

describe("clinic rule-out signals — (A) mood-likely explanation", () => {
  it("flags mood as the likely explanation when the objective screen is normal + concern is high + mood positive", () => {
    const r = scoreQuestionnaire(worriedWell({ memoryConcern: "mild", phq2LittleInterest: 2, phq2Down: 2 }), "55-59", TOKEN);
    expect(r.testPositive).toBe(false);
    expect(r.zone).toBe("rule_out");
    expect(r.mood.positive).toBe(true);
    expect(r.moodLikelyExplanation).toBe(true);
  });

  it("does not flag mood when the mood screen is negative", () => {
    const r = scoreQuestionnaire(worriedWell({ memoryConcern: "mild", phq2LittleInterest: 0, phq2Down: 0 }), "55-59", TOKEN);
    expect(r.moodLikelyExplanation).toBe(false);
  });

  it("does not flag mood when there is no memory concern (nothing to explain)", () => {
    const r = scoreQuestionnaire(worriedWell({ memoryConcern: "none", phq2LittleInterest: 2, phq2Down: 2 }), "55-59", TOKEN);
    expect(r.moodLikelyExplanation).toBe(false);
  });
});

describe("Five-Word Test — tolerant (typo-forgiving) recall matching", () => {
  it("counts a recalled word with a one-letter typo", () => {
    const typo = WORDS.map((w, i) => (i === 0 ? `${w}x` : w)); // one extra letter in the first word
    const r = scoreQuestionnaire(worriedWell({ freeRecall: typo }), "55-59", TOKEN);
    expect(r.memory.freeRecall).toBe(5);
    expect(r.memory.totalRecall).toBe(5);
  });

  it("still does NOT count a completely different word", () => {
    const wrong = WORDS.map((w, i) => (i === 0 ? "xyzzyq" : w));
    const r = scoreQuestionnaire(worriedWell({ freeRecall: wrong }), "55-59", TOKEN);
    expect(r.memory.freeRecall).toBe(4);
  });

  it("does not let one typo be credited to two target words", () => {
    // Only the first word (typo'd) is provided; the rest blank -> exactly one match, not more.
    const one = [`${WORDS[0]}x`, "", "", "", ""];
    const r = scoreQuestionnaire(worriedWell({ freeRecall: one }), "55-59", TOKEN);
    expect(r.memory.freeRecall).toBe(1);
  });
});

describe("clinic rule-out signals — (B) worried-well discordance", () => {
  it("recognizes the worried-well pattern (high concern, normal objective) and recommends reassure+monitor", () => {
    const r = scoreQuestionnaire(worriedWell({ memoryConcern: "mild" }), "55-59", TOKEN);
    expect(r.zone).toBe("rule_out");
    expect(r.worriedWell.isPattern).toBe(true);
    expect(r.recommendation).toBe("reassure_monitor");
  });

  it("is not the worried-well pattern when there's no concern", () => {
    const r = scoreQuestionnaire(worriedWell({ memoryConcern: "none" }), "55-59", TOKEN);
    expect(r.worriedWell.isPattern).toBe(false);
  });

  it("routes a worried-well + positive-mood case to reassure_mood", () => {
    const r = scoreQuestionnaire(worriedWell({ memoryConcern: "mild", phq2LittleInterest: 2, phq2Down: 2 }), "55-59", TOKEN);
    expect(r.recommendation).toBe("reassure_mood");
  });
});

describe("clinic rule-out signals — (C) session validity + recommendation", () => {
  it("flags a low-quality session (poor encoding) and recommends re-test instead of referral", () => {
    const r = scoreQuestionnaire(
      worriedWell({ memoryConcern: "definite", immediateCued: ["x", "x", "x", "x", "x"], freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""] }),
      "75-79", TOKEN,
    );
    expect(r.testPositive).toBe(true);
    expect(r.validity.quality).toBe("low");
    expect(r.validity.flags).toContain("encoding_incomplete");
    expect(r.recommendation).toBe("retest");
  });

  it("notes an untreated-hearing confound but a negative screen still rules out", () => {
    const r = scoreQuestionnaire(worriedWell({ hearing: "untreated" }), "55-59", TOKEN);
    expect(r.validity.flags).toContain("untreated_hearing");
    expect(r.testPositive).toBe(false);
    expect(r.recommendation).toBe("reassure_monitor");
  });
});
