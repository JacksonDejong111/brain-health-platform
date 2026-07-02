import { getScoringConfig, type ScoringConfig } from "@dp/config";
import type { Intake, Target } from "@dp/contracts";
import { computeConfirmatory, computePostTest, computePreTest } from "./scoring.js";

/**
 * Signal trace — a transparent, plain-language account of HOW the person's answers moved the
 * probability: the age-group baseline, each risk factor's multiplier, the pre-test probability,
 * each fused test signal's likelihood ratio, and the final probability + routing zone. This is
 * the "proof that it tracks important data from someone's responses" surface. It is explanatory,
 * NOT a diagnosis, and it never sets the tier — it just shows the deterministic engine's work.
 * (Explanatory PoC copy — not the safety-reviewed result strings.)
 */

// Plain-language labels for the risk-factor codes. Unknown codes fall back to the raw code.
const FACTOR_LABELS: Record<string, string> = {
  scd_mild: "You noticed mild memory changes",
  scd_definite: "You're definitely concerned about your memory",
  inf_concern: "Someone close to you has noticed changes",
  func_one: "Some new difficulty with an everyday task",
  func_multi: "New difficulty across several everyday tasks",
  famhx_yes: "Family history of dementia",
  hearing_untreated: "Untreated hearing difficulty",
  hypertension: "High blood pressure",
  diabetes: "Diabetes",
  cardiometabolic: "Heart and metabolic risk factors",
};

const SIGNAL_LABELS: Record<string, string> = {
  cognitive: "Thinking-task result",
  speech: "Speech/language signal",
  eye_tracking: "Eye-tracking signal",
  memory_pattern: "Memory pattern (recall vs recognition)",
  clock: "Clock-drawing task",
  processing_speed: "Processing-speed task",
  profile: "Consistent cross-domain pattern",
  confirmatory: "Confirmatory test",
};

const pct = (p: number): number => Math.round(p * 1000) / 10;
const mult = (config: ScoringConfig, code: string): number => config.multipliers[code as keyof typeof config.multipliers] ?? 1.0;

export interface TraceFactor {
  code: string;
  label: string;
  multiplier: number;
}

/** Per-factor multiplier breakdown, mirroring computeMultiplier (cardiometabolic as one capped group). */
export function explainMultiplier(config: ScoringConfig, intake: Intake): TraceFactor[] {
  const parts: { code: string; multiplier: number }[] = [];
  if (intake.scd !== "scd_none") parts.push({ code: intake.scd, multiplier: mult(config, intake.scd) });
  if (intake.informant === "inf_concern") parts.push({ code: "inf_concern", multiplier: mult(config, "inf_concern") });
  if (intake.functional !== "func_none") parts.push({ code: intake.functional, multiplier: mult(config, intake.functional) });
  if (intake.famhx === "famhx_yes") parts.push({ code: "famhx_yes", multiplier: mult(config, "famhx_yes") });
  if (intake.hearing === "hearing_untreated") parts.push({ code: "hearing_untreated", multiplier: mult(config, "hearing_untreated") });
  if (intake.cardiometabolic.length) {
    let cardio = 1;
    for (const code of intake.cardiometabolic) cardio *= mult(config, code);
    cardio = Math.min(cardio, config.multipliers.cardiometabolic_cap);
    parts.push({ code: "cardiometabolic", multiplier: cardio });
  }
  return parts.map((p) => ({ ...p, multiplier: Math.round(p.multiplier * 100) / 100, label: FACTOR_LABELS[p.code] ?? p.code }));
}

export interface ScreeningTrace {
  ageBand: string;
  /** Age-group baseline likelihood, as a percentage. */
  baselinePercent: number;
  factors: TraceFactor[];
  /** The product of the factor multipliers ACTUALLY applied (after the overall cap). */
  appliedMultiplier: number;
  /** True when the raw product exceeded the cap, so the factors above overstate the real effect. */
  multiplierCapped: boolean;
  preTestPercent: number;
  /** Present once the cognitive test has run (incl. a confirmatory step when one was done). */
  signals?: { source: string; label: string; lr: number }[];
  postTestPercent?: number;
  zone?: string;
  tier?: number;
}

/** Build the trace for an intake, the post-test step, and (when done) the confirmatory step. */
export function explainScreening(
  intake: Intake,
  options: {
    testPositive?: boolean;
    confirmatoryPositive?: boolean;
    target?: Target;
    version?: string;
    // Multi-domain fusion features (brief v3) — mirrored through so the trace's signals + final
    // probability match the scorer's actual computePostTest call.
    memoryPattern?: "storage" | "retrieval";
    clock?: "pos" | "neg";
    speed?: "pos" | "neg";
    coherentProfile?: boolean;
  } = {},
): ScreeningTrace {
  const target = options.target ?? "dementia";
  const config = getScoringConfig(options.version);
  const pre = computePreTest(intake, { target, version: options.version });
  const baselineProb = pre.anchorOdds / (1 + pre.anchorOdds);
  const factors = explainMultiplier(config, intake);
  const rawProduct = factors.reduce((acc, f) => acc * f.multiplier, 1);

  const trace: ScreeningTrace = {
    ageBand: intake.ageBand ?? "below-55",
    baselinePercent: pct(baselineProb),
    factors,
    appliedMultiplier: Math.round(pre.appliedMultiplier * 100) / 100,
    multiplierCapped: rawProduct > pre.appliedMultiplier + 0.01,
    preTestPercent: pct(pre.preTestProb),
  };

  if (options.testPositive !== undefined) {
    const post = computePostTest(intake, options.testPositive, {
      target,
      version: options.version,
      memoryPattern: options.memoryPattern,
      clock: options.clock,
      speed: options.speed,
      coherentProfile: options.coherentProfile,
    });
    trace.signals = post.signals.map((s) => ({ source: s.source, label: SIGNAL_LABELS[s.source] ?? s.source, lr: Math.round(s.lr * 100) / 100 }));
    trace.postTestPercent = pct(post.postTestProb);
    trace.zone = post.zone;
    trace.tier = post.tier;

    // The confirmatory (stage-2) step — the only path to rule_in. Show it so the final % and
    // tier reconcile with the result (without it the trace stops at the stage-1 probability).
    if (options.confirmatoryPositive !== undefined) {
      const conf = computeConfirmatory(post, options.confirmatoryPositive, { version: options.version });
      trace.signals.push({ source: "confirmatory", label: "Confirmatory test", lr: Math.round(conf.confirmatoryLr * 100) / 100 });
      trace.postTestPercent = pct(conf.postTestProb);
      trace.zone = conf.zone;
      trace.tier = conf.tier;
    }
  }

  return trace;
}
