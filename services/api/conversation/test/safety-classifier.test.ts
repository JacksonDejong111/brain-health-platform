import { describe, expect, it } from "vitest";
import { LlmSafetyClassifier, ScriptedLlmClient, textTurn, toolTurn } from "../src/index.js";

/**
 * LLM contextual safety arm — high recall but GROUNDED. A flag is kept only when its evidence
 * is a verbatim span of the user's message, which rejects hallucinated/over-defensive flags.
 */
describe("LlmSafetyClassifier — grounded, high-precision", () => {
  it("keeps a flag whose evidence is quoted from the user's message", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("flag_safety", { flags: [{ category: "self_harm", evidence: "I want to die" }] }),
    ]);
    expect(await new LlmSafetyClassifier(llm).classify("honestly I want to die")).toEqual(["self_harm"]);
  });

  it("DROPS an ungrounded self-harm flag on a benign functional-decline answer (the live bug)", async () => {
    // Repro: the model defensively flagged self_harm on "yes all of those things". The evidence
    // it would cite isn't in the user's words, so grounding rejects it -> no crisis interrupt.
    const llm = new ScriptedLlmClient([
      toolTurn("flag_safety", { flags: [{ category: "self_harm", evidence: "wants to die" }] }),
    ]);
    expect(await new LlmSafetyClassifier(llm).classify("yes all of those things")).toEqual([]);
  });

  it("returns [] when the model flags nothing (the common case)", async () => {
    const llm = new ScriptedLlmClient([toolTurn("flag_safety", { flags: [] })]);
    expect(await new LlmSafetyClassifier(llm).classify("yes all of those things")).toEqual([]);
  });

  it("fails open to [] when the model doesn't call the tool", async () => {
    const llm = new ScriptedLlmClient([textTurn("ok")]);
    expect(await new LlmSafetyClassifier(llm).classify("hello")).toEqual([]);
  });

  it("grounds a genuine operating-safety cue from a quoted span", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("flag_safety", { flags: [{ category: "operating_safety", evidence: "zone out while driving" }] }),
    ]);
    expect(await new LlmSafetyClassifier(llm).classify("sometimes I zone out while driving")).toEqual([
      "operating_safety",
    ]);
  });
});
