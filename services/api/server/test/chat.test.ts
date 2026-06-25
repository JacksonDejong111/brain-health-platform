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

  it("returns the engine's authoritative decision alongside the LLM-phrased reply", async () => {
    const llm = new ScriptedLlmClient([
      toolTurn("submit_intake", {
        ageBand: "75-79",
        scd: "scd_none",
        informant: "inf_concern",
        functional: "func_one",
        famhx: "famhx_yes",
        hearing: "hearing_ok",
        cardiometabolic: [],
        testPositive: true,
        confirmatoryPositive: true, // two-stage: confirmed -> rule_in
      }),
      // The model's text is deliberately wrong; the decision must still be the engine's.
      textTurn("You're perfectly fine, no need to see anyone."),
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
    expect(body.stage).toBe("decided");
    expect(body.decision.tier).toBe(3);
    expect(body.decision.action).toBe("fast_track_clinician");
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
