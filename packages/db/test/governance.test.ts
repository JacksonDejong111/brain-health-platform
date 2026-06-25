import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPgliteClient, migrate, syncAppSettings, type DbClient } from "../src/index.js";

/**
 * The employer aggregate view's k-anonymity floor must come from /packages/config (single
 * source of truth), not a hardcoded SQL literal. syncAppSettings() propagates it into
 * app.settings; this proves the view's suppression behavior actually follows that value.
 */
describe("config-driven k-anonymity floor (governance)", () => {
  let db: DbClient;
  let tenantId: string;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
    // One participant — below the default floor of 5.
    await db.query(`insert into participants (tenant_id, age_band, target, monitoring_status) values ($1,'70-74','mci','active')`, [tenantId]);
  });
  afterEach(async () => {
    await db.close();
  });

  async function suppressedForEmployer(): Promise<boolean> {
    await db.exec(`set role app_employer`);
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ tenant_id: tenantId })]);
    try {
      const r = await db.query<{ suppressed: boolean }>(`select suppressed from tenant_engagement_metrics`);
      return r.rows[0]!.suppressed;
    } finally {
      await db.exec(`reset role`);
      await db.query(`select set_config('request.jwt.claims', '', false)`);
    }
  }

  it("suppresses at the default floor (5) — 1 participant is below it", async () => {
    expect(await suppressedForEmployer()).toBe(true);
  });

  it("stops suppressing when config lowers the floor to 1", async () => {
    await syncAppSettings(db, { minAggregateCell: 1 });
    expect(await suppressedForEmployer()).toBe(false);
  });
});
