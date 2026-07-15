import { getPrognosisConfig, type PrognosisConfig } from "@dp/config";

/**
 * Prognostic MONITORING-RISK stratifier — the universal/longitudinal layer, NOT the cross-sectional
 * screening tier. For a person who screens NORMAL now, it answers "how closely should we monitor?" and
 * returns a RELATIVE stratum (low / typical / elevated) — never an absolute probability, never a diagnosis.
 * It is CLINICIAN-ONLY (rides in the firewalled result) and drives only the re-screen cadence.
 *
 * Approach validated by the NACC longitudinal conversion analysis (a baseline screen stratifies future
 * conversion ~6x, held-out AUC 0.72; docs/nacc-mapping.md §9). The weights/thresholds are PLACEHOLDER —
 * their DIRECTION is NACC-informed (all baseline domains + age contribute, age strongest), but the exact
 * values are SHADOW pending clinical sign-off + calibration on our OWN population's outcomes (NACC's
 * enriched cohort does not transport its absolute rates). Missing domains are omitted (weight
 * redistributed), never imputed — like the fusion engine.
 */
export interface PrognosisInputs {
  /** Age-band risk term (from config.age_risk_by_band); always present. */
  ageRisk: number;
  /** Per-domain RISK z-scores (higher = worse), each optional — omit an un-administered domain, never impute. */
  memoryRisk?: number;
  fluencyRisk?: number;
  speedRisk?: number;
  executiveRisk?: number;
}
export type PrognosisStratum = "low" | "typical" | "elevated";
export interface Prognosis {
  /** RELATIVE monitoring-risk stratum — NEVER an absolute probability. Clinician-only; drives re-screen cadence. */
  stratum: PrognosisStratum;
  /** The weighted risk index behind the stratum (for the clinician/audit; not a probability, not shown to patients). */
  index: number;
  /** Which domains contributed (the rest weren't administered). */
  componentsUsed: string[];
}

export function computePrognosis(inputs: PrognosisInputs, config: PrognosisConfig = getPrognosisConfig()): Prognosis {
  const w = config.weights;
  const parts: Array<{ name: string; value: number; weight: number }> = [{ name: "age", value: inputs.ageRisk, weight: w.age }];
  if (inputs.memoryRisk != null) parts.push({ name: "memory", value: inputs.memoryRisk, weight: w.memory });
  if (inputs.fluencyRisk != null) parts.push({ name: "fluency", value: inputs.fluencyRisk, weight: w.fluency });
  if (inputs.speedRisk != null) parts.push({ name: "speed", value: inputs.speedRisk, weight: w.speed });
  if (inputs.executiveRisk != null) parts.push({ name: "executive", value: inputs.executiveRisk, weight: w.executive });
  const totalW = parts.reduce((s, p) => s + p.weight, 0) || 1;
  const index = parts.reduce((s, p) => s + p.value * p.weight, 0) / totalW; // weighted mean of available risk-z's
  const stratum: PrognosisStratum = index >= config.strata.elevated_at ? "elevated" : index >= config.strata.typical_at ? "typical" : "low";
  return { stratum, index: Math.round(index * 100) / 100, componentsUsed: parts.map((p) => p.name) };
}
