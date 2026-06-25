import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPgliteClient, migrate, MonitoringRepo, type DbClient } from "../src/index.js";

async function newParticipant(db: DbClient, ageBand = "75-79"): Promise<string> {
  const tenant = await db.query<{ id: string }>(
    `insert into tenants (name) values ('Acme') returning id`,
  );
  const res = await db.query<{ id: string }>(
    `insert into participants (tenant_id, age_band, target, monitoring_status)
     values ($1, $2, 'mci', 'active') returning id`,
    [tenant.rows[0]!.id, ageBand],
  );
  return res.rows[0]!.id;
}

describe("MonitoringRepo (real Postgres via PGlite)", () => {
  let db: DbClient;
  let repo: MonitoringRepo;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    repo = new MonitoringRepo(db);
  });
  afterEach(async () => {
    await db.close();
  });

  it("inserts a session with task_results and reads back valid monitoring sessions with elapsed_days", async () => {
    const pid = await newParticipant(db);
    await repo.insertSession(pid, {
      sequenceIndex: 2,
      phase: "monitoring",
      qualityStatus: "valid",
      startedAt: "2026-01-01T00:00:00.000Z",
      taskResults: [{ task: "clock_draw", rawScore: 4, maxScore: 5 }],
    });
    await repo.insertSession(pid, {
      sequenceIndex: 3,
      phase: "monitoring",
      qualityStatus: "valid",
      startedAt: "2026-01-31T00:00:00.000Z",
      taskResults: [{ task: "clock_draw", rawScore: 3, maxScore: 5 }],
    });
    // A discarded session must be excluded from the statistics (§4).
    await repo.insertSession(pid, {
      sequenceIndex: 4,
      phase: "monitoring",
      qualityStatus: "discarded",
      startedAt: "2026-02-15T00:00:00.000Z",
      taskResults: [{ task: "clock_draw", rawScore: 1, maxScore: 5 }],
    });

    const sessions = await repo.getValidMonitoringSessions(pid);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.elapsedDays).toBeCloseTo(0, 5);
    expect(sessions[1]!.elapsedDays).toBeCloseTo(30, 5);
    expect(sessions[1]!.taskResults).toEqual([{ task: "clock_draw", rawScore: 3 }]);
  });

  it("upserts and reads a baseline", async () => {
    const pid = await newParticipant(db);
    await repo.upsertBaseline(pid, { task: "clock_draw", mean: 4, sd: 1, nSessions: 2 });
    await repo.upsertBaseline(pid, { task: "clock_draw", mean: 4.2, sd: 1.1, nSessions: 3 }); // conflict -> update

    const baselines = await repo.getBaselines(pid);
    expect(baselines).toHaveLength(1);
    expect(baselines[0]).toMatchObject({ task: "clock_draw", mean: 4.2, nSessions: 3 });
  });

  it("reads the participant age band", async () => {
    const pid = await newParticipant(db, "80-84");
    expect(await repo.getParticipantAgeBand(pid)).toBe("80-84");
  });

  it("creates a decline_event with confirming sessions and routed tier", async () => {
    const pid = await newParticipant(db);
    const s1 = await repo.insertSession(pid, {
      sequenceIndex: 2, phase: "monitoring", qualityStatus: "valid",
      startedAt: "2026-01-01T00:00:00.000Z", taskResults: [{ task: "clock_draw", rawScore: 2, maxScore: 5 }],
    });
    const s2 = await repo.insertSession(pid, {
      sequenceIndex: 3, phase: "monitoring", qualityStatus: "valid",
      startedAt: "2026-01-31T00:00:00.000Z", taskResults: [{ task: "clock_draw", rawScore: 2, maxScore: 5 }],
    });

    const { id } = await repo.createDeclineEvent({
      participantId: pid,
      method: "rci",
      compositeZ: -2.1,
      confirmingSessions: [s1.sessionId, s2.sessionId],
      routedTier: 3,
    });
    expect(id).toBeTruthy();

    const row = await db.query<{ method: string; routed_tier: number; confirming_sessions: string[]; status: string }>(
      `select method, routed_tier, confirming_sessions, status from decline_events where id = $1`,
      [id],
    );
    expect(row.rows[0]!.method).toBe("rci");
    expect(row.rows[0]!.routed_tier).toBe(3);
    expect(row.rows[0]!.status).toBe("open");
    expect(row.rows[0]!.confirming_sessions).toEqual([s1.sessionId, s2.sessionId]);
  });
});
