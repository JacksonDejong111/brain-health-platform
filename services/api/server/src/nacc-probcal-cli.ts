/**
 * NACC UDS4 PROBABILITY-CALIBRATION analysis — is the engine's post-test probability HONEST, not just
 * discriminative? Every other NACC runner measured DISCRIMINATION (AUC — can it rank a case above a
 * non-case?). This one measures CALIBRATION: when the deterministic engine says "60%", are ~60% of those
 * people actually cases, or is it systematically over/under-confident?
 *
 * It runs the REAL engine (`computePostTest`) over each NACC subject — age-anchored prior × the fused
 * mapped signals (cognitive test, storage/retrieval memory pattern, clock, processing speed, cross-domain
 * profile) — to get a predicted probability, then compares to NACC's own case label (NACCUDSD: normal =
 * non-case, MCI|dementia = case). Metrics: reliability diagram (deciles), Brier score, expected calibration
 * error, and the calibration SLOPE + INTERCEPT from a recalibration logistic. It emits a SHADOW recalibration
 * recommendation (never auto-applied; sign-off-gated like every placeholder).
 *
 * WHAT TRANSPORTS vs WHAT DOESN'T — the crux (NACC is memory-clinic ENRICHED, ~50%+ cases vs a community
 * few %). The calibration **slope** (are predictions too extreme / not extreme enough?) is a property of the
 * model's evidence-weighting and DOES transport. The **intercept** (the overall level) is dominated by the
 * base-rate mismatch (enrichment) AND the label breadth (MCI|dementia vs the dementia-anchored prior), so it
 * does NOT transport — it is re-anchored to the community prior at deployment, not read from NACC. The
 * reported deliverable is therefore: the slope (a shrink/expand of the log-odds update) + the standing
 * instruction to re-anchor the prior to community prevalence.
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * Subject-level (latest visit). Shadow analysis, never applied.
 *
 *   npm run probcal:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, fitLogistic, sigmoid, round } from "./nacc-stats.js";
import { naccRowToCalibrationSample, naccNeededColumns } from "./nacc-sample.js";
import { computePostTest } from "@dp/scoring";
import type { AgeBand, Intake } from "@dp/contracts";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-probcal.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run probcal:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const AGE_VAR = "NACCAGE";
const neededCols = new Set<string>([...naccNeededColumns(), AGE_VAR]);

/** NACCAGE -> our age band (null below the 55 floor). Same boundaries as the deployed ageBandFromDob. */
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

// Neutral risk profile: age-anchored prior only, every risk multiplier at 1.0. This isolates the SIGNAL
// calibration (mapping NACC's full risk factors into the intake would add its own uncertainty, and the level
// is re-anchored to the community prior anyway — only the slope is read off NACC).
const NEUTRAL: Omit<Intake, "ageBand"> = {
  scd: "scd_none", informant: "inf_low", functional: "func_none", famhx: "famhx_no",
  cardiometabolic: [], hearing: "hearing_ok", educationYears: null,
  acuteOnset: false, lowLanguageFluency: false, sensoryBlock: false, moodScreenPositive: false,
};

const clampP = (p: number): number => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = (p: number): number => Math.log(p / (1 - p));
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Deterministic FNV hash of the subject id -> stable ~30% held-out test split (subject-level). */
function isTest(id: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 10 >= 7;
}

