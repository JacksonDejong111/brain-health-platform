/**
 * NACC UDS4 INCREMENTAL-VALIDITY analysis — does the naming signal (MINT) add discrimination BEYOND the
 * signals we already collect (memory/cognition + fluency), or is it redundant? This is the question that
 * decides whether naming is worth FUSING into the tier (vs. staying a supplementary readout).
 *
 * Two complementary answers:
 *  (A) STRATIFIED CONDITIONAL LR (assumption-free, matches the product's binary-LR design): within each
 *      stratum of (cognition × fluency), does naming still separate cases from non-cases? If naming's LR
 *      stays > 1 inside the "both-negative" stratum, it rescues cases the other two would clear — real
 *      independent signal. If it collapses to ~1, it's redundant. This directly tests the conditional-
 *      independence assumption the fusion makes.
 *  (B) LOGISTIC ΔAUC + likelihood-ratio test (the standard incremental-validity statistic, continuous
 *      predictors): fit logit(case) ~ baseline, then ~ baseline + naming, on the SAME complete-case sample;
 *      report each model's AUC, the ΔAUC, the naming coefficient's Wald z, and the LR χ² (df=1).
 *
 * Baselines: {cognition(MoCA), fluency(animals)} (the user's "memory + fluency") and the FULL battery
 * {cognition, fluency, clock, speed, executive} (the actual fusion decision — does naming add beyond
 * everything else we collect?).
 *
 * PROVISIONAL / governance: same as the other NACC runners — restricted DUA data streamed where it lives,
 * only a DE-IDENTIFIED AGGREGATE written (gitignored). Cutoffs are placeholders (only MoCA<26 published),
 * so the BINARY (stratified) view is illustrative; the CONTINUOUS logistic view doesn't depend on cutoffs.
 * NACC is enriched + spectrum-biased — the RANKING (adds vs redundant) transports better than the absolute
 * ΔAUC. Shadow analysis, never auto-applied.
 *
 *   npm run incremental:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { NACC_UDS4_MAPPING, naccCaseStatus } from "./nacc-sample.js";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-incremental.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run incremental:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}
const config = NACC_UDS4_MAPPING;

// Each signal's primary variable + codes/cutoff/direction, pulled from the reconciled mapping (stays in sync).
const SIGNAL_VARS = Object.fromEntries(
  Object.entries(config.signals).map(([name, sig]) => {
    const v = sig.variables[0]!;
    return [name, { name: v.name, missingCodes: v.missingCodes, cutoff: v.cutoff, direction: v.direction }];
  }),
) as Record<string, { name: string; missingCodes: number[]; cutoff: number; direction: "below" | "above" }>;

const ANALYSIS_SIGNALS = ["cognitive", "fluency", "naming", "clock", "speed", "executive"];
const neededCols = new Set<string>([
  config.idVar, config.visitOrderVar, config.label.udsdVar, config.label.alzdVar, config.label.etprVar,
  ...ANALYSIS_SIGNALS.map((s) => SIGNAL_VARS[s]!.name),
]);

const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

// ---- small stats helpers (dependency-free) ----------------------------------------------------------
const round = (x: number, dp = 3): number => Math.round(x * 10 ** dp) / 10 ** dp;
const sigmoid = (z: number): number => 1 / (1 + Math.exp(-z));

/** Rank-based AUC (Mann-Whitney), average ranks for ties. preds aligned with labels y (0/1). */
function auc(preds: number[], y: number[]): number {
  const idx = preds.map((p, i) => [p, i] as [number, number]).sort((a, b) => a[0] - b[0]);
  const ranks = new Array<number>(preds.length);
  let i = 0;
  while (i < idx.length) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++;
    const avg = (i + j) / 2 + 1; // 1-based average rank across the tie group
    for (let k = i; k <= j; k++) ranks[idx[k]![1]] = avg;
    i = j + 1;
  }
  let sumPos = 0, nPos = 0, nNeg = 0;
  for (let k = 0; k < y.length; k++) { if (y[k] === 1) { sumPos += ranks[k]!; nPos++; } else nNeg++; }
  if (nPos === 0 || nNeg === 0) return 0.5;
  return (sumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

/** Invert a small square matrix (Gauss-Jordan). Returns null if singular. */
function invert(m: number[][]): number[][] | null {
  const n = m.length;
  const a = m.map((r, i) => [...r, ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))]);
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r]![c]!) > Math.abs(a[piv]![c]!)) piv = r;
    if (Math.abs(a[piv]![c]!) < 1e-12) return null;
    [a[c], a[piv]] = [a[piv]!, a[c]!];
    const d = a[c]![c]!;
    for (let j = 0; j < 2 * n; j++) a[c]![j]! /= d;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = a[r]![c]!;
      for (let j = 0; j < 2 * n; j++) a[r]![j]! -= f * a[c]![j]!;
    }
  }
  return a.map((r) => r.slice(n));
}

