import type { Tier } from "./codes.js";

/** A scored task within a monitoring session (longitudinal-data-model §3 task_results). */
export interface TaskScore {
  task: string;
  rawScore: number;
  maxScore: number;
}

/** Inbound monitoring session to persist (one administration sitting). */
export interface MonitoringSessionInput {
  sequenceIndex: number;
  phase: "burnin" | "monitoring";
  qualityStatus: "pending" | "valid" | "discarded";
  device?: string;
  startedAt: string; // ISO timestamp
  taskResults: TaskScore[];
}

/** An established per-task baseline (longitudinal-data-model §3 baselines). */
export interface BaselineRow {
  task: string;
  mean: number;
  sd: number;
  nSessions: number;
}

/** A valid monitoring session as read back for the detection engine. */
export interface MonitoringSessionRecord {
  sessionId: string;
  sequenceIndex: number;
  phase: string;
  qualityStatus: string;
  /** Days since the participant's earliest session — the slope x-axis. */
  elapsedDays: number;
  taskResults: Array<{ task: string; rawScore: number }>;
}

/** A confirmed decline detection to persist (longitudinal-data-model §3 decline_events). */
export interface DeclineEventInput {
  participantId: string;
  method: "rci" | "slope" | "both";
  compositeZ: number;
  confirmingSessions: string[];
  routedTier: Tier | null;
}

/** The persistence boundary for the monitoring/analytics side. */
export interface MonitoringStore {
  insertSession(participantId: string, input: MonitoringSessionInput): Promise<{ sessionId: string }>;
  upsertBaseline(participantId: string, baseline: BaselineRow): Promise<void>;
  getBaselines(participantId: string): Promise<BaselineRow[]>;
  getValidMonitoringSessions(participantId: string): Promise<MonitoringSessionRecord[]>;
  createDeclineEvent(input: DeclineEventInput): Promise<{ id: string }>;
}
