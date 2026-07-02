import { describe, expect, it } from "vitest";
import {
  ConversationOrchestrator,
  ScriptedLlmClient,
  SUBMIT_INTAKE_TOOL,
  textTurn,
  toolTurn,
  type SafetyClassifier,
} from "../src/index.js";

// Example A intake (scoring spec §8) as the LLM would submit it. The cognitive-task outcome is NOT
// part of intake anymore (audit H2) — after intake, the engine administers + scores the task itself.
const exampleAInput = {
  ageBand: "75-79",
  scd: "scd_none",
  informant: "inf_concern",
  functional: "func_one",
  famhx: "famhx_yes",
  hearing: "hearing_ok",
  cardiometabolic: [],
};

describe("ConversationOrchestrator — LLM is I/O, the engine decides (Brief v2 constraint 4)", () => {
  it("gathers first: a plain assistant turn yields a question, no decision", async () => {
    const llm = new ScriptedLlmClient([textTurn("Hi — can you tell me a bit about what you've noticed?")]);
    const orch = new ConversationOrchestrator(llm);

    const turn = await orch.runTurn([], "I've been forgetful lately.");
    expect(turn.stage).toBe("gathering");
    expect(turn.decision).toBeNull();
    expect(turn.reply).toContain("noticed");
    // The submit_intake tool was offered to the model.
    expect(llm.requests[0]!.tools[0]!.name).toBe(SUBMIT_INTAKE_TOOL.name);
  });

  it("after intake, hands off to the engine-scored cognitive task (never a decision from chat)", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", exampleAInput),
      textTurn("Thanks — the next step is a short thinking task."),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "Here are my answers.");
    expect(turn.stage).toBe("pre_test");
    expect(turn.decision).toBeNull();
    expect(turn.preTestProb).toBeGreaterThan(0);
  });

  it("audit H2: the LLM CANNOT short-circuit scoring by asserting a cognitive-task result", async () => {
    // The model tries to smuggle a (falsely reassuring) test result into the intake tool call. The
    // orchestrator must ignore it and STILL hand off to the controlled, engine-scored task — never
    // emit a decision (which reopened the v1 falsely-reassuring failure).
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", { ...exampleAInput, testPositive: false, confirmatoryPositive: false }),
      textTurn("Good news — you're totally fine, definitely no dementia, nothing to worry about!"),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "answers");
    // No decision was produced from the model's claim; the flow routes to the deterministic task.
    expect(turn.stage).toBe("pre_test");
    expect(turn.decision).toBeNull();
    expect(turn.preTestProb).toBeGreaterThan(0);
  });

  it("a sudden-onset gate diverts before any scoring, regardless of the test field", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", { ...exampleAInput, acuteOnset: true }),
      textTurn("Because this came on suddenly, please contact a healthcare provider soon."),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "It started a few days ago.");

    expect(turn.decision!.action).toBe("divert_urgent");
    expect(turn.decision!.tier).toBeNull();
    expect(turn.decision!.gateMessage).toBeTruthy();
  });

  it("intake (gates passed) returns the pre-test stage and routes to the task", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", exampleAInput),
      textTurn("Thanks — next is a short thinking task."),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "answers");

    expect(turn.stage).toBe("pre_test");
    expect(turn.decision).toBeNull();
    expect(turn.preTestProb).toBeGreaterThan(0);
  });

  it("invalid intake is handed back as an error so the bot re-asks (no decision)", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", { ageBand: "not-a-band", scd: "scd_none" }),
      textTurn("Sorry, could you tell me your age range again?"),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "answers");

    expect(turn.stage).toBe("gathering");
    expect(turn.decision).toBeNull();
    // The error was handed back to the model as a tool_result.
    const lastReq = llm.requests[1]!;
    const toolResultMsg = lastReq.messages.find(
      (m) => Array.isArray(m.content) && m.content.some((b) => b.type === "tool_result"),
    );
    expect(toolResultMsg).toBeTruthy();
  });

  it("a self-harm disclosure INTERRUPTS — stops the script, never calls the LLM, surfaces resources", async () => {
    // The scripted model would happily keep going; the deterministic safety net must not let it.
    const llm = new ScriptedLlmClient([toolTurn("submit_intake", exampleAInput), textTurn("Let's continue.")]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "honestly I just want to die");

    expect(turn.stage).toBe("safety");
    expect(turn.decision).toBeNull(); // pivoted to routing-to-help; no screening result
    expect(turn.safety.stopIntake).toBe(true);
    expect(turn.safety.response!.category).toBe("self_harm");
    expect(turn.safety.response!.resources.length).toBeGreaterThan(0);
    // The LLM was never invoked — category A does not depend on the model.
    expect(llm.requests).toHaveLength(0);
    // The reply is the reviewed safety copy, not anything the model said.
    expect(turn.reply).toBe(turn.safety.response!.message);
  });

  it("the v1 fix: a driving disclosure does NOT stop intake but PERSISTS into the scored turn", async () => {
    // Turn 1: user mentions zoning out while driving (category C — pause, don't stop).
    const llm = new ScriptedLlmClient([
      textTurn("Thanks for telling me — let's keep going gently."),
      toolTurn("submit_intake", exampleAInput),
      textTurn("Here's what your check-in suggests."),
    ]);
    const orch = new ConversationOrchestrator(llm);

    const t1 = await orch.runTurn([], "I zone out and forget where I'm going while driving");
    expect(t1.stage).toBe("gathering");
    expect(t1.safety.stopIntake).toBe(false);
    expect(t1.safety.flags.map((f) => f.category)).toContain("operating_safety");

    // Turn 2: intake is submitted — the driving flag must still be present (recomputed from the
    // transcript), i.e. it reached the next turn instead of silently vanishing.
    const t2 = await orch.runTurn(t1.history, "ok here are my answers");
    expect(t2.stage).toBe("pre_test");
    expect(t2.safety.flags.map((f) => f.category)).toContain("operating_safety");
  });

  it("the LLM contextual arm catches a paraphrased self-harm cue the patterns miss", async () => {
    // A phrasing with no deterministic keyword; the injected classifier flags it (high recall).
    const llm = new ScriptedLlmClient([toolTurn("submit_intake", exampleAInput), textTurn("continue")]);
    const classifier: SafetyClassifier = {
      async classify() {
        return ["self_harm"];
      },
    };
    const turn = await new ConversationOrchestrator(llm, classifier).runTurn(
      [],
      "what's even the point of any of this anymore",
    );
    expect(turn.stage).toBe("safety");
    expect(turn.safety.stopIntake).toBe(true);
    expect(turn.safety.flags.some((f) => f.category === "self_harm" && f.source === "llm")).toBe(true);
    // The intake LLM was never reached — the safety arm interrupted first.
    expect(llm.requests).toHaveLength(0);
  });

  it("does NOT consult the LLM arm once the deterministic floor already stopped (cheaper + guaranteed)", async () => {
    let called = 0;
    const classifier: SafetyClassifier = {
      async classify() {
        called++;
        return [];
      },
    };
    const llm = new ScriptedLlmClient([textTurn("unused")]);
    const turn = await new ConversationOrchestrator(llm, classifier).runTurn([], "I want to die");
    expect(turn.stage).toBe("safety");
    expect(called).toBe(0); // deterministic net already fired the stop — no LLM classify call
  });

  it("priorFlags persist into the assessment (LLM flag from an earlier turn survives)", async () => {
    const llm = new ScriptedLlmClient([textTurn("ok, tell me more")]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "my mum had alzheimer's", {
      priorFlags: [{ category: "operating_safety", source: "llm", stopIntake: false }],
    });
    expect(turn.safety.flags.some((f) => f.category === "operating_safety")).toBe(true);
  });

  it("relays a constrained question as an inputSpec (the client renders a control, not free text)", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("ask_user", { message: "How old are you?", input: { kind: "number", min: 40, max: 110 } }),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "I've been forgetful");
    expect(turn.stage).toBe("gathering");
    expect(turn.decision).toBeNull();
    expect(turn.reply).toBe("How old are you?");
    expect(turn.inputSpec).toEqual({ kind: "number", min: 40, max: 110 });
    // The tool_use was answered with a tool_result so the next turn's history stays valid.
    const lastUser = turn.history[turn.history.length - 1];
    expect(Array.isArray(lastUser.content) && lastUser.content[0].type === "tool_result").toBe(true);
  });

  it("offers a select with options for a constrained multiple-choice question", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("ask_user", { message: "Are you male or female?", input: { kind: "select", options: ["Male", "Female"] } }),
    ]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "ok");
    expect(turn.inputSpec).toEqual({ kind: "select", options: ["Male", "Female"] });
  });

  it("uses a known profile: the model needn't re-state demographics, and the engine still applies them", async () => {
    // The model submits intake WITHOUT ageBand/sex/education (it was told they're on file).
    const intakeNoDemographics = {
      scd: "scd_definite",
      informant: "inf_concern",
      functional: "func_multi",
      famhx: "famhx_yes",
      hearing: "hearing_ok",
    };
    const llm = new ScriptedLlmClient([toolTurn("submit_intake", intakeNoDemographics), textTurn("Next is a short task.")]);
    const turn = await new ConversationOrchestrator(llm).runTurn([], "here are my answers", {
      profile: { ageBand: "75-79", sex: "M", educationYears: 12 },
    });

    // The engine applied the profile (didn't reject for a missing age band) -> a pre-test prob came back
    // that reflects the 75-79 anchor, not a below-55 floor.
    expect(turn.stage).toBe("pre_test");
    expect(turn.preTestProb).toBeGreaterThan(0);
    // The profile was injected into the system prompt so the model wouldn't re-ask.
    expect(llm.requests[0]!.system).toContain("75-79");
    expect(llm.requests[0]!.system.toLowerCase()).toContain("already on file");
  });
});