/** Logistic regression via Newton-Raphson (IRLS) with a tiny ridge for stability. X includes an intercept
 *  column. Returns coefficients, per-coefficient SE (from the inverse Fisher information), and log-likelihood. */
function fitLogistic(X: number[][], y: number[], ridge = 1e-6, maxIter = 50): { beta: number[]; se: number[]; loglik: number } {
  const n = X.length, k = X[0]!.length;
  let beta = new Array<number>(k).fill(0);
  for (let iter = 0; iter < maxIter; iter++) {
    const XtWX = Array.from({ length: k }, () => new Array<number>(k).fill(0));
    const XtR = new Array<number>(k).fill(0);
    for (let i = 0; i < n; i++) {
      const xi = X[i]!;
      let z = 0;
      for (let j = 0; j < k; j++) z += beta[j]! * xi[j]!;
      const p = sigmoid(z);
      const w = Math.max(p * (1 - p), 1e-9);
      const r = y[i]! - p;
      for (let a = 0; a < k; a++) {
        XtR[a]! += xi[a]! * r;
        for (let b = 0; b < k; b++) XtWX[a]![b]! += xi[a]! * w * xi[b]!;
      }
    }
    for (let a = 0; a < k; a++) XtWX[a]![a]! += ridge;
    const inv = invert(XtWX);
    if (!inv) break;
    const step = new Array<number>(k).fill(0);
    for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) step[a]! += inv[a]![b]! * XtR[b]!;
    let maxStep = 0;
    for (let a = 0; a < k; a++) { beta[a]! += step[a]!; maxStep = Math.max(maxStep, Math.abs(step[a]!)); }
    if (maxStep < 1e-8) break;
  }
  // Log-likelihood + SEs at the fitted beta.
  let loglik = 0;
  const XtWX = Array.from({ length: k }, () => new Array<number>(k).fill(0));
  for (let i = 0; i < n; i++) {
    const xi = X[i]!;
    let z = 0;
    for (let j = 0; j < k; j++) z += beta[j]! * xi[j]!;
    const p = Math.min(Math.max(sigmoid(z), 1e-12), 1 - 1e-12);
    loglik += y[i]! === 1 ? Math.log(p) : Math.log(1 - p);
    const w = Math.max(p * (1 - p), 1e-9);
    for (let a = 0; a < k; a++) for (let b = 0; b < k; b++) XtWX[a]![b]! += xi[a]! * w * xi[b]!;
  }
  for (let a = 0; a < k; a++) XtWX[a]![a]! += ridge;
  const cov = invert(XtWX);
  const se = cov ? cov.map((r, a) => Math.sqrt(Math.max(r[a]!, 0))) : new Array<number>(k).fill(NaN);
  return { beta, se, loglik };
}

/** χ² critical values (df=1) so we can label significance without a CDF. */
const chiSqLabel = (x: number): string => (x >= 10.83 ? "p<0.001" : x >= 6.63 ? "p<0.01" : x >= 3.84 ? "p<0.05" : "n.s.");

