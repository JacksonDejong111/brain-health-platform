import type { ReferralStore } from "@dp/contracts";
import type { DbClient } from "./client.js";

/**
 * Referral acknowledgement writes (clinician handoff loop). Uses the trusted service
 * connection — `referral_acknowledgements` has no INSERT grant for any app role, so the
 * clinician never writes it directly. The route verifies the clinician may SEE the
 * participant (RLS) before calling this.
 */
export class PgReferralRepo implements ReferralStore {
  constructor(private readonly db: DbClient) {}

  async acknowledge(
    participantId: string,
    clinicianId: string,
    note?: string,
  ): Promise<{ acknowledgedDeclines: number }> {
    await this.db.query(
      `insert into referral_acknowledgements (participant_id, clinician_id, note)
         values ($1, $2, $3)`,
      [participantId, clinicianId, note ?? null],
    );
    // Mark this participant's open decline events acknowledged (clinician has now seen them).
    const flipped = await this.db.query<{ id: string }>(
      `update decline_events set status = 'acknowledged'
        where participant_id = $1 and status <> 'acknowledged'
        returning id`,
      [participantId],
    );
    return { acknowledgedDeclines: flipped.rows.length };
  }
}
