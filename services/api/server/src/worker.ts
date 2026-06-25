import type { JobQueue, MonitoringRepo } from "@dp/db";
import type { AnalyticsClient } from "./analytics-client.js";

/** Job name for the off-request-path decline evaluation (system-arch §4.2). */
export const EVALUATE_DECLINE = "evaluate-decline";

export interface EvaluateDeclineJob {
  participantId: string;
}

/**
 * Register the decline-detection worker. On each `evaluate-decline` job it reads
 * the participant's baselines + valid monitoring sessions from Postgres, calls
 * the Python analytics service to run RCI/slope + the confirmation rule, and — if
 * a decline is confirmed — persists a decline_event (longitudinal-data-model §7-8).
 *
 * This is the consumer side of the queue: nothing here runs on the user's request
 * path. The handoff that a decline_event may trigger is consent-gated elsewhere (§5).
 */
export function registerDeclineWorker(
  queue: JobQueue,
  repo: MonitoringRepo,
  analytics: AnalyticsClient,
): Promise<void> {
  return queue.work<EvaluateDeclineJob>(EVALUATE_DECLINE, async ({ participantId }) => {
    const [ageBand, baselines, sessions] = await Promise.all([
      repo.getParticipantAgeBand(participantId),
      repo.getBaselines(participantId),
      repo.getValidMonitoringSessions(participantId),
    ]);

    // No baseline yet -> nothing to compare against (still in burn-in). Skip.
    if (baselines.length === 0) return;

    const decline = await analytics.evaluate({
      age_band: ageBand ?? "unknown",
      baselines: baselines.map((b) => ({
        task: b.task,
        mean: b.mean,
        sd: b.sd,
        n_sessions: b.nSessions,
      })),
      monitoring_sessions: sessions.map((s) => ({
        session_id: s.sessionId,
        sequence_index: s.sequenceIndex,
        elapsed_days: s.elapsedDays,
        task_results: s.taskResults.map((t) => ({ task: t.task, raw_score: t.rawScore })),
      })),
    });

    if (!decline) return;

    await repo.createDeclineEvent({
      participantId,
      method: decline.method,
      compositeZ: decline.composite_z,
      confirmingSessions: decline.confirming_sessions,
      routedTier: decline.routed_tier,
    });
  });
}
