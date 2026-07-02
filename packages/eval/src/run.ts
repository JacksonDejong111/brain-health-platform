import { getScoringConfig } from "@dp/config";
import { stage1Outcome } from "@dp/config";
import { computeConfirmatory, computePostTest } from "@dp/scoring";
import type { VirtualPerson } from "./cohort.js";
import { auc, confusion, rocPoints, round, type Confusion } from "./metrics.js";

/** Final routing of one person through the REAL two-stage engine. */
export interface Routed {
  trueCase: boolean;
  stage1Prob: number;
  finalProb: number;
  /** "rule_out" (Tier 0) | "monitor" (Tier 1) | "clinician" (Tier 3, rule_in confirmed) */
  destination: "rule_out" | "monitor" | "clinician";
  wentToStage2: boolean;
}

/**
 * Run the cohort through the actual engine functions the API uses — computePostTest (stage 1),
 * stage1Outcome (sensitive triage), and computeConfirmatory (the only path to a clinician). No
 * logic is re-implemented here; this is the real decision pipeline.
 */
export function route(people: VirtualPerson[]): Routed[] {
  const config = getScoringConfig();
  return people.map((p) => {
    const stage1 = computePostTest(p.intake, p.cognitivePositive, {
      ...(p.speech ? { speech: p.speech } : {}),
      ...(p.speed ? { speed: p.speed } : {}),
    });
    const outcome = stage1Outcome(stage1.postTestProb, config);

    if (outcome === "rule_out") {
      return { trueCase: p.trueCase, stage1Prob: stage1.postTestProb, finalProb: stage1.postTestProb, destination: "rule_out", wentToStage2: false };
    }
    if (outcome === "monitor") {
      return { trueCase: p.trueCase, stage1Prob: stage1.postTestProb, finalProb: stage1.postTestProb, destination: "monitor", wentToStage2: false };
    }
    // needs_confirmation → distinct, more-specific stage-2 test; rule_in is reachable only here.
    const conf = computeConfirmatory(stage1, p.confirmatoryPositive);
    return {
      trueCase: p.trueCase,
      stage1Prob: stage1.postTestProb,
      finalProb: conf.postTestProb,
      destination: conf.confirmed ? "clinician" : "monitor",
      wentToStage2: true,
    };
  });
}

export interface CrossSectionalReport {
  n: number;
  observedPrevalence: number;
  /** Discrimination of stage-1 probability vs the true label (base-rate-free). */
  aucStage1: number;
  roc: { fpr: number; tpr: number }[];
  /** "Routed to a clinician (rule_in)" treated as the positive call. */
  clinicianReferral: Confusion;
  /** "Not cleared" (monitor OR clinician) treated as the positive call — the sensitive net. */
  anyEscalation: Confusion;
  /** Safety-critical (spec §6): fraction of true cases that ended fully cleared (Tier 0). */
  missedCaseRate: number;
  funnel: {
    ruleOut: number;
    monitorDirect: number;
    needsConfirmation: number;
    confirmedClinician: number;
    confirmBackToMonitor: number;
  };
  /** The avoided-over-testing story, as cohort fractions. */
  visitReduction: {
    clearedFraction: number;
    sentToStage2Fraction: number;
    clinicianFraction: number;
  };
  /**
   * Processing-speed signal distribution in the synthetic world (the new domain, watched here). Shows
   * how often it fires among true cases vs controls and the empirical likelihood ratio that implies —
   * next to the engine's ASSUMED lr_speed, so a reviewer can see if the placeholder is in the ballpark.
   */
  speedSignal: {
    coverage: number;
    posRateCases: number;
    posRateControls: number;
    impliedLrPos: number;
    impliedLrNeg: number;
  } | null;
}

export function summarizeCrossSectional(people: VirtualPerson[]): CrossSectionalReport {
  const routed = route(people);
  const labels = routed.map((r) => r.trueCase);
  const scores = routed.map((r) => r.stage1Prob);

  const clinicianPred = routed.map((r) => r.destination === "clinician");
  const escalationPred = routed.map((r) => r.destination !== "rule_out");

  const cases = labels.filter(Boolean).length;
  const missed = routed.filter((r) => r.trueCase && r.destination === "rule_out").length;

  const ruleOut = routed.filter((r) => r.destination === "rule_out").length;
  const monitorDirect = routed.filter((r) => !r.wentToStage2 && r.destination === "monitor").length;
  const needsConfirmation = routed.filter((r) => r.wentToStage2).length;
  const confirmedClinician = routed.filter((r) => r.destination === "clinician").length;
  const confirmBackToMonitor = routed.filter((r) => r.wentToStage2 && r.destination === "monitor").length;

  const n = people.length;
  return {
    n,
    observedPrevalence: round(cases / n),
    aucStage1: round(auc(scores, labels)),
    roc: rocPoints(scores, labels, 40).map((p) => ({ fpr: round(p.fpr), tpr: round(p.tpr) })),
    clinicianReferral: roundConfusion(confusion(clinicianPred, labels)),
    anyEscalation: roundConfusion(confusion(escalationPred, labels)),
    missedCaseRate: round(cases === 0 ? 0 : missed / cases),
    funnel: { ruleOut, monitorDirect, needsConfirmation, confirmedClinician, confirmBackToMonitor },
    visitReduction: {
      clearedFraction: round(ruleOut / n),
      sentToStage2Fraction: round(needsConfirmation / n),
      clinicianFraction: round(confirmedClinician / n),
    },
    speedSignal: speedDistribution(people),
  };
}

/** Empirical processing-speed distribution + implied LR in the synthetic cohort (null if not administered). */
function speedDistribution(people: VirtualPerson[]): CrossSectionalReport["speedSignal"] {
  const done = people.filter((p) => p.speed !== undefined);
  if (done.length === 0) return null;
  const cases = done.filter((p) => p.trueCase);
  const controls = done.filter((p) => !p.trueCase);
  const posRate = (grp: VirtualPerson[]) => (grp.length === 0 ? 0 : grp.filter((p) => p.speed === "pos").length / grp.length);
  const pc = posRate(cases);
  const pk = posRate(controls);
  return {
    coverage: round(done.length / people.length),
    posRateCases: round(pc),
    posRateControls: round(pk),
    impliedLrPos: pk === 0 ? 0 : round(pc / pk, 2),
    impliedLrNeg: pk === 1 ? 0 : round((1 - pc) / (1 - pk), 2),
  };
}

function roundConfusion(c: Confusion): Confusion {
  return {
    ...c,
    prevalence: round(c.prevalence),
    sensitivity: round(c.sensitivity),
    specificity: round(c.specificity),
    ppv: round(c.ppv),
    npv: round(c.npv),
  };
}
