import type { AgeBand, Target, Test, Tier } from "./codes.js";
import type { Intake } from "./types.js";

/** Age band as persisted; 'below-55' marks the §3 exception case (anchored at the floor). */
export type PersistedAgeBand = AgeBand | "below-55";

/** Inputs needed to open a screening record (the synchronous Part-1 result). */
export interface ScreeningCreate {
  intake: Intake;
  target: Target;
  test: Test;
  pretestProb: number;
  lowConfidence: boolean;
  moodFlag: boolean;
  informantPresent: boolean;
  ageBand: PersistedAgeBand;
  educationYears: number | null;
  configVersion: string;
  /** Tenant (employer) this participant belongs to — from the verified principal. */
  tenantId: string;
  /** The employee's auth identity — RLS owner key. Null only for legacy/anonymous flows. */
  authUserId: string | null;
}

/** The cognitive-test outcome and the resulting routing (written once the test is in). */
export interface ScreeningResultUpdate {
  testPositive: boolean;
  posttestProb: number;
  tier: Tier;
}

export type ScreeningStatus = "awaiting_test" | "scored";

/** A persisted screening record, as read back from the store. */
export interface ScreeningRecord {
  id: string;
  participantId: string;
  intake: Intake;
  target: Target;
  test: Test;
  pretestProb: number;
  testPositive: boolean | null;
  posttestProb: number | null;
  tier: Tier | null;
  lowConfidence: boolean;
  moodFlag: boolean;
  status: ScreeningStatus;
}

/**
 * The persistence boundary the API depends on (system-arch §3 Datastore).
 * Async so the in-memory and Postgres implementations are interchangeable.
 */
export interface ScreeningStore {
  create(input: ScreeningCreate): Promise<ScreeningRecord>;
  get(id: string): Promise<ScreeningRecord | undefined>;
  recordResult(id: string, update: ScreeningResultUpdate): Promise<ScreeningRecord | undefined>;
}
