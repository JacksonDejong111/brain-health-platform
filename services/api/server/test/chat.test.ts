import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { ScriptedLlmClient, textTurn, toolTurn } from "@dp/conversation";
import { buildApp } from "../src/index.js";

const EMP_HEADERS = {
  "x-dp-claims": JSON.stringify({
    role: "employee",
    sub: "11111111-1111-1111-1111-111111111111",
    tenant_id: "22222222-2222-2222-2222-222222222222",
  }),
};

describe("POST /chat — conversational triage front door (LLM I/O, engine decides)", () => {
  let app: FastifyInstance;
  afterEach(async () => {
    await app?.close();
  });

  it("requires an authenticated employee principal", async () => {
    app = buildApp({ llm: new ScriptedLlmClient([textTurn("hi")]) });
    const res = await app.inject({ method: "POST", url: "/chat", payload: { message: "hi" } });
    expect(res.statusCode).toBe(401);
  });

  it("after intake, hands off to the engine-scored cognitive task (LLM never scores — audit H2)", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", {
        ageBand: "75-79",
        scd: "scd_none",
        informant: "inf_concern",
        functional: "func_one",
        famhx: "famhx_yes",
        hearing: "hearing_ok",
        cardiometabolic: [],
        // The model tries to smuggle a (false) test result; the schema drops it and the flow ignores it.
        testPositive: false,
      }),
      textTurn("Thanks — the next step is a short thinking task."),
    ]);
    app = buildApp({ llm });

    const res = await app.inject({
      method: "POST",
      url: "/chat",
      headers: EMP_HEADERS,
      payload: { message: "Here are my answers", history: [] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    // No decision is produced from chat — the controlled task is handed off instead.
    expect(body.stage).toBe("pre_test");
    expect(body.decision).toBeNull();
    expect(body.cognitiveTask).not.toBeNull();
    expect(body.cognitiveTask.sessionId).toBeTruthy();
    expect(Array.isArray(body.cognitiveTask.words)).toBe(true);
    expect(Array.isArray(body.history)).toBe(true);
  });

  it("is absent when no LLM is configured", async () => {
    app = buildApp({}); // no llm
    const res = await app.inject({
      method: "POST",
      url: "/chat",
      headers: EMP_HEADERS,
      payload: { message: "hi" },
    });
    expect(res.statusCode).toBe(404);
  });
});
