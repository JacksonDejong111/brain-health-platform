import { getInstrumentsConfig, type InstrumentDef, type InstrumentsConfig } from "@dp/config";

/**
 * Deterministic scoring for the real, freely-usable screening instruments (AD8, IQCODE, FAQ,
 * PHQ-2, PHQ-9, GPCOG). Config-driven and generic: each instrument declares a scoring method,
 * cutoff, direction, and a literature-seeded LR. The ENGINE scores; the LLM never does.
 *
 * NOT auto-fused into the Bayesian update: informant/functional overlap the pre-test prior, and
 * mood is a gate — these are exposed as standalone scored, LR-ready signals (for the calibration
 * dataset, the clinician handoff, and the signal trace) pending the double-count/licensing resolution.
 */
export interface InstrumentResult {
  score: number;
  positive: boolean;
  lr: number;
  /** Severity band label (PHQ-9). */
  interpretation?: string;
  /** PHQ-9 only: did the self-harm item register? (Routed via the safety layer, never bot-asked.) */
  selfHarm?: boolean;
}

function computeScore(def: InstrumentDef, responses: number[]): number {
  switch (def.score_method) {
    case "count_yes":
      return responses.reduce((n, v) => n + (v ? 1 : 0), 0);
    case "sum":
    case "sum_points":
      return responses.reduce((s, v) => s + (Number.isFinite(v) ? v : 0), 0);
    case "mean": {
      const valid = responses.filter((v) => Number.isFinite(v));
      return valid.length ? valid.reduce((s, v) => s + v, 0) / valid.length : 0;
    }
  }
}

function isPositive(def: InstrumentDef, score: number): boolean {
  if (def.positive_when === "at_or_above") return score >= def.cutoff;
  if (def.positive_when === "at_or_below") return score <= def.cutoff;
  return score < def.cutoff; // "below"
}

/** Score any configured instrument from raw item responses (booleans pre-mapped to 0/1). */
export function scoreInstrument(
  name: string,
  responses: number[],
  config: InstrumentsConfig = getInstrumentsConfig(),
): InstrumentResult {
  const def = config.instruments[name];
  if (!def) throw new Error(`Unknown instrument: ${name}`);
  const score = computeScore(def, responses);
  const positive = isPositive(def, score);
  const result: InstrumentResult = { score, positive, lr: positive ? def.lr.pos : def.lr.neg };
  if (def.severity) {
    const band = [...def.severity].reverse().find((b) => score >= b.min);
    if (band) result.interpretation = band.label;
  }
  if (def.self_harm_item_index !== undefined) {
    const v = responses[def.self_harm_item_index];
    result.selfHarm = typeof v === "number" && v > 0;
  }
  return result;
}

// Named, typed wrappers (also keep call-site clarity).
export const scoreAD8 = (items: boolean[], config?: InstrumentsConfig): InstrumentResult =>
  scoreInstrument("ad8", items.map((b) => (b ? 1 : 0)), config);
export const scoreFAQ = (items: number[], config?: InstrumentsConfig): InstrumentResult =>
  scoreInstrument("faq", items, config);
export const scoreIQCODE = (items: number[], config?: InstrumentsConfig): InstrumentResult =>
  scoreInstrument("iqcode", items, config);
export const scorePHQ2 = (items: number[], config?: InstrumentsConfig): InstrumentResult =>
  scoreInstrument("phq2", items, config);
export const scorePHQ9 = (items: number[], config?: InstrumentsConfig): InstrumentResult =>
  scoreInstrument("phq9", items, config);
export const scoreGPCOG = (items: number[], config?: InstrumentsConfig): InstrumentResult =>
  scoreInstrument("gpcog", items, config);
