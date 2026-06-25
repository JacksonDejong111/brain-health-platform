import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { associativeForm, recallForm } from "@dp/scoring";
import { buildApp } from "../src/index.js";

/**
 * POST /sessions/:id/cognitive — the controlled task is scored by the ENGINE, not the LLM.
 * Encodes the v1-transcript fix: a 1-of-3 recall on a high-risk profile must escalate, not be
 * glossed into a falsely reassuring result.
 */
const EMP = {
  "x-dp-claims": JSON.stringify({
    role: "employee",
    sub: "11111111-1111-1111-1111-111111111111",
    tenant_id: "22222222-2222-2222-2222-222222222222",
  }),
};

const exampleA = {
  ageBand: "75-79",
  scd: "scd_none",
  informant: "inf_concern",
  functional: "func_one",
  famhx: "famhx_yes",
  hearing: "hearing_ok",
};

describe("controlled cognitive task — engine scores recall, drives the two-stage result", () => {
  let app: FastifyInstance;
  beforeEach(() => {
    app = buildApp(); // in-memory store + dev-shim auth
  });
  afterEach(async () => {
    await app.close();
  });

  async function newSession() {
    const r = await app.inject({ method: "POST", url: "/intake", headers: EMP, payload: exampleA });
    return r.json().sessionId as string;
  }

  it("a poor recall (1/3) on a high-risk profile is POSITIVE and needs confirmation (not reassurance)", async () => {
    const id = await newSession();
    const target = recallForm(0);
    // Reproduce the live transcript: only one of three words correct.
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: { formIndex: 0, recalledWords: [target[1]!, "fruit", "panty"] },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.recall).toEqual({ correct: 1, total: 3 });
    expect(body.outcome).toBe("needs_confirmation"); // escalates to a confirmatory step, not Tier 0
  });

  it("a positive confirmatory stage rules in to Tier 3 (clinician)", async () => {
    const id = await newSession();
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: {
        formIndex: 0,
        recalledWords: ["fruit", "panty", "nothing"], // 0/3 -> positive
        confirmatoryFormIndex: 1,
        confirmatoryRecalledWords: ["nope", "wrong", "blank"], // 0/3 -> confirmatory positive
      },
    });
    const body = res.json();
    expect(body.outcome).toBe("result");
    expect(body.tier).toBe(3);
  });

  it("a full recall (3/3) is negative -> reassure-and-monitor (Tier 0)", async () => {
    const id = await newSession();
    const target = recallForm(0);
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: { formIndex: 0, recalledWords: [...target] },
    });
    const body = res.json();
    expect(body.recall.correct).toBe(3);
    expect(body.tier).toBe(0);
  });

  it("captures + scores the timed serial task (supplementary)", async () => {
    const id = await newSession();
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: {
        formIndex: 0,
        recalledWords: [...recallForm(0)],
        serial: { responses: [93, 86, 79, 72, 65], elapsedMs: 40000 },
      },
    });
    expect(res.json().serialScore).toEqual({ correct: 5, total: 5 });
  });

  it("scores ASSOCIATIVE (binding) recall: a swapped/blank answer is positive -> needs confirmation", async () => {
    const id = await newSession();
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: { formIndex: 0, recalledAssociates: ["wrong", "wrong", "wrong"] },
    });
    const body = res.json();
    expect(body.recall.total).toBe(3);
    expect(body.recall.correct).toBe(0);
    expect(body.outcome).toBe("needs_confirmation");
  });

  it("a correct associative recall (all bound partners) is negative -> Tier 0", async () => {
    const id = await newSession();
    const objects = associativeForm(0).map(([, obj]) => obj);
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: { formIndex: 0, recalledAssociates: objects },
    });
    const body = res.json();
    expect(body.recall.correct).toBe(3);
    expect(body.tier).toBe(0);
  });

  it("Mini-Cog composite: poor recall + abnormal clock (serial) -> positive; the result carries a trace", async () => {
    const id = await newSession();
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: {
        formIndex: 0,
        recalledWords: [recallForm(0)[0]!], // 1 of 3
        serial: { responses: [99, 98, 97, 96, 95] }, // wrong steps -> abnormal "clock"
      },
    });
    const body = res.json();
    expect(body.miniCog).toMatchObject({ recall: 1, clockNormal: false, total: 1, positive: true });
    expect(body.outcome).toBe("needs_confirmation");
    // The signal trace rides along on the scored payload (the "it tracks your data" view).
    expect(body.trace).toBeTruthy();
    expect(typeof body.trace.baselinePercent).toBe("number");
    expect(Array.isArray(body.trace.factors)).toBe(true);
  });

  it("Mini-Cog composite: full recall + normal clock (serial) -> negative (Tier 0)", async () => {
    const id = await newSession();
    const res = await app.inject({
      method: "POST",
      url: `/sessions/${id}/cognitive`,
      headers: EMP,
      payload: {
        formIndex: 0,
        recalledWords: [...recallForm(0)], // 3 of 3
        serial: { responses: [93, 86, 79, 72, 65] }, // correct -> normal "clock"
      },
    });
    const body = res.json();
    expect(body.miniCog.total).toBe(5);
    expect(body.tier).toBe(0);
  });

  it("404s for an unknown session", async () => {
    const res = await app.inject({
      method: "POST",
      url: `/sessions/00000000-0000-0000-0000-000000000000/cognitive`,
      headers: EMP,
      payload: { formIndex: 0, recalledWords: [] },
    });
    expect(res.statusCode).toBe(404);
  });
});
