import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, PgClinicRepo, PgScreeningStore, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/** Opt-in MFA enforcement: PHI roles must present an MFA-verified token (aal2). */
describe("MFA enforcement (requireMfa)", () => {
  let db: DbClient;
  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
  });
  afterEach(async () => {
    await db.close();
  });

  const headers = (extra: Record<string, unknown>) => ({ "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: "c1", ...extra }) });

  it("refuses a PHI role without aal2 when MFA is required, and allows it with aal2", async () => {
    const app: FastifyInstance = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db), requireMfa: true });
    const noMfa = await app.inject({ method: "GET", url: "/me/clinician-profile", headers: headers({}) });
    expect(noMfa.statusCode).toBe(401);
    const withMfa = await app.inject({ method: "GET", url: "/me/clinician-profile", headers: headers({ aal: "aal2" }) });
    expect(withMfa.statusCode).toBe(200);
    await app.close();
  });

  it("does not require aal2 when MFA enforcement is off (default)", async () => {
    const app: FastifyInstance = buildApp({ store: new PgScreeningStore(db), db, clinicStore: new PgClinicRepo(db) });
    const res = await app.inject({ method: "GET", url: "/me/clinician-profile", headers: headers({}) });
    expect(res.statusCode).toBe(200);
    await app.close();
  });
});
