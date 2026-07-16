/**
 * NACC UDS4 DECISION-CURVE / NET-BENEFIT analysis — does routing by the model actually do more good than
 * harm, and beat "work up everyone" and "work up no one"? That is the product's whole thesis: spare the
 * low-risk worried-well from expensive, escalatable diagnostics (MRI/PET/LP/specialist) without missing the
 * genuinely concerning. Decision-curve analysis (Vickers & Elkin 2006) is the standard way to prove it.
 *
 * The transport trick: sensitivity + specificity are properties of the CLASSIFIER and transport from NACC;
 * net benefit depends on PREVALENCE, which does NOT (NACC is memory-clinic enriched). So we read sens/spec
 * off NACC and compute net benefit ANALYTICALLY at a target COMMUNITY prevalence — never NACC's own rate.
 * Predicted risk is the real engine's output, recalibrated (slope from §12 + re-anchored to the community
 * prevalence) so a threshold probability p_t means what it says.
 *
 *   NB(p_t) = sens·π − (1−spec)·(1−π)·[p_t/(1−p_t)]          (model)
 *   NB_all  = π − (1−π)·[p_t/(1−p_t)]                         (work up everyone)
 *   NB_none = 0                                               (work up no one)
 * where p_t = the risk at which a clinician would opt for the expensive workup (the harm:benefit odds).
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * The community prevalence π is a PARAMETER (the gated screening population's rate is uncertain) — a small range
 * is reported. SHADOW analysis, never applied.
 *
 *   npm run netbenefit:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, fitLogistic, sigmoid, round } from "./nacc-stats.js";
import { naccRowToCalibrationSample, naccNeededColumns } from "./nacc-sample.js";
import { computePostTest } from "@dp/scoring";
import type { AgeBand, Intake } from "@dp/contracts";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-netbenefit.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run netbenefit:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const AGE_VAR = "NACCAGE";
const neededCols = new Set<string>([...naccNeededColumns(), AGE_VAR]);

// Community prevalences to evaluate (the GATED screening population — older / family history / genuine
// concern — sits above the general-community rate; exact value uncertain, so report a range). Base case first.
const COMMUNITY_PREVALENCES = [0.15, 0.08, 0.25];
// Threshold probabilities p_t: the risk at which a clinician would opt for the EXPENSIVE workup.
const THRESHOLDS = [0.05, 0.075, 0.1, 0.125, 0.15, 0.2, 0.25, 0.3, 0.4];

function ageBandFromAge(age: number): AgeBand | null {
  if (age < 55) return null;
  if (age < 60) return "55-59";
  if (age < 65) return "60-64";
  if (age < 70) return "65-69";
  if (age < 75) return "70-74";
  if (age < 80) return "75-79";
  if (age < 85) return "80-84";
  return "85+";
}
const NEUTRAL: Omit<Intake, "ageBand"> = {
  scd: "scd_none", informant: "inf_low", functional: "func_none", famhx: "famhx_no",
  cardiometabolic: [], hearing: "hearing_ok", educationYears: null,
  acuteOnset: false, lowLanguageFluency: false, sensoryBlock: false, moodScreenPositive: false,
};
const clampP = (p: number): number => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = (p: number): number => Math.log(p / (1 - p));
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

const started = Date.now();
try {
  // eslint-disable-next-line no-console
  console.error(`Streaming ${csvPath} …`);
  const { dataRows } = await streamNaccCsv(
    csvPath, neededCols,
    (row) => {
      const id = row[ID_VAR];
      if (!id) return;
      const order = Number(row[VISIT_VAR] ?? 0);
      const prev = latestBySubject.get(id);
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row });
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  // Engine predicted risk per subject (as in §12: age prior × fused signals; executive excluded).
  const pts: Array<{ lp: number; y: number }> = [];
  for (const { row } of latestBySubject.values()) {
    const sample = naccRowToCalibrationSample(row);
    if (!sample || !sample.signals.cognitive) continue;
    const age = naccNumericOrNull(row[AGE_VAR], []);
    const band = age === null ? null : ageBandFromAge(age);
    if (!band) continue;
    const testPositive = sample.signals.cognitive === "pos";
    const mp = sample.signals.memory_pattern;
    const p = computePostTest(
      { ...NEUTRAL, ageBand: band },
      testPositive,
      {
        memoryPattern: mp === "pos" ? "storage" : mp === "neg" ? "retrieval" : undefined,
        clock: sample.signals.clock as "pos" | "neg" | undefined,
        speed: sample.signals.speed as "pos" | "neg" | undefined,
        coherentProfile: testPositive && (sample.signals.clock === "pos" || sample.signals.speed === "pos"),
      },
    ).postTestProb;
    pts.push({ lp: logit(clampP(p)), y: sample.caseStatus ? 1 : 0 });
  }

  const N = pts.length;
  const ys = pts.map((x) => x.y);
  const nacPrev = mean(ys);
  const aucVal = auc(pts.map((x) => x.lp), ys);

  // Recalibrate on NACC: logit(y) = alpha + beta*logit(p_raw). (Same fit as §12 — slope corrects over-confidence.)
  const model = fitLogistic(pts.map((x) => [1, x.lp]), ys);
  const alphaNacc = model.beta[0]!, beta = model.beta[1]!;
  const nCases = ys.filter((y) => y === 1).length;
  const nControls = N - nCases;

  // For a target community prevalence, the recalibrated risk is expit(alpha_c + beta*lp) with
  // alpha_c = alpha_nacc + logit(pi_c) - logit(pi_nacc). A decision "risk >= p_t" is therefore a threshold on
  // lp: lp >= (logit(p_t) - alpha_c)/beta. sens/spec are read off NACC labels (they transport); net benefit
  // uses pi_c analytically.
  function operating(piC: number, pt: number): { sens: number; spec: number } {
    const alphaC = alphaNacc + logit(piC) - logit(nacPrev);
    const lpThresh = (logit(pt) - alphaC) / beta;
    let tp = 0, fp = 0;
    for (const x of pts) {
      if (x.lp >= lpThresh) { if (x.y === 1) tp++; else fp++; }
    }
    return { sens: tp / (nCases || 1), spec: 1 - fp / (nControls || 1) };
  }

  const curves = COMMUNITY_PREVALENCES.map((piC) => {
    const rows = THRESHOLDS.map((pt) => {
      const { sens, spec } = operating(piC, pt);
      const w = pt / (1 - pt);
      const nbModel = sens * piC - (1 - spec) * (1 - piC) * w;
      const nbAll = piC - (1 - piC) * w;
      const routed = piC * sens + (1 - piC) * (1 - spec); // fraction sent to expensive workup
      const ppv = routed > 0 ? (piC * sens) / routed : 0; // yield among those worked up
      const missedPer1000 = piC * (1 - sens) * 1000; // cases the routing missed
      const avoidableWorkupsPer100 = w > 0 ? Math.max(0, (nbModel - nbAll) / w) * 100 : 0; // vs work-up-everyone, same benefit
      return {
        thresholdProb: pt,
        sensitivity: round(sens, 3), specificity: round(spec, 3),
        netBenefitModel: round(nbModel, 4), netBenefitTreatAll: round(nbAll, 4),
        pctRoutedToWorkup: round(routed, 3), workupYieldPPV: round(ppv, 3), casesMissedPer1000: round(missedPer1000, 1),
        avoidableWorkupsPer100VsAll: round(avoidableWorkupsPer100, 1),
        modelIsBestStrategy: nbModel >= nbAll - 1e-9 && nbModel >= -1e-9,
      };
    });
    const useful = rows.filter((r) => r.modelIsBestStrategy).map((r) => r.thresholdProb);
    return { communityPrevalence: piC, usefulThresholdRange: useful.length ? [Math.min(...useful), Math.max(...useful)] : null, rows };
  });

  const out = {
    generatedFromRowCount: dataRows,
    subjectsSeen: latestBySubject.size,
    scored: N,
    naccPrevalence: round(nacPrev, 3),
    discriminationAuc: round(aucVal, 3),
    recalibration: { slope: round(beta, 3), interceptNacc: round(alphaNacc, 3), note: "risk recalibrated (slope from §12) + re-anchored to each community prevalence so a threshold probability p_t is meaningful." },
    method: "Decision-curve analysis (Vickers & Elkin 2006). sens/spec read off NACC (transport); net benefit computed analytically at a COMMUNITY prevalence (parameter). Positive net benefit vs treat-all/none = the model is the best routing strategy at that threshold.",
    curves,
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Answers the product thesis: does model-based routing beat work-up-everyone / work-up-no-one, and by how many avoided workups?",
      "sens/spec transport from NACC; PREVALENCE does not — community prevalence is a PARAMETER (the gated screening population's rate is uncertain), so a range is reported (base case 15%).",
      "'avoidableWorkupsPer100VsAll' = expensive workups spared per 100 screened vs working up everyone, at equal net benefit — the visit-reduction number, quantified. 'casesMissedPer1000' is the paired cost.",
      "Predicted risk uses the §12-recalibrated engine; the recalibration is itself a shadow placeholder, so absolute net-benefit values move with the final calibration + the chosen prevalence.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — DECISION-CURVE / NET-BENEFIT: does model-based routing avoid over-testing?  (SHADOW)");
  console.log("  ───────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Subjects scored: ${N.toLocaleString()}   AUC ${round(aucVal, 3).toFixed(3)}   recalibration slope ${round(beta, 3).toFixed(3)}`);
  const base = curves[0]!;
  console.log("");
  console.log(`  BASE CASE — community prevalence ${pct(base.communityPrevalence)} (the gated screening population):`);
  console.log(`    ${"p_t".padStart(5)}  ${"sens".padStart(5)} ${"spec".padStart(5)}  ${"NB(model)".padStart(9)} ${"NB(all)".padStart(8)}  ${"routed".padStart(6)} ${"yield".padStart(6)}  ${"avoided/100".padStart(11)} ${"missed/1000".padStart(11)}`);
  for (const r of base.rows) {
    console.log(
      `    ${pct(r.thresholdProb).padStart(5)}  ${r.sensitivity.toFixed(2).padStart(5)} ${r.specificity.toFixed(2).padStart(5)}  ` +
        `${r.netBenefitModel.toFixed(4).padStart(9)} ${r.netBenefitTreatAll.toFixed(4).padStart(8)}  ${pct(r.pctRoutedToWorkup).padStart(6)} ${pct(r.workupYieldPPV).padStart(6)}  ` +
        `${r.avoidableWorkupsPer100VsAll.toFixed(1).padStart(11)} ${r.casesMissedPer1000.toFixed(1).padStart(11)}  ${r.modelIsBestStrategy ? "✓best" : ""}`,
    );
  }
  console.log(`    -> model is the best strategy across p_t = ${base.usefulThresholdRange ? `${pct(base.usefulThresholdRange[0]!)}–${pct(base.usefulThresholdRange[1]!)}` : "none"}.`);
  console.log("");
  console.log("  Prevalence sensitivity (useful-threshold range where model beats treat-all AND treat-none):");
  for (const c of curves) console.log(`    prevalence ${pct(c.communityPrevalence).padStart(5)}  ->  ${c.usefulThresholdRange ? `${pct(c.usefulThresholdRange[0]!)}–${pct(c.usefulThresholdRange[1]!)}` : "none"}`);
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC net-benefit analysis failed:", err);
  process.exitCode = 1;
}
