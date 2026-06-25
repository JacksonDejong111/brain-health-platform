import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createPgliteClient,
  migrate,
  PgScreeningStore,
  type DbClient,
} from "../src/index.js";
import type { Intake, ScreeningCreate } from "@dp/contracts";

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

const createInput = (tenantId: string): ScreeningCreate => ({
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
  authUserId: "11111111-1111-1111-1111-111111111111",
});

describe("schema migration + PgScreeningStore (real Postgres via PGlite)", () => {
  let db: DbClient;
  let store: PgScreeningStore;
  let tenantId: string;

  beforeEach(async () => {
    db = createPgliteClient(); // ephemeral in-memory database
    await migrate(db);
    store = new PgScreeningStore(db);
    tenantId = (
      await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)
    ).rows[0]!.id;
  });
  afterEach(async () => {
    await db.close();
  });

  it("applies the migration and creates every expected table", async () => {
    const res = await db.query<{ table_name: string }>(
      `select table_name from information_schema.tables where table_schema = 'public' order by table_name`,
    );
    const tables = res.rows.map((r) => r.table_name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "audit_log",
        "baselines",
        "config_versions",
        "consent_records",
        "decline_events",
        "participants",
        "screening_results",
        "session_covariates",
        "sessions",
        "task_results",
        "test_forms",
      ]),
    );
  });

  it("create() writes a participant + screening row and round-trips the intake jsonb", async () => {
    const record = await store.create(createInput(tenantId));
    expect(record.status).toBe("awaiting_test");
    expect(record.testPositive).toBeNull();
    expect(record.intake.informant).toBe("inf_concern");
    expect(record.pretestProb).toBeCloseTo(0.3427, 4);

    // The linked participant carries the intake risk profile (data-model §3).
    const p = await db.query<{ intake_pretest_prob: string; informant_present: boolean; monitoring_status: string }>(
      `select intake_pretest_prob, informant_present, monitoring_status from participants where id = $1`,
      [record.participantId],
    );
    expect(p.rows[0]!.informant_present).toBe(true);
    expect(Number(p.rows[0]!.intake_pretest_prob)).toBeCloseTo(0.3427, 4);
    expect(p.rows[0]!.monitoring_status).toBe("baseline");
  });

  it("get() returns undefined for an unknown id", async () => {
    expect(await store.get("00000000-0000-0000-0000-000000000000")).toBeUndefined();
  });

  it("recordResult() persists the outcome and routes the participant by tier", async () => {
    const record = await store.create(createInput(tenantId));

    const scored = await store.recordResult(record.id, {
      testPositive: true,
      posttestProb: 0.7738,
      tier: 3,
    });
    expect(scored!.status).toBe("scored");
    expect(scored!.tier).toBe(3);
    expect(scored!.posttestProb).toBeCloseTo(0.7738, 4);

    // A re-read sees the persisted values.
    const reread = await store.get(record.id);
    expect(reread!.testPositive).toBe(true);
    expect(reread!.tier).toBe(3);

    // Tier 3 routes the participant to care (arch §4.1).
    const p = await db.query<{ monitoring_status: string }>(
      `select monitoring_status from participants where id = $1`,
      [record.participantId],
    );
    expect(p.rows[0]!.monitoring_status).toBe("routed");
  });

  it("a Tier 0/1 result enrolls the participant in monitoring (baseline)", async () => {
    const record = await store.create(createInput(tenantId));
    await store.recordResult(record.id, { testPositive: false, posttestProb: 0.05, tier: 0 });
    const p = await db.query<{ monitoring_status: string }>(
      `select monitoring_status from participants where id = $1`,
      [record.participantId],
    );
    expect(p.rows[0]!.monitoring_status).toBe("baseline");
  });
});
