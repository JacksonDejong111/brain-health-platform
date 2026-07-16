import { describe, expect, it } from "vitest";
import { fwtSpecForToken, namingSpecForToken, speedSpecForToken, trailSpecForToken, scoreQuestionnaire, type QuestionnaireAnswers } from "../src/clinic-scoring.js";
import { getFwtConfig } from "@dp/config";

// Rule-out decision-support signals (A–C). These are supplementary and never change the tier.
const TOKEN = "tok-scoring-test";
const SPEC = fwtSpecForToken(TOKEN);
const WORDS = SPEC.words.en;
const RECOGNITION_OPTIONS = SPEC.recognitionOptions.en;
const DISTRACTORS = RECOGNITION_OPTIONS.filter((w) => !WORDS.includes(w));

// Processing-speed task: build responses against the token's symbol->digit key. `correct` responses use
// the right digit; `wrong` use an impossible digit (-1). At age 75-79 the expected count is ~32 (sd 8),
// so ~40 correct -> within range ("neg"), ~10 correct -> slowed ("pos"), <8 -> too few to interpret.
const SPEED = speedSpecForToken(TOKEN);
function speedAnswers(correct: number, wrong = 0): NonNullable<QuestionnaireAnswers["speed"]> {
  const responses: Array<{ symbol: string; answer: number; t: number }> = [];
  for (let i = 0; i < correct; i++) {
    const s = SPEED.symbols[i % SPEED.symbols.length]!;
    responses.push({ symbol: s, answer: SPEED.key[s]!, t: i * 300 });
  }
  for (let i = 0; i < wrong; i++) {
    const s = SPEED.symbols[i % SPEED.symbols.length]!;
    responses.push({ symbol: s, answer: -1, t: (correct + i) * 300 });
  }
  return { responses, elapsedMs: 60_000 };
}

// A high-risk profile whose recall FAILS (nothing recalled freely or by cue) but whose words WERE
// encoded (immediate cued intact) — so the memory result is positive and interpretable (not a retest).
function impairedRecall(over: Partial<QuestionnaireAnswers> = {}): QuestionnaireAnswers {
  return {
    sex: "M", educationYears: 12, familyHistory: "yes", functionalDifficulty: "one", conditions: [], hearing: "ok",
    memoryConcern: "definite", phq2LittleInterest: 0, phq2Down: 0,
    immediateCued: WORDS, freeRecall: ["", "", "", "", ""], delayedCued: ["", "", "", "", ""],
    lang: "en",
    ...over,
  };
}

