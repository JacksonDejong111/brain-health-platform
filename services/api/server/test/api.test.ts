import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/index.js";
import type { IntakeBody } from "../src/index.js";

/** A neutral, gate-passing intake body. */
function body(overrides: Partial<IntakeBody> = {}): Partial<IntakeBody> {
  return {
    ageBand: "65-69",
    scd: "scd_none",
    informant: "inf_low",
    functional: "func_none",
    famhx: "famhx_no",
    cardiometabolic: [],
    hearing: "hearing_ok",
    educationYears: 12,
    ...overrides,
  };
}

// An authenticated employee principal (dev-shim header; see auth.ts).
const EMP_HEADERS = {
  "x-dp-claims": JSON.stringify({
    role: "employee",
    sub: "11111111-1111-1111-1111-111111111111",
    tenant_id: "22222222-2222-2222-2222-222222222222",
  }),
};

function intake(app: FastifyInstance, payload: unknown, headers: Record<string, string> = EMP_HEADERS) {
  return app.inject({ method: "POST", url: "/intake", payload, headers });
}

describe("intake + screening API (system-arch §4.1)", () => {
  let app: FastifyInstance;

  beforeEach(() => {
    app = buildApp({ now: () => "2026-06-23T00:00:00.000Z" });
  });
  afterEach(async () => {
    await app.close();
  });

  it("POST /intake requires an authenticated employee principal", async () => {
    const res = await app.inject({ method: "POST", url: "/intake", payload: body() });
    expect(res.statusCode).toBe(401);
    expect(res.json().error).toBe("unauthenticated");
  });

  it("POST /intake validates the body", async () => {
    const res = await intake(app, { ageBand: "200" });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe("invalid_intake");
  });

  it("acute onset returns a divert gate outcome and never creates a session", async () => {
    const res = await intake(app, body({ acuteOnset: true }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ outcome: "gate", status: "DIVERT", reason: "acute_onset" });
    expect(res.json().sessionId).toBeUndefined();
    expect(res.json().triage.action).toBe("divert_urgent");
  });

  it("below the age floor (no exception) blocks", async () => {
    const res = await intake(app, body({ ageBand: null, informant: "inf_none" }));
    expect(res.json()).toMatchObject({ outcome: "gate", status: "BLOCK", reason: "age_below_floor" });
  });

  it("two-stage Example A: a stage-1 positive needs confirmation, NOT a clinician route", async () => {
    // Example A from scoring spec §8: age 78, inf_concern, func_one, famhx_yes.
    const intakeRes = await intake(
      app,
      body({ ageBand: "75-79", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes" }),
    );
    expect(intakeRes.statusCode).toBe(201);
    const { sessionId, preTestProb } = intakeRes.json();
    expect(preTestProb).toBeCloseTo(0.34, 2);

    // Stage 1 (positive): high enough to confirm, but the engine refuses to route to a
    // clinician on stage 1 alone — it requires a distinct confirmatory test.
    const stage1 = await app.inject({
      method: "POST",
      headers: EMP_HEADERS,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: true },
    });
    expect(stage1.json().outcome).toBe("needs_confirmation");
    expect(stage1.json().triage.action).toBe("confirm_second_stage");
    expect(stage1.json().triage.routeToClinician).toBe(false);

    // Stage 2 (confirmatory positive): NOW it rule-ins to a clinician.
    const stage2 = await app.inject({
      method: "POST",
      headers: EMP_HEADERS,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: true, confirmatoryPositive: true },
    });
    const result = stage2.json();
    expect(result.confirmed).toBe(true);
    expect(result.tier).toBe(3);
    expect(result.triage.action).toBe("fast_track_clinician");
    expect(result.triage.routeToClinician).toBe(true);
    expect(result.distressMicroCopy).toBeTruthy();
  });

  it("a negative confirmatory test steps a stage-1 positive back to monitoring, not a clinician", async () => {
    const intakeRes = await intake(
      app,
      body({ ageBand: "75-79", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes" }),
    );
    const { sessionId } = intakeRes.json();
    await app.inject({ method: "POST", headers: EMP_HEADERS, url: `/sessions/${sessionId}/result`, payload: { testPositive: true } });
    const stage2 = await app.inject({
      method: "POST",
      headers: EMP_HEADERS,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: true, confirmatoryPositive: false },
    });
    expect(stage2.json().confirmed).toBe(false);
    expect(stage2.json().triage.routeToClinician).toBe(false);
  });

  it("a negative test reassures even a high-risk senior down to Tier 0 (no handoff)", async () => {
    const intakeRes = await intake(
      app,
      body({
        ageBand: "75-79",
        informant: "inf_concern",
        functional: "func_one",
        famhx: "famhx_yes",
      }),
    );
    const { sessionId } = intakeRes.json();

    const res = await app.inject({
      method: "POST",
      headers: EMP_HEADERS,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: false },
    });
    const result = res.json();
    expect(result.tier).toBe(0);
    expect(result.handoff.offered).toBe(false);
    expect(result.distressMicroCopy).toBeNull();
  });

  it("a positive mood screen flags and offers handoff even at a low tier", async () => {
    const intakeRes = await intake(app, body({ ageBand: "55-59", moodScreenPositive: true }));
    const { sessionId, moodFlag } = intakeRes.json();
    expect(moodFlag).toBe(true);

    const res = await app.inject({
      method: "POST",
      headers: EMP_HEADERS,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: false },
    });
    const result = res.json();
    expect(result.tier).toBe(0);
    expect(result.moodFlag).toBe(true);
    expect(result.handoff.offered).toBe(true); // mood routes to care regardless of tier
    expect(result.result.appends.some((a: string) => a.toLowerCase().includes("low mood"))).toBe(true);
  });

  it("GET /sessions/:id returns pre-test state, then the scored result", async () => {
    const intakeRes = await intake(app, body());
    const { sessionId } = intakeRes.json();

    const pre = await app.inject({ method: "GET", headers: EMP_HEADERS, url: `/sessions/${sessionId}` });
    expect(pre.json().outcome).toBe("pre_test");
    expect(pre.json().status).toBe("awaiting_test");

    await app.inject({
      method: "POST",
      headers: EMP_HEADERS,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: true },
    });
    const post = await app.inject({ method: "GET", headers: EMP_HEADERS, url: `/sessions/${sessionId}` });
    expect(post.json().outcome).toBe("result");
    expect(post.json().tier).toBeTypeOf("number");
  });

  it("GET /sessions/:id 404s for an unknown session", async () => {
    const res = await app.inject({ method: "GET", headers: EMP_HEADERS, url: "/sessions/does-not-exist" });
    expect(res.statusCode).toBe(404);
  });

  it("/sessions/:id routes require an authenticated employee (no header -> 401)", async () => {
    const intakeRes = await intake(app, body());
    const { sessionId } = intakeRes.json();
    // A session holds PHI: unauthenticated read/write must be refused, not served.
    expect((await app.inject({ method: "GET", url: `/sessions/${sessionId}` })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: `/sessions/${sessionId}/trace` })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: `/sessions/${sessionId}/result`, payload: { testPositive: true } })).statusCode,
    ).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: `/sessions/${sessionId}/cognitive`, payload: {} })).statusCode,
    ).toBe(401);
  });
});