/** Equal-count decile reliability bins: mean predicted vs observed rate. */
function reliabilityBins(pts: Array<{ p: number; y: number }>, nb = 10) {
  const sorted = [...pts].sort((a, b) => a.p - b.p);
  const per = Math.floor(sorted.length / nb);
  const bins = [];
  for (let k = 0; k < nb; k++) {
    const slice = sorted.slice(k * per, k === nb - 1 ? sorted.length : (k + 1) * per);
    if (!slice.length) continue;
    bins.push({ bin: k + 1, n: slice.length, meanPredicted: round(mean(slice.map((x) => x.p)), 3), observedRate: round(mean(slice.map((x) => x.y)), 3) });
  }
  return bins;
}
const brierScore = (pts: Array<{ p: number; y: number }>): number => mean(pts.map((x) => (x.p - x.y) ** 2));
const ece = (pts: Array<{ p: number; y: number }>): number => {
  const bins = reliabilityBins(pts);
  const N = pts.length || 1;
  return bins.reduce((s, b) => s + (b.n / N) * Math.abs(b.meanPredicted - b.observedRate), 0);
};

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
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row }); // latest visit
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  // Run the REAL engine on each subject -> predicted probability vs case label.
  const pts: Array<{ id: string; p: number; y: number }> = [];
  let skipNoLabel = 0, skipNoCognitive = 0, skipAge = 0;
  for (const { row } of latestBySubject.values()) {
    const sample = naccRowToCalibrationSample(row);
    if (!sample) { skipNoLabel++; continue; } // unlabeled or no usable signal
    const cog = sample.signals.cognitive;
    if (!cog) { skipNoCognitive++; continue; } // no primary cognitive test -> can't run the post-test update
    const age = naccNumericOrNull(row[AGE_VAR], []);
    const band = age === null ? null : ageBandFromAge(age);
    if (!band) { skipAge++; continue; }
    const testPositive = cog === "pos";
    // The NACC mapping emits memory_pattern as pos/neg (storage/retrieval); the engine option keys are
    // storage/retrieval — translate (a raw pos/neg key would miss the LR table and yield NaN).
    const mp = sample.signals.memory_pattern;
    const p = computePostTest(
      { ...NEUTRAL, ageBand: band },
      testPositive,
      {
        memoryPattern: mp === "pos" ? "storage" : mp === "neg" ? "retrieval" : undefined,
        clock: sample.signals.clock as "pos" | "neg" | undefined,
        speed: sample.signals.speed as "pos" | "neg" | undefined,
        // Mirror the deployed cross-domain profile feature (executive is EXCLUDED: NACC's signal is raw
        // Trail-B, but the engine fuses the B-minus-A contrast — a mismatch that would bias the calibration).
        coherentProfile: testPositive && (sample.signals.clock === "pos" || sample.signals.speed === "pos"),
      },
    ).postTestProb;
    pts.push({ id: String(row[ID_VAR]), p, y: sample.caseStatus ? 1 : 0 });
  }

  const N = pts.length;
  const ys = pts.map((x) => x.y);
  const prevalence = mean(ys);
  const meanPredicted = mean(pts.map((x) => x.p));
  const aucVal = auc(pts.map((x) => x.p), ys);

  // Recalibration logistic on the FULL set: logit(y) = alpha + beta*logit(p_pred). beta = calibration SLOPE.
  const model = fitLogistic(pts.map((x) => [1, logit(clampP(x.p))]), ys);
  const [alpha, beta] = [model.beta[0]!, model.beta[1]!];

  const bins = reliabilityBins(pts);
  const brierRaw = brierScore(pts);
  const eceRaw = ece(pts);

  // Held-out: does the recalibration GENERALIZE? Fit on train, apply on the held-out test split.
  const train = pts.filter((x) => !isTest(x.id));
  const test = pts.filter((x) => isTest(x.id));
  const m2 = fitLogistic(train.map((x) => [1, logit(clampP(x.p))]), train.map((x) => x.y));
  const recal = (p: number): number => sigmoid(m2.beta[0]! + m2.beta[1]! * logit(clampP(p)));
  const testRaw = test.map((x) => ({ p: x.p, y: x.y }));
  const testRecal = test.map((x) => ({ p: recal(x.p), y: x.y }));

  const slopeVerdict = beta < 0.9 ? "over-confident (predictions too extreme)" : beta > 1.1 ? "under-confident (predictions too timid)" : "well-scaled";

  const out = {
    generatedFromRowCount: dataRows,
    subjectsSeen: latestBySubject.size,
    scored: N,
    excluded: { noLabel: skipNoLabel, noCognitiveTest: skipNoCognitive, belowAgeFloor: skipAge },
    label: "binary_udsd (NACCUDSD): normal = non-case, MCI|dementia = case",
    engine: "computePostTest — age-anchored prior x fused {cognitive, memory_pattern, clock, speed, profile}; executive excluded (raw Trail-B vs the fused B-A contrast mismatch); neutral risk profile (level is re-anchored to the community prior).",
    discrimination: { auc: round(aucVal, 3) },
    levelMismatch: {
      observedPrevalence: round(prevalence, 3),
      meanPredicted: round(meanPredicted, 3),
      note: "predicted << observed is EXPECTED and does NOT indicate a model flaw: NACC is enriched (memory-clinic) and the label spans MCI|dementia while the prior anchors to community DEMENTIA prevalence. This offset lives in the INTERCEPT and is re-anchored at deployment, not read off NACC.",
    },
    calibration: {
      slope: round(beta, 3),
      intercept: round(alpha, 3),
      slopeVerdict,
      slopeNote: "SLOPE is the transportable calibration number (a property of the evidence-weighting). 1.0 = correctly scaled; <1 = over-confident (shrink the log-odds update); >1 = under-confident. INTERCEPT is base-rate/label-breadth (non-transporting).",
      brierRaw: round(brierRaw, 4),
      expectedCalibrationErrorRaw: round(eceRaw, 4),
      reliabilityDeciles: bins,
    },
    heldOutRecalibration: {
      note: "Fit the recalibration (slope+intercept) on a train split, apply to the held-out test split — a lower Brier/ECE proves the recalibration generalizes (is not just an in-sample artifact).",
      testN: test.length,
      brierTestRaw: round(brierScore(testRaw), 4),
      brierTestRecalibrated: round(brierScore(testRecal), 4),
      eceTestRaw: round(ece(testRaw), 4),
      eceTestRecalibrated: round(ece(testRecal), 4),
    },
    recommendation: {
      status: "SHADOW — never auto-applied; clinical sign-off gated",
      logOddsShrinkage: round(beta, 3),
      action: beta < 0.9
        ? `Shrink the fused log-odds update by ~${round(beta, 2)} (LRs are too extreme). Re-anchor the prior to the community prevalence.`
        : beta > 1.1
          ? "Expand the log-odds update (predictions too timid). Re-anchor the prior to the community prevalence."
          : "Evidence-weighting is well-scaled — no shrinkage indicated. Continue to re-anchor the prior to the community prevalence.",
    },
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Answers: is the engine's PROBABILITY honest (calibrated), not just discriminative (AUC)?",
      "SLOPE transports (over/under-confidence of the evidence-weighting); INTERCEPT does NOT (enrichment + MCI|dementia label breadth) — re-anchor the level to the community prior, never NACC's.",
      "Neutral risk profile (age prior only) isolates the signal calibration; executive excluded (raw Trail-B vs the deployed B-A contrast); mapping cutoffs are still the placeholders under review.",
      "A well-scaled slope + a strong AUC is the pair that justifies showing a probability at all; the recalibration is the correction if the slope departs from 1.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — IS THE ENGINE'S PROBABILITY CALIBRATED?  (not just discriminative; SHADOW)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Subjects scored through the REAL engine : ${N.toLocaleString()}   (excluded: ${skipNoLabel.toLocaleString()} no label, ${skipNoCognitive.toLocaleString()} no cognitive test, ${skipAge.toLocaleString()} < 55)`);
  console.log(`  Discrimination (AUC)                    : ${round(aucVal, 3).toFixed(3)}`);
  console.log(`  Observed prevalence / mean predicted    : ${pct(prevalence)} / ${pct(meanPredicted)}   (offset = enrichment + label breadth; re-anchored at deployment)`);
  console.log("");
  console.log(`  CALIBRATION SLOPE  : ${round(beta, 3).toFixed(3)}   -> ${slopeVerdict}   (1.0 = correctly scaled; this is the transportable number)`);
  console.log(`  calibration intercept: ${round(alpha, 3).toFixed(3)}   (base-rate/label-breadth — NOT transported)`);
  console.log(`  Brier (raw) ${round(brierRaw, 4)}   ECE (raw) ${round(eceRaw, 4)}`);
  console.log("");
  console.log("  Reliability (deciles of predicted risk) — predicted vs observed:");
  for (const b of bins) console.log(`    Q${String(b.bin).padStart(2)}  predicted ${pct(b.meanPredicted).padStart(6)}   observed ${pct(b.observedRate).padStart(6)}   (n=${b.n.toLocaleString()})`);
  console.log("");
  console.log(`  Held-out recalibration (train->test): Brier ${round(brierScore(testRaw), 4)} -> ${round(brierScore(testRecal), 4)}, ECE ${round(ece(testRaw), 4)} -> ${round(ece(testRecal), 4)}`);
  console.log(`  -> SHADOW recommendation: ${out.recommendation.action}`);
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC probability-calibration analysis failed:", err);
  process.exitCode = 1;
}