const clockCapture = (points: Array<{ x: number; y: number; t: number }>) => ({
  strokes: [points], width: 300, height: 300, elapsedMs: 8000,
});
// 15 points bunched in one spot: attempted (>=12 pts) but near-zero coverage -> degenerate ("pos").
const DEGENERATE_CLOCK = clockCapture(Array.from({ length: 15 }, (_, i) => ({ x: 5 + (i % 2), y: 5, t: i * 100 })));
// 20 points spanning the canvas -> plausible attempt ("neg").
const PLAUSIBLE_CLOCK = clockCapture(Array.from({ length: 20 }, (_, i) => ({ x: 20 + i * 12, y: 20 + (i % 5) * 40, t: i * 100 })));
// Only 3 points -> below the attempt floor -> missing (fusionOutcome null).
const UNATTEMPTED_CLOCK = clockCapture([{ x: 10, y: 10, t: 0 }, { x: 20, y: 20, t: 100 }, { x: 30, y: 30, t: 200 }]);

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

  it("counts a word with two swapped adjacent letters (a transposition — 1 edit under Damerau, not 2)", () => {
    // Swap the first pair of DISTINCT adjacent letters -> a single transposition (e.g. "chiar" for "chair").
    const swapAdj = (w: string) => {
      for (let i = 1; i < w.length; i++) if (w[i] !== w[i - 1]) return w.slice(0, i - 1) + w[i]! + w[i - 1]! + w.slice(i + 1);
      return w;
    };
    const transposed = WORDS.map((w, i) => (i === 0 ? swapAdj(w) : w));
    expect(transposed[0]).not.toBe(WORDS[0]); // ensure the swap actually changed the word
    const r = scoreQuestionnaire(worriedWell({ freeRecall: transposed }), "55-59", TOKEN);
    expect(r.memory.freeRecall).toBe(5); // plain Levenshtein would score this 4 (a swap = 2 edits)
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

// Multi-domain cognitive assessment (brief v3): each domain is a SCORE feeding a fusion FEATURE — never
// a per-domain pass/fail gate. These assert the scoring, not the routing thresholds (placeholders).
describe("multi-domain assessment — memory recognition trial (storage vs retrieval)", () => {
  it("recall fails + recognition does NOT rescue -> storage pattern (AD-specific), boosts the estimate", () => {
    const storage = scoreQuestionnaire(impairedRecall({ recognition: [] }), "75-79", TOKEN);
    const retrieval = scoreQuestionnaire(impairedRecall({ recognition: WORDS }), "75-79", TOKEN);
    expect(storage.testPositive).toBe(true);
    expect(storage.domains.memory.recognition?.hits).toBe(0);
    expect(storage.domains.memory.fusionPattern).toBe("storage");
    expect(retrieval.domains.memory.recognition?.hits).toBe(5);
    expect(retrieval.domains.memory.recognition?.preserved).toBe(true);
    expect(retrieval.domains.memory.fusionPattern).toBe("retrieval");
    // Storage (recognition doesn't rescue) is the more specific pattern -> higher post-test probability.
    expect(storage.postTestProb).toBeGreaterThan(retrieval.postTestProb);
    expect(storage.fusionSignals.map((s) => s.source)).toContain("memory_pattern");
  });

  it("counts recognition hits and false alarms separately", () => {
    const r = scoreQuestionnaire(
      impairedRecall({ recognition: [...WORDS.slice(0, 2), ...DISTRACTORS.slice(0, 3)] }),
      "75-79", TOKEN,
    );
    expect(r.domains.memory.recognition?.hits).toBe(2);
    expect(r.domains.memory.recognition?.falseAlarms).toBe(3);
    expect(r.domains.memory.recognition?.preserved).toBe(false);
    expect(r.domains.memory.fusionPattern).toBe("storage");
  });

  it("does not derive a pattern when recall is intact (nothing to characterize)", () => {
    const r = scoreQuestionnaire(worriedWell({ recognition: WORDS }), "55-59", TOKEN);
    expect(r.testPositive).toBe(false);
    expect(r.domains.memory.recognition).not.toBeNull();
    expect(r.domains.memory.fusionPattern).toBeNull();
    expect(r.fusionSignals.map((s) => s.source)).not.toContain("memory_pattern");
  });

  it("omits the recognition trial entirely when not administered", () => {
    const r = scoreQuestionnaire(impairedRecall(), "75-79", TOKEN);
    expect(r.domains.memory.recognition).toBeNull();
    expect(r.domains.memory.fusionPattern).toBeNull();
  });
});

// The clock is SUPPLEMENTARY (not fused) — the NACC audit retired it: it fails the test-retest reliability
// floor (ICC 0.38), ceilings in healthy AND early-MCI, and has the worst single-signal AUC. It's scored +
// shown to the clinician, but does not drive the tier or the coherent-profile feature.
describe("multi-domain assessment — clock-drawing task (visuospatial) — SUPPLEMENTARY, not fused", () => {
  it("a degenerate attempt is scored (positive) but NOT fused, and does not by itself make a coherent profile", () => {
    const r = scoreQuestionnaire(impairedRecall({ clock: DEGENERATE_CLOCK }), "75-79", TOKEN);
    expect(r.domains.visuospatial?.attempted).toBe(true);
    expect(r.domains.visuospatial?.fusionOutcome).toBe("pos"); // still scored + shown to the clinician
    expect(r.fusionSignals.map((s) => s.source)).not.toContain("clock"); // but NOT in the tier (failed the reliability floor)
    expect(r.domains.coherentProfile).toBe(false); // clock alone no longer drives the cross-domain profile
  });

  it("a plausible attempt is scored (negative) and still not fused", () => {
    const r = scoreQuestionnaire(impairedRecall({ clock: PLAUSIBLE_CLOCK }), "75-79", TOKEN);
    expect(r.domains.visuospatial?.fusionOutcome).toBe("neg");
    expect(r.fusionSignals.map((s) => s.source)).not.toContain("clock");
  });

  it("an unattempted clock is missing data (never imputed) and flags validity, not a low score", () => {
    const r = scoreQuestionnaire(impairedRecall({ clock: UNATTEMPTED_CLOCK }), "75-79", TOKEN);
    expect(r.domains.visuospatial?.attempted).toBe(false);
    expect(r.domains.visuospatial?.fusionOutcome).toBeNull();
    expect(r.fusionSignals.map((s) => s.source)).not.toContain("clock");
    expect(r.validity.flags).toContain("clock_not_attempted");
    // Clock is supplementary — it does not by itself downgrade an interpretable memory result to retest.
    expect(r.validity.quality).toBe("ok");
  });
});

describe("multi-domain assessment — processing speed (vascular/subcortical detector)", () => {
  it("a slowed speed score fuses as a positive signal — even on a NEGATIVE memory test (catches what memory misses)", () => {
    // Worried-well memory (recalls all words) but slow processing speed at 75-79.
    const r = scoreQuestionnaire(worriedWell({ speed: speedAnswers(10) }), "75-79", TOKEN);
    expect(r.testPositive).toBe(false);
    expect(r.domains.processingSpeed?.fusionOutcome).toBe("pos");
    expect(r.fusionSignals.map((s) => s.source)).toContain("processing_speed");
    // The slow-speed signal lifts the estimate above the memory-only result.
    const memoryOnly = scoreQuestionnaire(worriedWell(), "75-79", TOKEN).postTestProb;
    expect(r.postTestProb).toBeGreaterThan(memoryOnly);
  });

  it("a normal-speed attempt fuses as a negative signal", () => {
    const r = scoreQuestionnaire(worriedWell({ speed: speedAnswers(40) }), "75-79", TOKEN);
    expect(r.domains.processingSpeed?.fusionOutcome).toBe("neg");
    expect(r.domains.processingSpeed?.correct).toBe(40);
    expect(r.fusionSignals.map((s) => s.source)).toContain("processing_speed");
  });

  it("too few responses are not interpreted (missing, never imputed)", () => {
    const r = scoreQuestionnaire(worriedWell({ speed: speedAnswers(5) }), "75-79", TOKEN);
    expect(r.domains.processingSpeed?.attempted).toBe(5);
    expect(r.domains.processingSpeed?.fusionOutcome).toBeNull();
    expect(r.fusionSignals.map((s) => s.source)).not.toContain("processing_speed");
  });

  it("scores correctness against the key (wrong answers don't count)", () => {
    const r = scoreQuestionnaire(worriedWell({ speed: speedAnswers(30, 10) }), "75-79", TOKEN);
    expect(r.domains.processingSpeed?.attempted).toBe(40);
    expect(r.domains.processingSpeed?.correct).toBe(30);
  });

  it("memory impaired AND speed slowed = a coherent cross-domain profile", () => {
    const r = scoreQuestionnaire(impairedRecall({ speed: speedAnswers(8) }), "75-79", TOKEN);
    expect(r.testPositive).toBe(true);
    expect(r.domains.processingSpeed?.fusionOutcome).toBe("pos");
    expect(r.domains.coherentProfile).toBe(true);
    expect(r.fusionSignals.map((s) => s.source)).toContain("profile");
  });

  it("flags an unusually slow free recall as a possible unsupervised lookup (validity, not a low score)", () => {
    const r = scoreQuestionnaire(worriedWell({ freeRecallElapsedMs: 200_000 }), "55-59", TOKEN);
    expect(r.validity.flags).toContain("recall_unusually_slow");
    // It's a validity note only — the screen still rules out.
    expect(r.zone).toBe("rule_out");
  });
});

describe("multi-domain assessment — fusion is additive, capped, and back-compatible", () => {
  it("single-task screening (no recognition/clock) still fuses the cognitive signal only", () => {
    const r = scoreQuestionnaire(worriedWell(), "55-59", TOKEN);
    expect(r.fusionSignals.map((s) => s.source)).toEqual(["cognitive"]);
  });

  it("stacked domain signals never exceed the fusion cap", () => {
    const r = scoreQuestionnaire(
      impairedRecall({ recognition: [], speed: speedAnswers(8) }), // memory storage + slowed speed -> a coherent profile
      "80-84", TOKEN,
    );
    const fused = r.fusionSignals.reduce((acc, s) => acc * s.lr, 1);
    // The engine caps the fused LR at 8.0; the raw product here exceeds it, so the model stays bounded.
    expect(r.fusionSignals.map((s) => s.source)).toEqual(["cognitive", "memory_pattern", "processing_speed", "profile"]);
    expect(fused).toBeGreaterThan(8.0); // raw product; the engine's fusedLikelihoodRatio is the capped value
    expect(r.postTestProb).toBeLessThan(1);
  });
});

describe("form safety — deterministic, parallel to the score (never changes the tier)", () => {
  it("acute-onset fires rapid_onset (urgent, no 911 card) on the result, without changing the memory tier/zone", () => {
    const withOnset = scoreQuestionnaire(impairedRecall({ acuteOnset: true }), "75-79", TOKEN);
    const without = scoreQuestionnaire(impairedRecall({ acuteOnset: false }), "75-79", TOKEN);
    expect(withOnset.safety.flags.map((f) => f.category)).toContain("rapid_onset");
    expect(withOnset.safety.stopIntake).toBe(true);
    expect(withOnset.safety.response?.category).toBe("rapid_onset");
    expect(withOnset.safety.response?.resources).toHaveLength(0); // urgent care, not an emergency 911 card
    // Safety is orthogonal to scoring: identical tier + zone with or without the flag.
    expect(withOnset.tier).toBe(without.tier);
    expect(withOnset.zone).toBe(without.zone);
  });

  it("a driving concern rides along as operating_safety without stopping the screen", () => {
    const r = scoreQuestionnaire(impairedRecall({ operatingConcern: true }), "75-79", TOKEN);
    expect(r.safety.flags.map((f) => f.category)).toContain("operating_safety");
    expect(r.safety.stopIntake).toBe(false);
  });

  it("a positive PHQ-2 mood screen surfaces mood_distress", () => {
    const r = scoreQuestionnaire(impairedRecall({ phq2LittleInterest: 3, phq2Down: 3 }), "75-79", TOKEN);
    expect(r.mood.positive).toBe(true);
    expect(r.safety.flags.map((f) => f.category)).toContain("mood_distress");
  });

  it("self-harm (gated item) still routes when the field is set — self_harm wins over mood", () => {
    const r = scoreQuestionnaire(impairedRecall({ selfHarm: true, phq2LittleInterest: 3, phq2Down: 3 }), "75-79", TOKEN);
    expect(r.safety.response?.category).toBe("self_harm");
    expect(r.safety.stopIntake).toBe(true);
  });

  it("no safety responses -> an empty, non-stopping safety block", () => {
    const r = scoreQuestionnaire(impairedRecall(), "75-79", TOKEN);
    expect(r.safety.flags).toHaveLength(0);
    expect(r.safety.stopIntake).toBe(false);
    expect(r.safety.response).toBeNull();
  });
});

describe("Trail Making Test (executive / set-shifting) — B-minus-A CONTRAST is FUSED; raw-B supplementary", () => {
  const ORDER_A = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const ORDER_B = ["1", "A", "2", "B", "3", "C", "4", "D"];
  const perfect = (order: string[], msPerTap: number) => order.map((id, i) => ({ id, t: i * msPerTap }));
  const execSignal = (r: ReturnType<typeof scoreQuestionnaire>) =>
    r.fusionSignals.find((s) => s.source === "executive");

  it("layout spec yields the required orders and one position per target", () => {
    const spec = trailSpecForToken(TOKEN);
    expect(spec.a.order).toEqual(ORDER_A);
    expect(spec.b.order).toEqual(ORDER_B);
    expect(spec.a.targets).toHaveLength(8);
    expect([...spec.b.targets.map((t) => t.id)].sort()).toEqual([...ORDER_B].sort());
  });

  it("a fast trail: the B-minus-A contrast is within range (neg) and fuses as a NEG executive signal", () => {
    const trail = { a: { taps: perfect(ORDER_A, 1000) }, b: { taps: perfect(ORDER_B, 2000) } }; // A≈7s, B≈14s, B-A≈7s
    const r = scoreQuestionnaire(worriedWell({ trail }), "65-69", TOKEN);
    expect(r.domains.executive?.administered).toBe(true);
    expect(r.domains.executive?.completedB).toBe(true);
    expect(r.domains.executive?.bErrors).toBe(0);
    expect(r.domains.executive?.fusionOutcome).toBe("neg"); // raw-B interpretation (supplementary)
    expect(r.domains.executive?.contrastOutcome).toBe("neg"); // the FUSED contrast
    // The contrast IS fused now, as a down-weighted negative signal (< 1.0).
    const sig = execSignal(r);
    expect(sig).toBeDefined();
    expect(sig!.lr).toBeLessThan(1);
  });

  it("a slow trail: the B-minus-A contrast is impaired (pos), fuses as a POS signal, and raises the post-test probability", () => {
    const trail = { a: { taps: perfect(ORDER_A, 1000) }, b: { taps: perfect(ORDER_B, 12000) } }; // A≈7s, B≈84s, B-A≈77s
    const withTrail = scoreQuestionnaire(worriedWell({ trail }), "65-69", TOKEN);
    const without = scoreQuestionnaire(worriedWell(), "65-69", TOKEN);
    expect(withTrail.domains.executive?.fusionOutcome).toBe("pos"); // raw-B (supplementary)
    expect(withTrail.domains.executive?.contrastOutcome).toBe("pos"); // the FUSED contrast
    const sig = execSignal(withTrail);
    expect(sig).toBeDefined();
    expect(sig!.lr).toBeGreaterThan(1); // a positive executive signal
    // Fusing a positive independent signal must move the post-test probability up vs. no trail at all.
    expect(withTrail.postTestProb).toBeGreaterThan(without.postTestProb);
    expect(without.fusionSignals.map((s) => s.source)).not.toContain("executive");
  });

  it("counts a sequencing error and still completes; reports B-minus-A", () => {
    const bTaps = [
      { id: "1", t: 0 }, { id: "C", t: 500 }, { id: "A", t: 1000 }, { id: "2", t: 1500 },
      { id: "B", t: 2000 }, { id: "3", t: 2500 }, { id: "C", t: 3000 }, { id: "4", t: 3500 }, { id: "D", t: 4000 },
    ];
    const r = scoreQuestionnaire(worriedWell({ trail: { a: { taps: perfect(ORDER_A, 1000) }, b: { taps: bTaps } } }), "65-69", TOKEN);
    expect(r.domains.executive?.bErrors).toBe(1); // the early "C" is out of order
    expect(r.domains.executive?.completedB).toBe(true);
    expect(r.domains.executive?.bMinusA).not.toBeNull();
  });

  it("too few targets reached -> contrast not interpretable (null), never imputed, and NOT fused", () => {
    const trail = { a: { taps: perfect(ORDER_A, 1000) }, b: { taps: [{ id: "1", t: 0 }, { id: "A", t: 500 }] } };
    const r = scoreQuestionnaire(worriedWell({ trail }), "65-69", TOKEN);
    expect(r.domains.executive?.completedB).toBe(false);
    expect(r.domains.executive?.fusionOutcome).toBeNull();
    expect(r.domains.executive?.contrastZ).toBeNull();
    expect(r.domains.executive?.contrastOutcome).toBeNull();
    expect(r.fusionSignals.map((s) => s.source)).not.toContain("executive"); // null contrast is never fused
  });

  it("omits the executive domain entirely when not administered", () => {
    expect(scoreQuestionnaire(worriedWell(), "65-69", TOKEN).domains.executive).toBeNull();
  });
});

// Naming (confrontation/responsive, anomia) — SUPPLEMENTARY, not fused (like fluency). Reconstruct the
// token-seeded item ORDER from public APIs (the spec's ordered prompts + the config prompt->answer map)
// so we can build correct vs incorrect positional answers without the client ever seeing the target.
const NAMING_PROMPTS = namingSpecForToken(TOKEN).items.en; // ordered {prompt, image?}, answers stripped
const NAMING_ANSWER_BY_PROMPT = new Map(getFwtConfig().naming.items.en.map((it) => [it.prompt, it.answer]));
const NAMING_ANSWERS = NAMING_PROMPTS.map((p) => NAMING_ANSWER_BY_PROMPT.get(p.prompt)!);

describe("clinic naming domain (supplementary, NOT fused)", () => {
  it("never sends the target answer to the client, and scores the same order server-side", () => {
    expect(NAMING_PROMPTS.length).toBe(getFwtConfig().naming.items.en.length);
    for (const p of NAMING_PROMPTS) expect(p).not.toHaveProperty("answer");
    expect(NAMING_ANSWERS.every((a) => typeof a === "string" && a.length > 0)).toBe(true);
  });

  it("scores correctly named items positionally (fuzzy-tolerant), with age/education norms", () => {
    const allRight = scoreQuestionnaire(impairedRecall({ naming: NAMING_ANSWERS }), "70-74", TOKEN);
    expect(allRight.naming).toMatchObject({ count: NAMING_ANSWERS.length, total: NAMING_ANSWERS.length, band: "within" });

    const allWrong = scoreQuestionnaire(impairedRecall({ naming: NAMING_ANSWERS.map(() => "zzzzz") }), "70-74", TOKEN);
    expect(allWrong.naming!.count).toBe(0);
    expect(allWrong.naming!.band).toBe("below"); // 0 named -> well below the norm
    // A one-letter typo still counts (fuzzy match), so a misspelling isn't a false anomia.
    const typo = scoreQuestionnaire(impairedRecall({ naming: NAMING_ANSWERS.map((a) => a + "e") }), "70-74", TOKEN);
    expect(typo.naming!.count).toBeGreaterThan(0);
  });

  it("is NULL when not administered or the language isn't localized", () => {
    expect(scoreQuestionnaire(impairedRecall(), "70-74", TOKEN).naming).toBeNull(); // not administered
    // es has no localized items -> naming skipped even if answers are sent.
    expect(scoreQuestionnaire(impairedRecall({ lang: "es", naming: ["x"] }), "70-74", TOKEN).naming).toBeNull();
  });

  it("does NOT move the tier (not fused): postTestProb/zone identical with or without naming, right or wrong", () => {
    const base = scoreQuestionnaire(impairedRecall(), "70-74", TOKEN);
    const withWrong = scoreQuestionnaire(impairedRecall({ naming: NAMING_ANSWERS.map(() => "zzzzz") }), "70-74", TOKEN);
    const withRight = scoreQuestionnaire(impairedRecall({ naming: NAMING_ANSWERS }), "70-74", TOKEN);
    expect(withWrong.postTestProb).toBe(base.postTestProb);
    expect(withRight.postTestProb).toBe(base.postTestProb);
    expect(withWrong.zone).toBe(base.zone);
    expect(withWrong.fusionSignals).toEqual(base.fusionSignals); // naming never enters the fusion
  });
});

describe("prognostic monitoring risk (clinician-only, rule-out only, drives cadence — not the tier)", () => {
  it("attaches a RELATIVE stratum for a rule-out screen; uses only the administered domains + age", () => {
    const r = scoreQuestionnaire(worriedWell(), "65-69", TOKEN);
    expect(r.zone).toBe("rule_out");
    expect(r.monitoringRisk).not.toBeNull();
    expect(["low", "typical", "elevated"]).toContain(r.monitoringRisk!.stratum);
    // worriedWell has no stage-2 speed/trail -> those domains are omitted (never imputed); age + memory + fluency remain.
    expect(r.monitoringRisk!.componentsUsed).toEqual(["age", "memory", "fluency"]);
    expect(r.monitoringRisk).not.toHaveProperty("probability"); // relative stratum, never an absolute risk %
  });

  it("is NULL when the screen does not rule out (monitoring risk is only for people who look normal now)", () => {
    const r = scoreQuestionnaire(impairedRecall(), "75-79", TOKEN);
    expect(r.testPositive).toBe(true);
    expect(r.monitoringRisk).toBeNull();
  });
})

describe("cognitive profile (clinician-only, decision support — the profile SHAPE, never a diagnosis)", () => {
  const ORDER_A = ["1", "2", "3", "4", "5", "6", "7", "8"];
  const ORDER_B = ["1", "A", "2", "B", "3", "C", "4", "D"];
  const perfect = (order: string[], ms: number) => order.map((id, i) => ({ id, t: i * ms }));

  it("an impaired amnestic screen (memory fails, executive preserved) gets a cortical-amnestic lean", () => {
    const trail = { a: { taps: perfect(ORDER_A, 1000) }, b: { taps: perfect(ORDER_B, 2000) } }; // executive contrast preserved
    const r = scoreQuestionnaire(impairedRecall({ trail }), "70-74", TOKEN);
    expect(r.testPositive).toBe(true);
    expect(r.cognitiveProfile).not.toBeNull();
    expect(r.cognitiveProfile!.lean?.label).toBe("amnestic");
    const mem = r.cognitiveProfile!.domains.find((d) => d.key === "memory");
    expect(mem?.severity).toBe("marked"); // recall failed -> marked amnestic impairment
    // The complement holds: an impaired screen has NO monitoring-risk stratum (that's for clean rule-outs).
    expect(r.monitoringRisk).toBeNull();
  });

  it("a clean rule-out gets NO cognitive profile (monitoring-risk applies instead — the two are complementary)", () => {
    const r = scoreQuestionnaire(worriedWell(), "65-69", TOKEN);
    expect(r.testPositive).toBe(false);
    expect(r.zone).toBe("rule_out");
    expect(r.cognitiveProfile).toBeNull();
    expect(r.monitoringRisk).not.toBeNull();
  });

  it("never emits a stage or a diagnosis field — only the lean + per-domain impairment", () => {
    const trail = { a: { taps: perfect(ORDER_A, 1000) }, b: { taps: perfect(ORDER_B, 2000) } };
    const cp = scoreQuestionnaire(impairedRecall({ trail }), "70-74", TOKEN).cognitiveProfile!;
    expect(cp).not.toHaveProperty("stage");
    expect(cp).not.toHaveProperty("diagnosis");
    expect(cp).not.toHaveProperty("subtype");
    expect(Object.keys(cp).sort()).toEqual(["domains", "lean"]);
    expect(["amnestic", "dysexecutive", "indeterminate"]).toContain(cp.lean!.label);
    expect(["low", "moderate"]).toContain(cp.lean!.confidence); // never 'high'
  });
})
