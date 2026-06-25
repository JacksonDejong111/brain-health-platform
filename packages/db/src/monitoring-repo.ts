import type {
  BaselineRow,
  DeclineEventInput,
  MonitoringSessionInput,
  MonitoringSessionRecord,
  MonitoringStore,
} from "@dp/contracts";
import type { DbClient } from "./client.js";

interface SessionRow {
  id: string;
  sequence_index: number;
  phase: string;
  quality_status: string;
  elapsed_days: number | string;
}

interface TaskRow {
  session_id: string;
  task: string;
  raw_score: number | string;
}

/**
 * Postgres access for the monitoring/analytics side (longitudinal-data-model §3).
 * Writes sessions/task_results/baselines/decline_events and reads the history the
 * detection engine needs. Storage-agnostic via DbClient (PGlite or Supabase pg).
 */
export class MonitoringRepo implements MonitoringStore {
  constructor(private readonly db: DbClient) {}

  async insertSession(
    participantId: string,
    input: MonitoringSessionInput,
  ): Promise<{ sessionId: string }> {
    const session = await this.db.query<{ id: string }>(
      `insert into sessions
         (participant_id, started_at, sequence_index, phase, quality_status, device,
          is_baseline_input)
       values ($1, $2, $3, $4, $5, $6, $7)
       returning id`,
      [
        participantId,
        input.startedAt,
        input.sequenceIndex,
        input.phase,
        input.qualityStatus,
        input.device ?? null,
        // Session 1 is the practice ramp and never feeds the baseline (§5 step 2).
        input.phase === "burnin" && input.sequenceIndex !== 1,
      ],
    );
    const sessionId = session.rows[0]!.id;

    for (const tr of input.taskResults) {
      await this.db.query(
        `insert into task_results (session_id, task, raw_score, max_score)
         values ($1, $2, $3, $4)`,
        [sessionId, tr.task, tr.rawScore, tr.maxScore],
      );
    }
    return { sessionId };
  }

  async upsertBaseline(participantId: string, baseline: BaselineRow): Promise<void> {
    await this.db.query(
      `insert into baselines (participant_id, task, baseline_mean, baseline_sd, n_sessions)
       values ($1, $2, $3, $4, $5)
       on conflict (participant_id, task)
       do update set baseline_mean = excluded.baseline_mean,
                     baseline_sd   = excluded.baseline_sd,
                     n_sessions    = excluded.n_sessions,
                     established_at = now()`,
      [participantId, baseline.task, baseline.mean, baseline.sd, baseline.nSessions],
    );
  }

  /** Age band for the aging-slope norm; undefined if the participant is missing. */
  async getParticipantAgeBand(participantId: string): Promise<string | undefined> {
    const res = await this.db.query<{ age_band: string }>(
      `select age_band from participants where id = $1`,
      [participantId],
    );
    return res.rows[0]?.age_band;
  }

  async getBaselines(participantId: string): Promise<BaselineRow[]> {
    const res = await this.db.query<{ task: string; baseline_mean: number | string; baseline_sd: number | string; n_sessions: number }>(
      `select task, baseline_mean, baseline_sd, n_sessions
         from baselines where participant_id = $1`,
      [participantId],
    );
    return res.rows.map((r) => ({
      task: r.task,
      mean: Number(r.baseline_mean),
      sd: Number(r.baseline_sd),
      nSessions: Number(r.n_sessions),
    }));
  }

  async getValidMonitoringSessions(participantId: string): Promise<MonitoringSessionRecord[]> {
    const sessions = await this.db.query<SessionRow>(
      `select id, sequence_index, phase, quality_status,
              extract(epoch from (started_at - min(started_at) over (partition by participant_id))) / 86400 as elapsed_days
         from sessions
        where participant_id = $1 and phase = 'monitoring' and quality_status = 'valid'
        order by sequence_index`,
      [participantId],
    );
    if (sessions.rows.length === 0) return [];

    const ids = sessions.rows.map((r) => r.id);
    const tasks = await this.db.query<TaskRow>(
      `select session_id, task, raw_score from task_results where session_id = any($1::uuid[])`,
      [ids],
    );
    const bySession = new Map<string, Array<{ task: string; rawScore: number }>>();
    for (const t of tasks.rows) {
      const list = bySession.get(t.session_id) ?? [];
      list.push({ task: t.task, rawScore: Number(t.raw_score) });
      bySession.set(t.session_id, list);
    }

    return sessions.rows.map((r) => ({
      sessionId: r.id,
      sequenceIndex: Number(r.sequence_index),
      phase: r.phase,
      qualityStatus: r.quality_status,
      elapsedDays: Number(r.elapsed_days),
      taskResults: bySession.get(r.id) ?? [],
    }));
  }

  async createDeclineEvent(input: DeclineEventInput): Promise<{ id: string }> {
    const res = await this.db.query<{ id: string }>(
      `insert into decline_events
         (participant_id, method, composite_z, confirming_sessions, routed_tier, status)
       values ($1, $2, $3, $4::uuid[], $5, 'open')
       returning id`,
      [
        input.participantId,
        input.method,
        input.compositeZ,
        input.confirmingSessions,
        input.routedTier,
      ],
    );
    return { id: res.rows[0]!.id };
  }
}
