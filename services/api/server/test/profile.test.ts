import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgChatRepo, PgProfileRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

const EMP = {
  "x-dp-claims": JSON.stringify({
    role: "employee",
    sub: "11111111-1111-1111-1111-111111111111",
    tenant_id: "22222222-2222-2222-2222-222222222222",
  }),
};

describe("one-time demographic profile", () => {
  let app: FastifyInstance;
  let db: DbClient;
  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    await db.query(`insert into tenants (id, name) values ('22222222-2222-2222-2222-222222222222','Acme') on conflict do nothing`);
    app = buildApp({ store: new PgScreeningStore(db), db, chatStore: new PgChatRepo(db), profileStore: new PgProfileRepo(db) });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  it("starts incomplete, saves, then reads back complete", async () => {
    const before = await app.inject({ method: "GET", url: "/me/profile", headers: EMP });
    expect(before.json().complete).toBe(false);

    const save = await app.inject({
      method: "POST",
      url: "/me/profile",
      headers: EMP,
      payload: { dateOfBirth: "1953-06-30", sex: "M", educationYears: 12 },
    });
    expect(save.statusCode).toBe(200);

    const after = await app.inject({ method: "GET", url: "/me/profile", headers: EMP });
    const p = after.json();
    expect(p.complete).toBe(true);
    expect(p.dateOfBirth).toBe("1953-06-30");
    expect(p.sex).toBe("M");
    expect(p.educationYears).toBe(12);
  });

  it("rejects a malformed date of birth", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/me/profile",
      headers: EMP,
      payload: { dateOfBirth: "June 1953", sex: "M", educationYears: 12 },
    });
    expect(res.statusCode).toBe(400);
  });
});
