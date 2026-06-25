import { randomUUID } from "node:crypto";
import type {
  ScreeningCreate,
  ScreeningRecord,
  ScreeningResultUpdate,
  ScreeningStore,
} from "@dp/contracts";

/**
 * Ephemeral in-process screening store. A deliberate stand-in for the
 * system-of-record datastore boundary (system-arch §3: Supabase/Postgres with
 * RLS + audit log). It holds PHI and MUST be replaced with @dp/db's
 * PgScreeningStore before any real data — nothing here is persisted,
 * access-controlled, encrypted, or audited. Useful for fast tests and local dev.
 */
export class InMemoryScreeningStore implements ScreeningStore {
  private records = new Map<string, ScreeningRecord>();

  async create(input: ScreeningCreate): Promise<ScreeningRecord> {
    const record: ScreeningRecord = {
      id: randomUUID(),
      participantId: randomUUID(),
      intake: input.intake,
      target: input.target,
      test: input.test,
      pretestProb: input.pretestProb,
      testPositive: null,
      posttestProb: null,
      tier: null,
      lowConfidence: input.lowConfidence,
      moodFlag: input.moodFlag,
      status: "awaiting_test",
    };
    this.records.set(record.id, record);
    return record;
  }

  async get(id: string): Promise<ScreeningRecord | undefined> {
    return this.records.get(id);
  }

  async recordResult(
    id: string,
    update: ScreeningResultUpdate,
  ): Promise<ScreeningRecord | undefined> {
    const record = this.records.get(id);
    if (!record) return undefined;
    record.testPositive = update.testPositive;
    record.posttestProb = update.posttestProb;
    record.tier = update.tier;
    record.status = "scored";
    return record;
  }
}
