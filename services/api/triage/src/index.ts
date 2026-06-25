import {
  getDiagnosticTiersConfig,
  getTriageRulesConfig,
  type DiagnosticProcedure,
} from "@dp/config";
import type { GateResult, Tier, TriageDecision, TriageProcedure } from "@dp/contracts";
import { distressMicroCopy, renderResult } from "@dp/routing";

export interface DecideTriageInput {
  /** A failed eligibility gate (divert/blocked). When present, it wins regardless of tier. */
  gate?: GateResult | null;
  /** Routing tier from the deterministic engine (required when no gate fired). */
  tier?: Tier;
  /**
   * Stage-1 positive in two-stage sequential screening: a distinct confirmatory test must
   * run before any clinician route. When set, the decision is `confirm_second_stage` and
   * never `fast_track_clinician` — stage 1 alone can't route to a clinician.
   */
  needsConfirmation?: boolean;
  lowConfidence: boolean;
  moodFlag: boolean;
  locale?: string;
}

/**
 * Compose the deterministic triage decision (Brief v2 §"conversational triage layer").
 *
 * This is pure, config-driven, and LLM-free: the routing tier is decided upstream by the
 * scoring engine; here we map (tier, gate, mood) -> a triage ACTION + the cheap-vs-expensive
 * diagnostic guidance, reading the rules and the procedure lists from versioned config. The
 * LLM later phrases this; it never produces it.
 *
 * Safety invariants baked in:
 *  - Cheap, high-value first-line care is encouraged for anyone with genuine signal (tier >= 1).
 *  - Expensive diagnostics are only ever DEFERRED ('not yet / monitor first'), never withheld,
 *    and only for low-risk users; at Tier 3 nothing is deferred (the clinician adjudicates).
 *  - Every scored decision continues monitoring OR routes to a clinician — never "no care."
 */
export function decideTriage(input: DecideTriageInput): TriageDecision {
  const rules = getTriageRulesConfig();
  const diagnostics = getDiagnosticTiersConfig();

  // --- Gate outcomes win over everything (the cognitive test would be invalid/unsafe). ---
  if (input.gate && input.gate.status !== "PASS") {
    const isDivert = input.gate.status === "DIVERT";
    return {
      action: (isDivert ? rules.gate_divert_action : rules.gate_block_action) as TriageDecision["action"],
      tier: null,
      result: null,
      gateMessage: input.gate.message ?? null,
      encourage: [],
      deferForNow: [],
      deferralFraming: null,
      // A sudden-onset divert routes to a provider promptly; a block (age floor / language /
      // sensory) guides via its own message rather than a clinician fast-track.
      routeToClinician: isDivert,
      monitor: false,
      distressMicroCopy: null,
    };
  }

  // Two-stage gate: a stage-1 positive routes to a distinct confirmatory test, NOT a
  // clinician. Only a positive stage-2 (computeConfirmatory → rule_in) yields fast_track.
  if (input.needsConfirmation) {
    return {
      action: "confirm_second_stage",
      tier: null,
      result: null,
      gateMessage: null,
      encourage: [],
      deferForNow: [],
      deferralFraming: null,
      routeToClinician: false,
      monitor: true,
      distressMicroCopy: null,
    };
  }

  if (input.tier === undefined) {
    throw new Error("decideTriage requires a tier when no gate fired");
  }
  const tier = input.tier;
  const rule = rules.by_tier[String(tier) as "0" | "1" | "2" | "3"];

  // Cheap first-line procedures to encourage (mood-positive adds a primary-care conversation,
  // since depression is a common treatable cause).
  const encourageKeys = new Set(rule.encourage);
  if (input.moodFlag) for (const k of rules.mood_flag_override.encourage_add) encourageKeys.add(k);
  const encourage = lookup(diagnostics.cheap_first_line_always_encourage, [...encourageKeys]);

  const deferForNow = rule.defer_expensive ? toProcedures(diagnostics.expensive_defer_for_low_risk) : [];

  const rendered = renderResult({ tier, lowConfidence: input.lowConfidence, moodFlag: input.moodFlag, locale: input.locale });

  return {
    action: rule.action as TriageDecision["action"],
    tier,
    result: {
      heading: rendered.heading,
      body: rendered.body,
      nextStep: rendered.nextStep,
      appends: rendered.appends,
      footer: rendered.footer,
    },
    gateMessage: null,
    encourage,
    deferForNow,
    deferralFraming: rule.defer_expensive ? diagnostics.deferral_framing : null,
    routeToClinician: rule.route_to_clinician || (input.moodFlag && rules.mood_flag_override.route_to_clinician),
    monitor: rule.monitor,
    distressMicroCopy: distressMicroCopy(tier, input.locale),
  };
}

function lookup(all: DiagnosticProcedure[], keys: string[]): TriageProcedure[] {
  const byKey = new Map(all.map((p) => [p.key, p]));
  return keys.map((k) => byKey.get(k)).filter((p): p is DiagnosticProcedure => Boolean(p));
}

function toProcedures(all: DiagnosticProcedure[]): TriageProcedure[] {
  return all.map((p) => ({ key: p.key, label: p.label, ...(p.catches ? { catches: p.catches } : {}) }));
}
