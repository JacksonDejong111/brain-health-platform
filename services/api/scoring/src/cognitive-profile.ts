import { getCognitiveProfileConfig, type CognitiveProfileConfig } from "@dp/config";

/**
 * CLINICIAN-ONLY cognitive-profile read — a description of WHERE the impairment falls (the profile SHAPE),
 * NOT a diagnosis, subtype determination, or stage (Brief constraints 2 + 5). It rides in the firewalled
 * screening result (the patient never sees it) and is offered as decision support to inform the clinician's
 * differential. Emitted only when there is impairment to characterize.
 *
 * Motivated + validated by the NACC UDS4 subtype-separability analysis (docs/nacc-mapping.md §11): the domain
 * profile separated Alzheimer-type from non-Alzheimer dementia BEYOND severity (held-out AUC ~0.71-0.84 by
 * contrast — shape, not just how-bad), and the pattern was clinically coherent. The deployed read is a
 * TRANSPARENT weighted contrast of the domain impairment z-scores (amnestic markers vs dysexecutive markers) —
 * NOT the NACC-fitted logistic — deliberately a coarse two-way LEAN capped at low/moderate confidence, never a
 * confident 4-way subtype. Every threshold is PLACEHOLDER pending clinical sign-off + own-data calibration.
 *
 * Inputs are oriented IMPAIRMENT z-scores (higher = worse). Omit an un-administered / uninterpretable domain
 * (never impute) — the same missing-data discipline as the fusion engine and the prognosis stratifier.
 */
export interface CognitiveProfileInputs {
  memory?: number;
  naming?: number;
  fluency?: number;
  speed?: number;
  executive?: number;
}

export type ProfilePole = "amnestic" | "dysexecutive" | "nonspecific";
export type ProfileSeverity = "within" | "mild" | "marked";
export type ProfileLeanLabel = "amnestic" | "dysexecutive" | "indeterminate";
export type ProfileConfidence = "low" | "moderate";

export interface CognitiveProfileDomain {
  key: string;
  /** Oriented impairment z (higher = worse), rounded for display. */
  z: number;
  severity: ProfileSeverity;
  pole: ProfilePole;
}

export interface CognitiveProfileLean {
  /** mean(amnestic z) - mean(dysexecutive z); positive = leans amnestic. */
  score: number;
  /** Track position 0..1: 0 = fully amnestic (left), 1 = fully dysexecutive (right). */
  position: number;
  label: ProfileLeanLabel;
  confidence: ProfileConfidence;
  amnesticMean: number;
  dysexecutiveMean: number;
}

export interface CognitiveProfile {
  domains: CognitiveProfileDomain[];
  /** The two-way lean, or null when a pole has no administered domain (never a bogus lean). */
  lean: CognitiveProfileLean | null;
}

const round = (x: number): number => Math.round(x * 100) / 100;
const clamp = (x: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, x));

function poleOf(key: string, config: CognitiveProfileConfig): ProfilePole {
  if (config.poles.amnestic.includes(key)) return "amnestic";
  if (config.poles.dysexecutive.includes(key)) return "dysexecutive";
  return "nonspecific";
}

function severityOf(z: number, config: CognitiveProfileConfig): ProfileSeverity {
  if (z >= config.severity.marked_z_at_least) return "marked";
  if (z >= config.severity.mild_z_at_least) return "mild";
  return "within";
}

/**
 * Build the clinician-facing cognitive-profile read from the per-domain impairment z-scores. Pure + config-
 * driven. Returns the administered domains (in config order) with severity + pole, and the two-way lean
 * (null when either pole has no data). The caller decides WHEN to compute it (only for impaired screens).
 */
export function computeCognitiveProfile(
  inputs: CognitiveProfileInputs,
  config: CognitiveProfileConfig = getCognitiveProfileConfig(),
): CognitiveProfile {
  const domains: CognitiveProfileDomain[] = [];
  for (const key of config.domain_order) {
    const z = inputs[key as keyof CognitiveProfileInputs];
    if (z == null) continue; // un-administered / uninterpretable -> omit, never impute
    domains.push({ key, z: round(z), severity: severityOf(z, config), pole: poleOf(key, config) });
  }

  const amn = domains.filter((d) => d.pole === "amnestic").map((d) => d.z);
  const dys = domains.filter((d) => d.pole === "dysexecutive").map((d) => d.z);
  let lean: CognitiveProfileLean | null = null;
  if (amn.length > 0 && dys.length > 0) {
    const amnesticMean = amn.reduce((a, b) => a + b, 0) / amn.length;
    const dysexecutiveMean = dys.reduce((a, b) => a + b, 0) / dys.length;
    const score = amnesticMean - dysexecutiveMean; // >0 = leans amnestic
    // Map to the track: leans amnestic -> left (toward 0); leans dysexecutive -> right (toward 1).
    const position = clamp(0.5 - score / (2 * config.lean.scale), 0, 1);
    const label: ProfileLeanLabel =
      score >= config.lean.label_threshold ? "amnestic" : score <= -config.lean.label_threshold ? "dysexecutive" : "indeterminate";
    // Confidence is deliberately capped: 'moderate' only when the contrast is clear AND enough domains are
    // present; otherwise 'low'. Never 'high' — the analysis showed this is a coarse two-way lean at best.
    const confidence: ProfileConfidence =
      Math.abs(score) >= config.lean.confident_at && domains.length >= config.lean.min_domains_for_moderate ? "moderate" : "low";
    lean = { score: round(score), position: round(position), label, confidence, amnesticMean: round(amnesticMean), dysexecutiveMean: round(dysexecutiveMean) };
  }

  return { domains, lean };
}
