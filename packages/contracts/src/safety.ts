/**
 * Safety-Interrupt Layer (Safety-Interrupt spec). A SENSITIVITY-first red-flag detector that
 * runs in parallel to the intake and interrupts the script when a user discloses something
 * with immediate safety implications. This is the deliberate INVERSE of the specificity-first
 * screening engine and MUST NOT share its calibration.
 *
 * It routes, never diagnoses; it interrupts the script; and a fired flag PERSISTS into the
 * final disclosure + clinician handoff (the v1 failure was a disclosure that silently vanished).
 *
 * NOTE on the "LLM is not the decision engine" rule: that governs the risk-TIER classification,
 * which stays deterministic. Safety detection is the explicit exception where high LLM recall is
 * wanted — but it is backstopped by a deterministic pattern net so the most severe category
 * (self-harm) never depends on the LLM alone.
 */

/**
 * Categories in descending urgency. A overrides everything; A+B stop the intake; C/D surface a
 * card but continue. The LOWER-TIER categories (dependent_care, substance_medication) are
 * RECORD-ONLY (spec §2): detected and carried into the clinician handoff, but they never
 * interrupt and never show the user a card — keeping the interrupting set tight (A-D).
 */
export type SafetyCategory =
  | "self_harm"
  | "acute_neuro"
  | "rapid_onset"
  | "operating_safety"
  | "mood_distress"
  | "dependent_care"
  | "substance_medication";

export type SafetySource = "deterministic" | "llm";

export interface SafetyFlag {
  category: SafetyCategory;
  source: SafetySource;
  /** Whether this category stops the intake (categories A/B). From config (stop_intake_on). */
  stopIntake: boolean;
  /** The pattern key that matched (deterministic) — for audit/debug. NEVER raw method content. */
  matched?: string;
}

/** A localized crisis/safety resource (from the versioned, clinically-reviewed resource table). */
export interface CrisisResource {
  label: string;
  contact: string;
  note?: string;
}

/**
 * The graded response for the highest-priority fired category. All copy is PLACEHOLDER pending
 * clinician + crisis-specialist review (release blocker).
 */
export interface SafetyResponse {
  category: SafetyCategory;
  message: string;
  resources: CrisisResource[];
  stopIntake: boolean;
}

/**
 * The safety assessment for a turn. `flags` is the union over the whole conversation so far
 * (recomputed each turn from the transcript → a fired flag can never be silently dropped).
 * When `stopIntake` is true the conversation pivots from screening to routing-to-help.
 */
export interface SafetyAssessment {
  flags: SafetyFlag[];
  stopIntake: boolean;
  /** Graded response for the highest-priority fired category, or null when no flag fired. */
  response: SafetyResponse | null;
}

/**
 * Persistence for fired safety flags (spec §5). Firewalled health data, written by the trusted
 * service. Deduped to one row per (participant, category) so a category persists once. This is
 * what carries an LLM-detected (or cross-session) flag into the disclosure + clinician handoff.
 */
export interface SafetyFlagStore {
  record(participantId: string, flags: SafetyFlag[], conversationId?: string): Promise<void>;
  /** The participant's persisted flags (for priorFlags on the next turn + the handoff). */
  listForParticipant(participantId: string): Promise<SafetyFlag[]>;
}
