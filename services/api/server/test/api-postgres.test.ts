import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/**
 * The §4.1 flow over the real Postgres-backed store (PGlite), now multi-tenant: the
 * intake is tied to the authenticated employee's tenant + identity, and the
 * principal-scoped read endpoints enforce the confidentiality firewall THROUGH the API.
 */
const EMP_SUB = "11111111-1111-1111-1111-111111111111";

describe("intake + screening API over Postgres (PGlite), multi-tenant", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;
  let empHeaders: Record<string, string>;
  let employerHeaders: Record<string, string>;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({ store: new PgScreeningStore(db), db });
    tenantId = (
      await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)
    ).rows[0]!.id;
    empHeaders = {
      "x-dp-claims": JSON.stringify({ role: "employee", sub: EMP_SUB, tenant_id: tenantId }),
    };
    employerHeaders = {
      "x-dp-claims": JSON.stringify({ role: "employer_admin", tenant_id: tenantId }),
    };
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const exampleA = {
    ageBand: "75-79",
    scd: "scd_none",
    informant: "inf_concern",
    functional: "func_one",
    famhx: "famhx_yes",
    hearing: "hearing_ok",
  };

  it("persists the intake under the tenant, then scores it across requests (Example A)", async () => {
    const intakeRes = await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });
    expect(intakeRes.statusCode).toBe(201);
    const { sessionId, preTestProb } = intakeRes.json();
    expect(preTestProb).toBeCloseTo(0.34, 2);

    // The participant was written under the employee's tenant + identity.
    const p = await db.query<{ tenant_id: string; auth_user_id: string }>(
      `select pa.tenant_id, pa.auth_user_id from participants pa
         join screening_results sr on sr.participant_id = pa.id where sr.id = $1`,
      [sessionId],
    );
    expect(p.rows[0]!.tenant_id).toBe(tenantId);
    expect(p.rows[0]!.auth_user_id).toBe(EMP_SUB);

    // Two-stage: stage-1 positive needs confirmation; confirmatory positive rule-ins.
    const stage1 = await app.inject({
      method: "POST",
      headers: empHeaders,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: true },
    });
    expect(stage1.json().outcome).toBe("needs_confirmation");
    const resultRes = await app.inject({
      method: "POST",
      headers: empHeaders,
      url: `/sessions/${sessionId}/result`,
      payload: { testPositive: true, confirmatoryPositive: true },
    });
    expect(resultRes.json().tier).toBe(3);
  });

  it("requires an employee principal (no header -> 401)", async () => {
    const res = await app.inject({ method: "POST", url: "/intake", payload: exampleA });
    expect(res.statusCode).toBe(401);
  });

  it("a session's PHI is owner-scoped: another employee cannot read or overwrite it (RLS)", async () => {
    const { sessionId } = (await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders })).json();
    const attacker = {
      "x-dp-claims": JSON.stringify({
        role: "employee",
        sub: "99999999-9999-9999-9999-999999999999",
        tenant_id: tenantId,
      }),
    };
    // Read attempts by a non-owner are indistinguishable from "not found".
    expect((await app.inject({ method: "GET", url: `/sessions/${sessionId}`, headers: attacker })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: `/sessions/${sessionId}/trace`, headers: attacker })).statusCode).toBe(404);
    // ...and they cannot flip another person's result.
    const write = await app.inject({
      method: "POST", url: `/sessions/${sessionId}/result`, headers: attacker, payload: { testPositive: true },
    });
    expect(write.statusCode).toBe(404);
    // Wholly unauthenticated is refused up front.
    expect((await app.inject({ method: "GET", url: `/sessions/${sessionId}` })).statusCode).toBe(401);
    // The legitimate owner still succeeds.
    expect((await app.inject({ method: "GET", url: `/sessions/${sessionId}`, headers: empHeaders })).statusCode).toBe(200);
  });

  it("a failed gate never creates a row", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/intake",
      payload: { ...exampleA, informant: "inf_low", functional: "func_none", famhx: "famhx_no", acuteOnset: true },
      headers: empHeaders,
    });
    expect(res.json().status).toBe("DIVERT");
    const count = await db.query<{ n: string }>(`select count(*)::int as n from screening_results`);
    expect(Number(count.rows[0]!.n)).toBe(0);
  });

  it("GET /me/results returns the employee's own results (RLS enforced through the API)", async () => {
    await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });

    const me = await app.inject({ method: "GET", url: "/me/results", headers: empHeaders });
    expect(me.statusCode).toBe(200);
    expect(me.json().results).toHaveLength(1);

    // A different employee sees none of it.
    const other = {
      "x-dp-claims": JSON.stringify({
        role: "employee",
        sub: "99999999-9999-9999-9999-999999999999",
        tenant_id: tenantId,
      }),
    };
    const otherRes = await app.inject({ method: "GET", url: "/me/results", headers: other });
    expect(otherRes.json().results).toHaveLength(0);
  });

  it("an employer principal cannot use the employee endpoint (role mismatch -> 401)", async () => {
    const res = await app.inject({ method: "GET", url: "/me/results", headers: employerHeaders });
    expect(res.statusCode).toBe(401);
  });

  it("GET /tenant/metrics returns tenant-scoped aggregate only (suppressed below the k floor)", async () => {
    await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });

    const metrics = await app.inject({ method: "GET", url: "/tenant/metrics", headers: employerHeaders });
    expect(metrics.statusCode).toBe(200);
    expect(metrics.json().metrics.tenant_id).toBe(tenantId);
    expect(metrics.json().metrics.suppressed).toBe(true); // 1 participant < floor of 5
    expect(metrics.json().metrics.enrolled).toBeNull();
  });
});
