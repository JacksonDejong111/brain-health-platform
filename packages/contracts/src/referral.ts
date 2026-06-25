/**
 * Clinician handoff acknowledgement (closes the referral loop). When a clinician reviews a
 * consented referral they acknowledge it; this is recorded so the portal can show the state,
 * and an audit `clinician_delivery` event is written separately (Brief constraint 10).
 * Written by the trusted service connection only.
 */
export interface ReferralStore {
  /**
   * Record a clinician's acknowledgement of a consented referral and mark that participant's
   * open decline events acknowledged. Returns how many decline events were flipped.
   */
  acknowledge(
    participantId: string,
    clinicianId: string,
    note?: string,
  ): Promise<{ acknowledgedDeclines: number }>;
}