interface Comparison {
  label: string;
  baseline: string[];
  n: number;
  cases: number;
  aucBase: number;
  aucFull: number;
  deltaAuc: number;
  namingBetaStd: number; // naming coefficient on standardized scale (sign: raw score, so <0 = lower score -> higher risk)
  namingWaldZ: number;
  lrChiSq: number;
  lrVerdict: string;
}

// ---- run --------------------------------------------------------------------------------------------
const started = Date.now();
try {
  // eslint-disable-next-line no-console
  console.error(`Streaming ${csvPath} …`);
  const { dataRows } = await streamNaccCsv(
    csvPath, neededCols,
    (row) => {
      const id = row[config.idVar];
      if (!id) return;
      const order = Number(row[config.visitOrderVar] ?? 0);
      const prev = latestBySubject.get(id);
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row });
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  // Reduce to labeled subjects with the raw value of every analysis signal (null if missing).
  const subjects: Array<{ cs: number; v: Record<string, number | null> }> = [];
  for (const { row } of latestBySubject.values()) {
    const cs = naccCaseStatus(row, config);
    if (cs === null) continue;
    const v: Record<string, number | null> = {};
    for (const s of ANALYSIS_SIGNALS) v[s] = naccNumericOrNull(row[SIGNAL_VARS[s]!.name], SIGNAL_VARS[s]!.missingCodes);
    subjects.push({ cs: cs ? 1 : 0, v });
  }

  function runComparison(label: string, baseline: string[]): Comparison {
    const cols = [...baseline, "naming"];
    const rows = subjects.filter((s) => cols.every((c) => s.v[c] !== null));
    const y = rows.map((r) => r.cs);
    // Standardize each predictor over the complete-case sample (mean 0, sd 1) for stable fitting.
    const stats = cols.map((c) => {
      const xs = rows.map((r) => r.v[c]!);
      const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
      const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length) || 1;
      return { c, mean, sd };
    });
    const z = (c: string, val: number) => { const st = stats.find((s) => s.c === c)!; return (val - st.mean) / st.sd; };
    const Xbase = rows.map((r) => [1, ...baseline.map((c) => z(c, r.v[c]!))]);
    const Xfull = rows.map((r) => [1, ...cols.map((c) => z(c, r.v[c]!))]);
    const mBase = fitLogistic(Xbase, y);
    const mFull = fitLogistic(Xfull, y);
    const predsBase = Xbase.map((xi) => sigmoid(xi.reduce((a, b, j) => a + b * mBase.beta[j]!, 0)));
    const predsFull = Xfull.map((xi) => sigmoid(xi.reduce((a, b, j) => a + b * mFull.beta[j]!, 0)));
    const aucBase = auc(predsBase, y);
    const aucFull = auc(predsFull, y);
    const namingIdx = cols.length; // intercept(0) + baseline(1..) + naming is last
    const namingBeta = mFull.beta[namingIdx]!;
    const namingSe = mFull.se[namingIdx]!;
    const lrChiSq = 2 * (mFull.loglik - mBase.loglik);
    return {
      label, baseline, n: rows.length, cases: y.reduce((a, b) => a + b, 0),
      aucBase: round(aucBase, 4), aucFull: round(aucFull, 4), deltaAuc: round(aucFull - aucBase, 4),
      namingBetaStd: round(namingBeta, 3), namingWaldZ: round(namingBeta / namingSe, 2),
      lrChiSq: round(lrChiSq, 1), lrVerdict: chiSqLabel(lrChiSq),
    };
  }

  const comparisons = [
    runComparison("naming beyond cognition + fluency", ["cognitive", "fluency"]),
    runComparison("naming beyond the full battery", ["cognitive", "fluency", "clock", "speed", "executive"]),
  ];

  // (A) Stratified conditional LR: within each (cognitive, fluency) binary stratum, naming's 2x2 at cutoffs.
  const bin = (s: string, val: number | null): boolean | null => {
    if (val === null) return null;
    const d = SIGNAL_VARS[s]!;
    return d.direction === "below" ? val < d.cutoff : val > d.cutoff;
  };
  const stratRows = subjects.filter((s) => ["cognitive", "fluency", "naming"].every((c) => s.v[c] !== null));
  const strata: Array<{ cog: boolean; flu: boolean; n: number; cases: number; namingLrPos: number; namingLrNeg: number; sens: number; spec: number }> = [];
  for (const cog of [false, true]) for (const flu of [false, true]) {
    const cell = stratRows.filter((s) => bin("cognitive", s.v.cognitive ?? null) === cog && bin("fluency", s.v.fluency ?? null) === flu);
    let tp = 0, fn = 0, tn = 0, fp = 0;
    for (const s of cell) {
      const nm = bin("naming", s.v.naming ?? null)!;
      if (s.cs === 1) nm ? tp++ : fn++; else nm ? fp++ : tn++;
    }
    const sens = (tp + 0.5) / (tp + fn + 1), spec = (tn + 0.5) / (tn + fp + 1);
    strata.push({ cog, flu, n: cell.length, cases: tp + fn, namingLrPos: round(sens / (1 - spec), 2), namingLrNeg: round((1 - sens) / spec, 2), sens: round(sens), spec: round(spec) });
  }

  const out = {
    generatedFromRowCount: dataRows, subjects: subjects.length,
    logisticComparisons: comparisons,
    stratifiedConditional: { note: "naming's LR within each (cognitive, fluency) binary stratum; the (neg,neg) cell = cases the other two would clear", strata },
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never auto-applied. Answers: does naming EARN a place in the fusion (add signal beyond what we already collect)?",
      "Logistic view uses CONTINUOUS scores (cutoff-independent). Stratified view uses the placeholder binary cutoffs (illustrative).",
      "NACC is enriched + spectrum-biased: the RANKING (adds vs redundant) and the SIGN of ΔAUC transport; the absolute ΔAUC does not — re-check on a community/our-own sample.",
      "This is the MINT (visual confrontation naming) signal as a proxy; our own description-based task must still be validated on our own outcomes.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — DOES NAMING ADD BEYOND WHAT WE ALREADY COLLECT?  (incremental validity; SHADOW)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────────────────");
  for (const c of comparisons) {
    console.log("");
    console.log(`  ${c.label}`);
    console.log(`    baseline = {${c.baseline.join(", ")}}   n=${c.n.toLocaleString()} complete cases, ${pct(c.cases / c.n)} cases`);
    console.log(`    AUC ${c.aucBase.toFixed(3)}  ->  ${c.aucFull.toFixed(3)}   (ΔAUC ${c.deltaAuc >= 0 ? "+" : ""}${c.deltaAuc.toFixed(3)})`);
    console.log(`    naming coef (std) ${c.namingBetaStd}  Wald z ${c.namingWaldZ}   |   LR χ²(1) ${c.lrChiSq} → ${c.lrVerdict}`);
  }
  console.log("");
  console.log("  Stratified: naming's LR+ WITHIN each cognition×fluency stratum (does it add independent signal?)");
  console.log("     cognition  fluency   n       cases   naming LR+   LR-");
  for (const s of strata) {
    console.log(`     ${(s.cog ? "impaired" : "normal ").padEnd(9)}  ${(s.flu ? "impaired" : "normal ").padEnd(7)}  ${String(s.n).padStart(6)}  ${pct(s.cases / (s.n || 1)).padStart(6)}   ${s.namingLrPos.toFixed(2).padStart(8)}   ${s.namingLrNeg.toFixed(2)}`);
  }
  console.log("     ^ the (normal, normal) row = people BOTH other tests clear; naming LR+ > 1 there = it rescues missed cases.");
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC incremental analysis failed:", err);
  process.exitCode = 1;
}
