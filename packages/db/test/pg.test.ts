import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyPolicies, createPgClient, migrate, PgScreeningStore, type DbClient } from "../src/index.js";
import type { Intake } from "@dp/contracts";

/**
 * Real Postgres / Supabase smoke test. Skipped unless TEST_DATABASE_URL points at
 * a throwaway database (use the DIRECT connection so multi-statement DDL works):
 *
 *   TEST_DATABASE_URL=postgres://... npx vitest run packages/db/test/pg.test.ts
 *
 * Proves the same PgScreeningStore that PGlite exercises also runs against a
 * stock Postgres, and that migrate + applyPolicies succeed there.
 */
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("PgScreeningStore over real Postgres (TEST_DATABASE_URL)", () => {
  let db: DbClient;
  let store: PgScreeningStore;
  let tenantId: string;

  beforeAll(async () => {
    db = createPgClient(url!, { ssl: process.env.DATABASE_SSL !== "false" });
    await migrate(db);
    await applyPolicies(db);
    store = new PgScreeningStore(db);
    // participants.tenant_id is NOT NULL (migration 0003), so a real screening needs a tenant to
    // belong to — the app supplies this from the verified principal. Seed one for the round-trip.
    tenantId = (await db.query<{ id: string }>(`insert into tenants (name) values ('PG Smoke Test') returning id`)).rows[0]!.id;
  });
  afterAll(async () => {
    await db?.close();
  });

  it("round-trips a screening record", async () => {
    const intake: Intake = {
      ageBand: "75-79",
      scd: "scd_none",
      informant: "inf_concern",
      functional: "func_one",
      famhx: "famhx_yes",
      cardiometabolic: [],
      hearing: "hearing_ok",
      educationYears: 12,
      acuteOnset: false,
      lowLanguageFluency: false,
      sensoryBlock: false,
      moodScreenPositive: false,
    };
    const record = await store.create({
      intake,
      target: "dementia",
      test: "mini_cog",
      pretestProb: 0.3427,
      lowConfidence: false,
      moodFlag: false,
      informantPresent: true,
      ageBand: "75-79",
      educationYears: 12,
      configVersion: "0.1.0",
      tenantId,
      authUserId: null, // anonymous round-trip: a null auth_user_id never conflicts (partial index)
    });
    const scored = await store.recordResult(record.id, {
      testPositive: true,
      posttestProb: 0.7738,
      tier: 3,
    });
    expect(scored!.tier).toBe(3);
    expect((await store.get(record.id))!.status).toBe("scored");
  });
});
