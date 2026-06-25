import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, migrate, type DbClient } from "@dp/db";
import { buildApp } from "../src/index.js";

/** POST /dev/seed should populate both portals: clinician referrals + un-suppressed employer metrics. */
describe("dev seed populates the portals", () => {
  let app: FastifyInstance;
  let db: DbClient;
  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    app = buildApp({ db });
  });
  afterEach(async () => {
    await app.close();
    await db.close();
  });

  const clinician = { "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: "clinician-001" }) };
  const employer = { "x-dp-claims": JSON.stringify({ role: "employer_admin", tenant_id: "22222222-2222-2222-2222-222222222222" }) };

  it("seeds, then the clinician sees consented referrals (with tiers + safety badges)", async () => {
    const seed = await app.inject({ method: "POST", url: "/dev/seed" });
    expect(seed.statusCode).toBe(200);
    expect(seed.json().consentedToClinician).toBeGreaterThanOrEqual(3);

    const refs = await app.inject({ method: "GET", url: "/clinician/referrals", headers: clinician });
    const referrals = refs.json().referrals;
    expect(referrals.length).toBeGreaterThanOrEqual(3);
    // At least one Tier 3 and at least one carrying safety categories.
    expect(referrals.some((r: { routed_tier: number }) => r.routed_tier === 3)).toBe(true);
    expect(referrals.some((r: { safety_categories: string[] | null }) => (r.safety_categories || []).length > 0)).toBe(true);
  });

  it("seeds, then employer metrics are un-suppressed (>= k floor of 5)", async () => {
    await app.inject({ method: "POST", url: "/dev/seed" });
    const m = await app.inject({ method: "GET", url: "/tenant/metrics", headers: employer });
    const metrics = m.json().metrics;
    expect(metrics.suppressed).toBe(false);
    expect(Number(metrics.enrolled)).toBeGreaterThanOrEqual(5);
    expect(Number(metrics.total_sessions)).toBeGreaterThan(0);
  });

  it("is idempotent — seeding twice does not double the population", async () => {
    await app.inject({ method: "POST", url: "/dev/seed" });
    await app.inject({ method: "POST", url: "/dev/seed" });
    const m = await app.inject({ method: "GET", url: "/tenant/metrics", headers: employer });
    expect(Number(m.json().metrics.enrolled)).toBe(6);
  });
});
