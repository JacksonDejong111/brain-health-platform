import type { SafetyFlag, SafetyFlagStore } from "@dp/contracts";
import type { DbClient } from "./client.js";

/**
 * Persistence for fired safety flags (Safety-Interrupt spec §5). Firewalled health data,
 * written by the trusted service connection. Deduped to one row per (participant, category)
 * via the unique index — a category persists once and re-disclosure doesn't duplicate it.
 */
export class PgSafetyFlagRepo implements SafetyFlagStore {
  constructor(private readonly db: DbClient) {}

  async record(participantId: string, flags: SafetyFlag[], conversationId?: string): Promise<void> {
    for (const f of flags) {
      await this.db.query(
        `insert into safety_flags (participant_id, category, source, stop_intake, conversation_id)
           values ($1, $2, $3, $4, $5)
         on conflict (participant_id, category) do nothing`,
        [participantId, f.category, f.source, f.stopIntake, conversationId ?? null],
      );
    }
  }

  async listForParticipant(participantId: string): Promise<SafetyFlag[]> {
    const res = await this.db.query<{ category: string; source: string; stop_intake: boolean }>(
      `select category, source, stop_intake from safety_flags where participant_id = $1`,
      [participantId],
    );
    return res.rows.map((r) => ({
      category: r.category as SafetyFlag["category"],
      source: r.source as SafetyFlag["source"],
      stopIntake: r.stop_intake,
    }));
  }
}
