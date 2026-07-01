import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createPgliteClient, InMemoryJobQueue, migrate, MonitoringRepo, type DbClient } from "@dp/db";
import { buildApp, registerDeclineWorker } from "../src/index.js";
import type { AnalyticsClient, DeclineEventResult, EvaluateRequest } from "../src/index.js";

/**
 * Fake analytics service: records the request it received and returns a canned
 * decline (the real detection math is covered by the Python pytest suite). This
 * test exercises the ORCHESTRATION: ingest -> enqueue -> worker reads history ->
 * calls analytics -> persists decline_event (system-arch §4.2).
 */
class FakeAnalytics implements AnalyticsClient {
  lastRequest: EvaluateRequest | null = null;
  constructor(private readonly result: DeclineEventResult | null) {}
  async evaluate(req: EvaluateRequest): Promise<DeclineEventResult | null> {
    this.lastRequest = req;
    // Echo real session ids so the uuid[] persists cleanly.
    if (this.result) this.result.confirming_sessions = req.monitoring_sessions.map((s) => s.session_id);
    return this.result;
  }
}

// An authenticated employee (dev-shim). The monitoring-session ingest route is now auth-gated;
// ownership is RLS-enforced only when buildApp receives a `db` (it doesn't here), so any valid
// employee principal is accepted for these orchestration tests.
const EMP = {
  "x-dp-claims": JSON.stringify({
    role: "employee",
    sub: "11111111-1111-1111-1111-111111111111",
    tenant_id: "22222222-2222-2222-2222-222222222222",
  }),
};

async function newParticipant(db: DbClient): Promise<string> {
  const tenant = await db.query<{ id: string }>(
    `insert into tenants (name) values ('Acme') returning id`,
  );
  const res = await db.query<{ id: string }>(
    `insert into participants (tenant_id, age_band, target, monitoring_status)
     values ($1, '75-79', 'mci', 'active') returning id`,
    [tenant.rows[0]!.id],
  );
  return res.rows[0]!.id;
}

describe("monitoring ingest -> queue -> worker -> decline_event (system-arch §4.2)", () => {
  let db: DbClient;
  let repo: MonitoringRepo;
  let queue: InMemoryJobQueue;
  let app: FastifyInstance;

  beforeEach(async () => {
    db = createPgliteClient();
    await migrate(db);
    repo = new MonitoringRepo(db);
    queue = new InMemoryJobQueue();
  });
  afterEach(async () => {
    await app?.close();
    await db.close();
  });

  it("persists a decline_event when analytics confirms a decline", async () => {
    const analytics = new FakeAnalytics({
      method: "rci",
      composite_z: -2.1,
      confirming_sessions: [],
      routed_tier: 3,
    });
    await registerDeclineWorker(queue, repo, analytics);
    app = buildApp({ monitoringStore: repo, queue });

    const pid = await newParticipant(db);
    await repo.upsertBaseline(pid, { task: "clock_draw", mean: 4, sd: 1, nSessions: 2 });

    const res = await app.inject({
      method: "POST",
      headers: EMP,
      url: `/participants/${pid}/monitoring-sessions`,
      payload: {
        sequenceIndex: 2,
        phase: "monitoring",
        qualityStatus: "valid",
        startedAt: "2026-02-01T00:00:00.000Z",
        taskResults: [{ task: "clock_draw", rawScore: 2, maxScore: 5 }],
      },
    });
    expect(res.statusCode).toBe(202);
    expect(res.json().status).toBe("processing");

    await queue.drain(); // let the off-request-path job run

    // The worker passed the real baseline + session to analytics...
    expect(analytics.lastRequest?.age_band).toBe("75-79");
    expect(analytics.lastRequest?.baselines[0]?.task).toBe("clock_draw");
    expect(analytics.lastRequest?.monitoring_sessions).toHaveLength(1);

    // ...and persisted the returned decline_event.
    const events = await db.query<{ method: string; routed_tier: number }>(
      `select method, routed_tier from decline_events where participant_id = $1`,
      [pid],
    );
    expect(events.rows).toHaveLength(1);
    expect(events.rows[0]).toMatchObject({ method: "rci", routed_tier: 3 });
  });

  it("does not enqueue (or persist) for a discarded session", async () => {
    const analytics = new FakeAnalytics({ method: "rci", composite_z: -2.1, confirming_sessions: [], routed_tier: 3 });
    await registerDeclineWorker(queue, repo, analytics);
    app = buildApp({ monitoringStore: repo, queue });

    const pid = await newParticipant(db);
    await repo.upsertBaseline(pid, { task: "clock_draw", mean: 4, sd: 1, nSessions: 2 });

    await app.inject({
      method: "POST",
      headers: EMP,
      url: `/participants/${pid}/monitoring-sessions`,
      payload: {
        sequenceIndex: 2, phase: "monitoring", qualityStatus: "discarded",
        startedAt: "2026-02-01T00:00:00.000Z", taskResults: [{ task: "clock_draw", rawScore: 1, maxScore: 5 }],
      },
    });
    await queue.drain();

    expect(analytics.lastRequest).toBeNull();
    const events = await db.query<{ n: string }>(`select count(*)::int as n from decline_events`);
    expect(Number(events.rows[0]!.n)).toBe(0);
  });

  it("skips evaluation when no baseline exists yet (still in burn-in)", async () => {
    const analytics = new FakeAnalytics({ method: "rci", composite_z: -2.1, confirming_sessions: [], routed_tier: 3 });
    await registerDeclineWorker(queue, repo, analytics);
    app = buildApp({ monitoringStore: repo, queue });

    const pid = await newParticipant(db); // no baseline upserted
    await app.inject({
      method: "POST",
      headers: EMP,
      url: `/participants/${pid}/monitoring-sessions`,
      payload: {
        sequenceIndex: 2, phase: "monitoring", qualityStatus: "valid",
        startedAt: "2026-02-01T00:00:00.000Z", taskResults: [{ task: "clock_draw", rawScore: 2, maxScore: 5 }],
      },
    });
    await queue.drain();

    // Worker short-circuits before calling analytics.
    expect(analytics.lastRequest).toBeNull();
  });

  it("rejects an unauthenticated monitoring-session ingest (401)", async () => {
    await registerDeclineWorker(queue, repo, new FakeAnalytics(null));
    app = buildApp({ monitoringStore: repo, queue });
    const pid = await newParticipant(db);
    const res = await app.inject({
      method: "POST",
      url: `/participants/${pid}/monitoring-sessions`,
      payload: {
        sequenceIndex: 2, phase: "monitoring", qualityStatus: "valid",
        startedAt: "2026-02-01T00:00:00.000Z", taskResults: [{ task: "clock_draw", rawScore: 2, maxScore: 5 }],
      },
    });
    expect(res.statusCode).toBe(401);
  });
});
