/**
 * Passive conversational-speech capture (Spec Amendments v3 §3/§4). The chatbot dialogue
 * is a consented language sample; the analytics service produces a down-weighted
 * LR_speech (feeds §2 fusion) and features (feed the §4 within-person speech stream).
 * Transcript + features are HEALTH DATA behind the firewall.
 */
export type SpeechResult = "pos" | "neg";

export interface SpeechSampleInput {
  participantId: string;
  conversationId?: string;
  consented: boolean;
  /** Acoustic + linguistic features (here: linguistic + the classifier output). */
  features: unknown;
  speechZ?: number | null;
  qualityStatus: string; // valid | discarded | refused
}

export interface SpeechStore {
  insertSample(input: SpeechSampleInput): Promise<{ id: string }>;
  /** Latest VALID speech signal for fusion (§2), or null if none. */
  getLatestSpeechResult(participantId: string): Promise<SpeechResult | null>;
}

/** A consent record as the owner sees it (the employee's own view via /me/consents). */
export interface ConsentRecord {
  scope: string;
  /** The explicit recipient for a directed consent (e.g. a clinician id), if any. */
  recipient: string | null;
  consentText: string;
  /** The version of the consent wording the person agreed to (from /packages/config). */
  consentVersion: string | null;
  grantedAt: string;
  revokedAt: string | null;
}

/**
 * Consent is first-class data (Brief constraint 10). Passive speech analysis requires an
 * explicit, unrevoked consent record for the `passive_speech` scope; sharing with a
 * clinician requires an explicit, unrevoked `clinician_share` consent naming that clinician
 * (the firewall's RLS keys clinician access off it).
 */
export interface ConsentStore {
  /** `recipient` directs the consent at a specific endpoint (e.g. a clinician id); `version`
   *  is the consent-copy version the person agreed to (stored for the audit trail). */
  recordConsent(
    participantId: string,
    scope: string,
    consentText: string,
    recipient?: string,
    version?: string,
  ): Promise<void>;
  hasConsent(participantId: string, scope: string): Promise<boolean>;
  /** Revoke matching unrevoked consents. When `recipient` is given, only those named it. Returns the count revoked. */
  revokeConsent(participantId: string, scope: string, recipient?: string): Promise<number>;
  /** The participant's own consent records (most recent first). */
  listConsents(participantId: string): Promise<ConsentRecord[]>;
}
