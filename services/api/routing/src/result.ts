import type { Tier } from "@dp/contracts";
import { getStrings, type TierCopy } from "./strings.js";

export interface RenderInput {
  tier: Tier;
  /** No informant available (inf_none). Attaches the reduced-confidence note on Tier 0/1. */
  lowConfidence: boolean;
  /** PHQ-2 positive. Attaches the low-mood note and routes to care regardless of tier. */
  moodFlag: boolean;
  locale?: string;
}

export interface RenderedResult {
  tier: Tier;
  heading: string;
  body: string;
  nextStep: string;
  /** Extra notes to render after the body, in order. */
  appends: string[];
  /** Universal footer shown on every tier. */
  footer: string;
  /** True until the copy has clinician sign-off — callers must gate launch on this. */
  requiresClinicianSignoff: boolean;
  signoffStatus: "pending" | "approved";
}

/**
 * Assemble the user-facing result for a routing tier (copy doc §5-6).
 *
 * Append rules:
 *  - No-informant note: Tier 0/1 only — the missing-confidence path (copy §5 +
 *    scoring spec §7 confidence flag). Higher tiers already route to a clinician.
 *  - Low-mood note: any tier when the PHQ-2 screen was positive. A positive mood
 *    screen routes to care regardless of the cognitive result (copy §2).
 *
 * The distress micro-copy is intentionally NOT included here — it is surfaced by
 * the client only when a user lingers on / retakes / reacts to a Tier 2/3 result
 * (copy §6). Use `distressMicroCopy()` for that.
 */
export function renderResult(input: RenderInput): RenderedResult {
  const strings = getStrings(input.locale);
  const copy: TierCopy = strings.tiers[String(input.tier) as "0" | "1" | "2" | "3"];

  const appends: string[] = [];
  if (input.moodFlag) appends.push(strings.appends.moodPositive);
  if (input.lowConfidence && (input.tier === 0 || input.tier === 1)) {
    appends.push(strings.appends.noInformant);
  }

  return {
    tier: input.tier,
    heading: copy.heading,
    body: copy.body,
    nextStep: copy.nextStep,
    appends,
    footer: strings.footer,
    requiresClinicianSignoff: strings.requiresClinicianSignoff,
    signoffStatus: strings.signoffStatus,
  };
}

/**
 * Steadying line for a user reacting to an elevated result (copy §6). Returns
 * null for Tier 0/1 — never a crisis-hotline dump for a screening result.
 */
export function distressMicroCopy(tier: Tier, locale = "en"): string | null {
  if (tier !== 2 && tier !== 3) return null;
  return getStrings(locale).appends.distress;
}

/** True when this tier's next step is a human clinician (Tier 2/3), or mood routed to care. */
export function routesToClinician(tier: Tier, moodFlag: boolean): boolean {
  return tier >= 2 || moodFlag;
}
