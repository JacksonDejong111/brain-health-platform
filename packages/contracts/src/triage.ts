import type { Tier } from "./codes.js";

/**
 * The deterministic triage decision — the typed contract between the scoring/routing
 * ENGINE and the (future) conversational LLM layer (Brief v2 constraints 2-4). The
 * engine produces this; the LLM phrases it conversationally but MUST NOT change its
 * meaning, set the tier, or withhold care. Treat the LLM as untrusted for any field here.
 */
export type TriageAction =
  | "divert_urgent" // a hard gate fired (e.g. sudden onset) — see a provider promptly
  | "gate_blocked" // screening not indicated / needs accommodation — guidance in gateMessage
  | "reassure_and_monitor" // Tier 0 / rule_out: worried-well — reassure + baseline + monitor
  | "primary_care_first_line" // Tier 1-2 / monitor: cheap first-line workup, defer expensive imaging
  | "confirm_second_stage" // stage-1 positive: administer a distinct confirmatory test before any clinician route
  | "fast_track_clinician"; // Tier 3 / rule_in (CONFIRMED): warrants prompt clinical evaluation

/** A diagnostic procedure the triage layer surfaces (from diagnostic_tiers config). */
export interface TriageProcedure {
  key: string;
  label: string;
  catches?: string[];
}

export interface TriageDecision {
  action: TriageAction;
  tier: Tier | null; // null for gate outcomes
  /** Safety-reviewed result strings (verbatim from copy spec) for scored tiers. */
  result: {
    heading: string;
    body: string;
    nextStep: string;
    appends: string[];
    footer: string;
  } | null;
  /** Gate copy for divert/blocked outcomes (verbatim from the eligibility gate). */
  gateMessage: string | null;
  /** Cheap, high-value first-line care to ACTIVELY encourage (never discouraged). */
  encourage: TriageProcedure[];
  /** Expensive diagnostics to defer for now ('not yet / monitor first') — empty when not deferring. */
  deferForNow: TriageProcedure[];
  deferralFraming: string | null;
  routeToClinician: boolean;
  monitor: boolean;
  /** Steadying line for an elevated result (Tier 2/3 only); null otherwise. */
  distressMicroCopy: string | null;
}
