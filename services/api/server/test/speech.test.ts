import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgChatRepo, PgConsentRepo, PgScreeningStore, PgSpeechRepo, type DbClient } from "@dp/db";
import { computePostTest } from "@dp/scoring";
import type { Intake } from "@dp/contracts";
import { buildApp } from "../src/index.js";
import type { SpeechAnalyticsClient } from "../src/index.js";

const EMP_SUB = "11111111-1111-1111-1111-111111111111";
function empHeaders(tenantId: string) {
  return { "x-dp-claims": JSON.stringify({ role: "employee", sub: EMP_SUB, tenant_id: tenantId }) };
}

// Fake analytics: a consented sample yields a positive, down-weighted speech signal.
const fakeSpeech: SpeechAnalyticsClient = {
  async analyze() {
    return { qualityStatus: "valid", speechPositive: true, lrSpeech: 3.0 };
  },
  async transcribe() {
    return "the quick brown fox";
  },
};

const exampleA = {
  ageBand: "75-79", scd: "scd_none", informant: "inf_concern",
  functional: "func_one", famhx: "famhx_yes", hearing: "hearing_ok",
} as const;

// Full Intake for the direct engine baseline (the API path fills these via zod defaults).
const baselineIntake: Intake = {
  ageBand: "75-79", scd: "scd_none", informant: "inf_concern", functional: "func_one",
  famhx: "famhx_yes", cardiometabolic: [], hearing: "hearing_ok", educationYears: null,
  acuteOnset: false, lowLanguageFluency: false, sensoryBlock: false, moodScreenPositive: false,
};

describe("§3 passive-speech capture (consent-gated) + §2 fusion wiring", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    app = buildApp({
      store: new PgScreeningStore(db),
      db,
      chatStore: new PgChatRepo(db),
      consentStore: new PgConsentRepo(db),
      speechStore: new PgSpeechRepo(db),
      speechAnalytics: fakeSpeech,
    });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it("refuses speech analysis without explicit consent", async () => {
    const res = await app.inject({ method: "POST", url: "/me/speech-analysis", headers: empHeaders(tenantId) });
    expect(res.statusCode).toBe(403);
    expect(res.json().error).toBe("consent_required");
  });

  it("after consent, analyzes and persists a speech_sample (health data)", async () => {
    expect((await app.inject({ method: "POST", url: "/me/consent", headers: empHeaders(tenantId) })).statusCode).toBe(201);

    const res = await app.inject({ method: "POST", url: "/me/speech-analysis", headers: empHeaders(tenantId) });
    expect(res.statusCode).toBe(200);
    expect(res.json().qualityStatus).toBe("valid");
    expect(res.json().speechPositive).toBe(true);

    const rows = await db.query<{ consented: boolean; quality_status: string; speech_positive: boolean }>(
      `select consented, quality_status, (features->>'speech_positive')::boolean as speech_positive from speech_samples`,
    );
    expect(rows.rows).toHaveLength(1);
    expect(rows.rows[0]!.consented).toBe(true);
    expect(rows.rows[0]!.speech_positive).toBe(true);
  });

  it("the consented speech signal fuses into /result (raises the post-test probability)", async () => {
    await app.inject({ method: "POST", url: "/me/consent", headers: empHeaders(tenantId) });
    await app.inject({ method: "POST", url: "/me/speech-analysis", headers: empHeaders(tenantId) });

    const intake = await app.inject({ method: "POST", url: "/intake", headers: empHeaders(tenantId), payload: exampleA });
    const { sessionId } = intake.json();
    const result = await app.inject({
      method: "POST",
      headers: empHeaders(tenantId),
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: false }, // negative cognitive test
    });

    // Cognitive-negative alone would be rule_out (Tier 0). Fusing a positive speech signal
    // lifts it into the monitor zone (Tier 1) — proving the §3→§2 wire.
    const cognitiveOnly = computePostTest(baselineIntake, false);
    expect(cognitiveOnly.zone).toBe("rule_out");
    expect(result.json().tier).toBe(1);
    expect(result.json().postTestProb).toBeGreaterThan(cognitiveOnly.postTestProb);
  });
});
