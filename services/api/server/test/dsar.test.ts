import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgDataSubjectRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/**
 * Employee-side GDPR data-subject rights (audit H8): Art. 15/20 export + Art. 17 erasure over ALL
 * participant PHI, scoped to the caller's own participant and cascading on erase.
 */
const EMP_SUB = "11111111-1111-1111-1111-111111111111";
const OTHER_SUB = "99999999-9999-9999-9999-999999999999";

describe("GDPR data-subject rights — /me/export + /me/erase", () => {
  let app: FastifyInstance;
  let db: DbClient;
  let tenantId: string;
  let empHeaders: Record<string, string>;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({ store: new PgScreeningStore(db), db, dataSubjectStore: new PgDataSubjectRepo(db) });
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    empHeaders = { "x-dp-claims": JSON.stringify({ role: "employee", sub: EMP_SUB, tenant_id: tenantId }) };
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const exampleA = { ageBand: "75-79", scd: "scd_none", informant: "inf_concern", functional: "func_one", famhx: "famhx_yes", hearing: "hearing_ok" };

  it("exports the employee's own PHI, then erases it (cascading), and export goes empty", async () => {
    await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });

    const exp = await app.inject({ method: "GET", url: "/me/export", headers: empHeaders });
    expect(exp.statusCode).toBe(200);
    const body = exp.json();
    expect(body.participantId).toBeTruthy();
    expect(body.data.screening_results).toHaveLength(1);
    expect(body.data.participant).toHaveLength(1);

    const erase = await app.inject({ method: "POST", url: "/me/erase", headers: empHeaders });
    expect(erase.statusCode).toBe(200);
    expect(erase.json().erased).toBe(true);

    // The participant row and its cascaded PHI are gone.
    const count = await db.query<{ n: number }>(`select count(*)::int as n from screening_results`);
    expect(Number(count.rows[0]!.n)).toBe(0);
    const pcount = await db.query<{ n: number }>(`select count(*)::int as n from participants`);
    expect(Number(pcount.rows[0]!.n)).toBe(0);

    const after = await app.inject({ method: "GET", url: "/me/export", headers: empHeaders });
    expect(after.json().participantId).toBeNull();
  });

  it("scopes to the caller: erasing as another employee does not touch this participant's data", async () => {
    await app.inject({ method: "POST", url: "/intake", payload: exampleA, headers: empHeaders });
    const other = { "x-dp-claims": JSON.stringify({ role: "employee", sub: OTHER_SUB, tenant_id: tenantId }) };

    const erase = await app.inject({ method: "POST", url: "/me/erase", headers: other });
    expect(erase.json().erased).toBe(false); // the other employee has no participant of their own

    // The original employee's data is intact.
    const count = await db.query<{ n: number }>(`select count(*)::int as n from screening_results`);
    expect(Number(count.rows[0]!.n)).toBe(1);
  });

  it("requires an employee principal (employer/unauthenticated are refused)", async () => {
    const employer = { "x-dp-claims": JSON.stringify({ role: "employer_admin", tenant_id: tenantId }) };
    expect((await app.inject({ method: "GET", url: "/me/export", headers: employer })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: "/me/erase", headers: employer })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/me/export" })).statusCode).toBe(401);
  });
});
