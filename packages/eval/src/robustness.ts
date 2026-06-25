import { DEFAULT_PARAMS, generateCohort, type CohortParams } from "./cohort.js";
import { summarizeCrossSectional } from "./run.js";
import { round } from "./metrics.js";

/**
 * Robustness is the part that makes the synthetic eval non-circular. We re-run the SAME engine
 * over cohorts whose generative reality violates the engine's assumptions, and report how the
 * operating point moves. A design that only looks good under its own assumptions is not robust.
 */
export interface ScenarioResult {
  key: string;
  label: string;
  description: string;
  observedPrevalence: number;
  aucStage1: number;
  clinicianSensitivity: number;
  clinicianSpecificity: number;
  clinicianPpv: number;
  missedCaseRate: number;
  clearedFraction: number;
}

interface Scenario {
  key: string;
  label: string;
  description: string;
  override: Partial<CohortParams>;
}

const SCENARIOS: Scenario[] = [
  {
    key: "baseline",
    label: "Baseline",
    description: "Conditionally independent signals, realistic base rate, true LRs ≠ assumed LRs.",
    override: {},
  },
  {
    key: "correlated",
    label: "Correlated signals",
    description: "Fused signals share a latent severity (violates the §2 independence assumption).",
    override: { correlation: 0.6 },
  },
  {
    key: "label_noise",
    label: "Reference-standard noise",
    description: "10% of ground-truth labels flipped (imperfect gold standard).",
    override: { labelNoise: 0.1 },
  },
  {
    key: "weak_test",
    label: "Weaker test than assumed",
    description: "True Mini-Cog sens 0.68 / spec 0.74 — well below the engine's assumed LR.",
    override: { cognitive: { sens: 0.68, spec: 0.74 } },
  },
  {
    key: "low_prev",
    label: "Half the base rate",
    description: "True prevalence halved — the harder, low-signal regime.",
    override: { truePrevalenceScale: 0.5 },
  },
  {
    key: "high_prev",
    label: "Double the base rate",
    description: "True prevalence doubled (an enriched / older population).",
    override: { truePrevalenceScale: 2 },
  },
];

export function runRobustness(base: CohortParams = DEFAULT_PARAMS): ScenarioResult[] {
  return SCENARIOS.map((s, i) => {
    // Vary the seed per scenario so results aren't an artifact of one draw.
    const params: CohortParams = { ...base, ...s.override, seed: base.seed + i * 1000 };
    const r = summarizeCrossSectional(generateCohort(params));
    return {
      key: s.key,
      label: s.label,
      description: s.description,
      observedPrevalence: r.observedPrevalence,
      aucStage1: r.aucStage1,
      clinicianSensitivity: r.clinicianReferral.sensitivity,
      clinicianSpecificity: r.clinicianReferral.specificity,
      clinicianPpv: r.clinicianReferral.ppv,
      missedCaseRate: r.missedCaseRate,
      clearedFraction: round(r.visitReduction.clearedFraction),
    };
  });
}
