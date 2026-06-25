import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgChatRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { ScriptedLlmClient, textTurn } from "@dp/conversation";
import { buildApp } from "../src/index.js";

const EMP_SUB = "11111111-1111-1111-1111-111111111111";
function empHeaders(tenantId: string) {
  return { "x-dp-claims": JSON.stringify({ role: "employee", sub: EMP_SUB, tenant_id: tenantId }) };
}

describe("chat transcript persistence + one-participant-per-person", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    app = buildApp({
      store: new PgScreeningStore(db),
      chatStore: new PgChatRepo(db),
      db,
      llm: new ScriptedLlmClient([textTurn("Tell me more about what you've noticed."), textTurn("Thanks for sharing that.")]),
    });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it("persists chat turns as health data under one ensured participant", async () => {
    const first = await app.inject({
      method: "POST",
      url: "/chat",
      headers: empHeaders(tenantId),
      payload: { message: "I've been forgetful." },
    });
    expect(first.statusCode).toBe(200);
    const convId = first.json().conversationId;
    expect(convId).toBeTruthy();

    await app.inject({
      method: "POST",
      url: "/chat",
      headers: empHeaders(tenantId),
      payload: { message: "It's been a few months.", history: first.json().history, conversationId: convId },
    });

    // 2 turns x (user + assistant) = 4 transcript rows, all in one conversation.
    const rows = await db.query<{ role: string; conversation_id: string; participant_id: string }>(
      `select role, conversation_id, participant_id from chat_transcripts order by created_at`,
    );
    expect(rows.rows).toHaveLength(4);
    expect(new Set(rows.rows.map((r) => r.conversation_id))).toEqual(new Set([convId]));
    expect(rows.rows.filter((r) => r.role === "user")).toHaveLength(2);

    // Exactly one participant for this employee, owned by their auth id + tenant.
    const ps = await db.query<{ id: string; auth_user_id: string; tenant_id: string }>(
      `select id, auth_user_id, tenant_id from participants`,
    );
    expect(ps.rows).toHaveLength(1);
    expect(ps.rows[0]!.auth_user_id).toBe(EMP_SUB);
    expect(rows.rows[0]!.participant_id).toBe(ps.rows[0]!.id);
  });

  it("intake after chatting reuses the same participant (no duplicate enrollment)", async () => {
    await app.inject({ method: "POST", url: "/chat", headers: empHeaders(tenantId), payload: { message: "hi" } });

    const intake = await app.inject({
      method: "POST",
      url: "/intake",
      headers: empHeaders(tenantId),
      payload: {
        ageBand: "75-79", scd: "scd_none", informant: "inf_concern",
        functional: "func_one", famhx: "famhx_yes", hearing: "hearing_ok",
      },
    });
    expect(intake.statusCode).toBe(201);

    const ps = await db.query<{ n: string }>(`select count(*)::int as n from participants`);
    expect(Number(ps.rows[0]!.n)).toBe(1); // chat + intake converged on one person

    // The intake's screening links to that same participant, and age_band was updated off 'unknown'.
    const p = await db.query<{ age_band: string }>(`select age_band from participants`);
    expect(p.rows[0]!.age_band).toBe("75-79");
  });
});

describe("static clients served same-origin", () => {
  const clientDir = fileURLToPath(new URL("../../../../apps/employee/public", import.meta.url));
  const employerClientDir = fileURLToPath(new URL("../../../../apps/employer-web/public", import.meta.url));
  let app: FastifyInstance;
  beforeEach(() => {
    app = buildApp({ clientDir, employerClientDir });
  });
  afterEach(async () => {
    await app.close();
  });

  it("serves the employee PWA shell at /app", async () => {
    const res = await app.inject({ method: "GET", url: "/app" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.body).toContain("Brain-health check-in");
  });

  it("serves the employer dashboard at /employer (aggregate-only surface)", async () => {
    const res = await app.inject({ method: "GET", url: "/employer" });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain("engagement");
    expect(res.body.toLowerCase()).toContain("aggregate");
  });

  it("serves static assets and rejects path traversal", async () => {
    const css = await app.inject({ method: "GET", url: "/app/styles.css" });
    expect(css.statusCode).toBe(200);
    expect(css.headers["content-type"]).toContain("text/css");

    const evil = await app.inject({ method: "GET", url: "/app/..%2f..%2fpackage.json" });
    expect([403, 404]).toContain(evil.statusCode);
  });
});
