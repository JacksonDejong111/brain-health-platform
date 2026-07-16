/**
 * NACC UDS4 ACCURACY BENCHMARK — the validity headline against the accuracy-requirements checklist (§1, §2, §6).
 *
 * §1 Operating characteristics PER TARGET (dementia-vs-normal, MCI-vs-normal, combined) from the REAL engine:
 *    AUC, and at chosen operating points sens/spec/PPV/NPV/LR+/LR− — checked against the 80/80 bar, with PPV/NPV
 *    re-anchored to the DEPLOYMENT prevalence (not NACC's enriched rate) and the missed-case rate stated.
 *    MCI is expected to be harder than dementia — reported honestly, not over-claimed.
 * §2 ABLATION: each single signal alone vs the FUSED engine — the fused model MUST beat every single-signal
 *    baseline, or the fusion has a bug.
 * §6 CRITERION validity: the engine score vs external standards (CDRGLOB severity, NACCMMSE, NACCMOCA).
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * NACC is enriched, so AUC/sens/spec/LR transport but PPV/NPV do NOT — they are computed at a deployment
 * prevalence PARAMETER. Subject-level (latest visit). SHADOW analysis, never applied.
 *
 *   npm run benchmark:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, round } from "./nacc-stats.js";
import { naccRowToCalibrationSample, naccNeededColumns } from "./nacc-sample.js";
import { computePostTest } from "@dp/scoring";
import type { AgeBand, Intake } from "@dp/contracts";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-benchmark.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run benchmark:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const AGE_VAR = "NACCAGE";
const UDSD_VAR = "NACCUDSD";
const DEPLOY_PREVALENCE = 0.15; // gated screening population (base case; see §14). PPV/NPV reported here.

// Single-signal RAW variables (oriented so higher = MORE impaired) for the ablation.
const SIGNALS = [
  { name: "cognitive_moca", var: "NACCMOCA", miss: [-4, 88, 99], sign: -1 },
  { name: "memory_recall", var: "MOCARECN", miss: [-4, 95, 96, 97, 98], sign: -1 },
  { name: "clock_benson", var: "UDSBENTC", miss: [-4, 95, 96, 97, 98], sign: -1 },
  { name: "speed_trailA", var: "TRAILA", miss: [-4, 995, 996, 997, 998], sign: 1 },
  { name: "executive_trailB", var: "TRAILB", miss: [-4, 995, 996, 997, 998], sign: 1 },
  { name: "fluency_animals", var: "ANIMALS", miss: [-4, 95, 96, 97, 98], sign: -1 },
  { name: "naming_mint", var: "MINTTOTS", miss: [-4, 95, 96, 97, 98], sign: -1 },
] as const;
const CRITERIA = [
  { name: "CDRGLOB", var: "CDRGLOB", miss: [99] },
  { name: "NACCMMSE", var: "NACCMMSE", miss: [-4, 88, 95, 96, 97, 98] },
  { name: "NACCMOCA", var: "NACCMOCA", miss: [-4, 88, 99] },
] as const;
const neededCols = new Set<string>([...naccNeededColumns(), AGE_VAR, ...SIGNALS.map((s) => s.var), ...CRITERIA.map((c) => c.var)]);

function ageBandFromAge(age: number): AgeBand | null {
  if (age < 55) return null;
  if (age < 60) return "55-59"; if (age < 65) return "60-64"; if (age < 70) return "65-69";
  if (age < 75) return "70-74"; if (age < 80) return "75-79"; if (age < 85) return "80-84";
  return "85+";
}
const NEUTRAL: Omit<Intake, "ageBand"> = {
  scd: "scd_none", informant: "inf_low", functional: "func_none", famhx: "famhx_no",
  cardiometabolic: [], hearing: "hearing_ok", educationYears: null,
  acuteOnset: false, lowLanguageFluency: false, sensoryBlock: false, moodScreenPositive: false,
};
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Spearman rank correlation (Pearson on ranks). */
function spearman(a: number[], b: number[]): number {
  const rank = (xs: number[]): number[] => {
    const idx = xs.map((x, i) => [x, i] as [number, number]).sort((p, q) => p[0] - q[0]);
    const r = new Array<number>(xs.length);
    let i = 0;
    while (i < idx.length) { let j = i; while (j + 1 < idx.length && idx[j + 1]![0] === idx[i]![0]) j++; const avg = (i + j) / 2; for (let k = i; k <= j; k++) r[idx[k]![1]] = avg; i = j + 1; }
    return r;
  };
  const ra = rank(a), rb = rank(b), ma = mean(ra), mb = mean(rb);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) { const xa = ra[i]! - ma, xb = rb[i]! - mb; num += xa * xb; da += xa * xa; db += xb * xb; }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Operating characteristics from a probability score vs a binary label, at a deployment prevalence. */
function operating(scores: number[], ys: number[], deployPrev: number) {
  const aucVal = auc(scores, ys);
  const thresholds = Array.from({ length: 199 }, (_, i) => (i + 1) / 200);
  let youden = { thr: 0, sens: 0, spec: 0, j: -1 };
  let specFirst: { thr: number; sens: number; spec: number } | null = null;
  let meets8080 = false;
  const nPos = ys.filter((y) => y === 1).length, nNeg = ys.length - nPos;
  for (const t of thresholds) {
    let tp = 0, fp = 0;
    for (let i = 0; i < scores.length; i++) if (scores[i]! >= t) { if (ys[i] === 1) tp++; else fp++; }
    const sens = tp / (nPos || 1), spec = 1 - fp / (nNeg || 1);
    const j = sens + spec - 1;
    if (j > youden.j) youden = { thr: t, sens, spec, j };
    if (sens >= 0.8 && spec >= 0.8) meets8080 = true;
    if (spec >= 0.9 && (specFirst === null || sens > specFirst.sens)) specFirst = { thr: t, sens, spec };
  }
  const atPoint = (pt: { sens: number; spec: number }) => {
    const { sens, spec } = pt;
    const lrPos = spec < 1 ? sens / (1 - spec) : Infinity;
    const lrNeg = spec > 0 ? (1 - sens) / spec : Infinity;
    const ppv = (sens * deployPrev) / (sens * deployPrev + (1 - spec) * (1 - deployPrev));
    const npv = (spec * (1 - deployPrev)) / (spec * (1 - deployPrev) + (1 - sens) * deployPrev);
    return { sensitivity: round(sens, 3), specificity: round(spec, 3), lrPos: Number.isFinite(lrPos) ? round(lrPos, 2) : null, lrNeg: round(lrNeg, 2), ppvAtDeployPrev: round(ppv, 3), npvAtDeployPrev: round(npv, 3), missedCaseRate: round(1 - sens, 3) };
  };
  return {
    auc: round(aucVal, 3),
    meets8080Anywhere: meets8080,
    youdenOptimal: { threshold: round(youden.thr, 3), ...atPoint(youden) },
    specificityFirst: specFirst ? { threshold: round(specFirst.thr, 3), ...atPoint(specFirst), note: "highest sensitivity with specificity >= 0.90 (specificity-first, low-prevalence)" } : null,
  };
}

const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

const started = Date.now();
try {
  // eslint-disable-next-line no-console
  console.error(`Streaming ${csvPath} …`);
  const { dataRows } = await streamNaccCsv(
    csvPath, neededCols,
    (row) => { const id = row[ID_VAR]; if (!id) return; const order = Number(row[VISIT_VAR] ?? 0); const prev = latestBySubject.get(id); if (!prev || order >= prev.order) latestBySubject.set(id, { order, row }); },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  interface Rec { fused: number; udsd: number; signals: Record<string, number | null>; binary: Record<string, string>; criteria: Record<string, number | null> }
  const recs: Rec[] = [];
  for (const { row } of latestBySubject.values()) {
    const sample = naccRowToCalibrationSample(row);
    if (!sample || !sample.signals.cognitive) continue;
    const udsd = naccNumericOrNull(row[UDSD_VAR], [-4]);
    if (udsd === null || ![1, 3, 4].includes(udsd)) continue; // normal / MCI / dementia only
    const age = naccNumericOrNull(row[AGE_VAR], []);
    const band = age === null ? null : ageBandFromAge(age);
    if (!band) continue;
    const testPositive = sample.signals.cognitive === "pos";
    const mp = sample.signals.memory_pattern;
    const fused = computePostTest(
      { ...NEUTRAL, ageBand: band }, testPositive,
      { memoryPattern: mp === "pos" ? "storage" : mp === "neg" ? "retrieval" : undefined, clock: sample.signals.clock as "pos" | "neg" | undefined, speed: sample.signals.speed as "pos" | "neg" | undefined, coherentProfile: testPositive && (sample.signals.clock === "pos" || sample.signals.speed === "pos") },
    ).postTestProb;
    const signals: Record<string, number | null> = {};
    for (const s of SIGNALS) { const v = naccNumericOrNull(row[s.var], [...s.miss]); signals[s.name] = v === null ? null : s.sign * v; }
    const criteria: Record<string, number | null> = {};
    for (const c of CRITERIA) criteria[c.name] = naccNumericOrNull(row[c.var], [...c.miss]);
    recs.push({ fused, udsd, signals, binary: { ...(sample.signals as Record<string, string>) }, criteria });
  }

  // §1 — operating characteristics per target.
  const TARGETS = [
    { name: "dementia_vs_normal", isCase: (u: number) => u === 4, keep: (u: number) => u === 1 || u === 4 },
    { name: "mci_vs_normal", isCase: (u: number) => u === 3, keep: (u: number) => u === 1 || u === 3 },
    { name: "impaired_vs_normal (MCI|dementia)", isCase: (u: number) => u === 3 || u === 4, keep: (u: number) => u === 1 || u === 3 || u === 4 },
  ];
  const targets = TARGETS.map((t) => {
    const sub = recs.filter((r) => t.keep(r.udsd));
    const scores = sub.map((r) => r.fused), ys = sub.map((r) => (t.isCase(r.udsd) ? 1 : 0));
    return { target: t.name, n: sub.length, casePrevalenceNacc: round(mean(ys), 3), deploymentPrevalenceAssumed: DEPLOY_PREVALENCE, ...operating(scores, ys, DEPLOY_PREVALENCE) };
  });

  // §2 — ablation on the combined (impaired-vs-normal) target. The engine fuses BINARY (pos/neg-at-cutoff)
  // signals, so the FAIR "beats every single signal" check is vs the best single BINARY signal. Separately,
  // the CONTINUOUS single-signal AUC shows how much discrimination the cutoff throws away (the headroom a
  // graded/continuous cognitive input could recover — a checklist §3 range-utilization point).
  const abl = recs.filter((r) => [1, 3, 4].includes(r.udsd));
  const ablYs = abl.map((r) => (r.udsd === 3 || r.udsd === 4 ? 1 : 0));
  const continuousSingleAuc = SIGNALS.map((s) => {
    const rows = abl.map((r, i) => ({ v: r.signals[s.name], y: ablYs[i]! })).filter((x): x is { v: number; y: number } => x.v !== null);
    return { signal: s.name, n: rows.length, auc: round(auc(rows.map((x) => x.v), rows.map((x) => x.y)), 3) };
  }).sort((a, b) => b.auc - a.auc);
  const BINARY_SIGNALS = ["cognitive", "clock", "speed", "fluency", "executive", "naming", "memory_pattern"];
  const binarySingleAuc = BINARY_SIGNALS.map((name) => {
    const rows = abl.map((r, i) => ({ b: r.binary[name], y: ablYs[i]! })).filter((x): x is { b: string; y: number } => x.b !== undefined);
    return { signal: name, n: rows.length, auc: round(auc(rows.map((x) => (x.b === "pos" ? 1 : 0)), rows.map((x) => x.y)), 3) };
  }).filter((s) => s.n > 0).sort((a, b) => b.auc - a.auc);
  const fusedAuc = round(auc(abl.map((r) => r.fused), ablYs), 3);
  const bestBinarySingle = binarySingleAuc[0]!;
  const bestContinuousSingle = continuousSingleAuc[0]!;
  const ablation = {
    fusedAuc,
    bestBinarySingle,
    fusedBeatsBestBinarySingle: fusedAuc > bestBinarySingle.auc, // the fair check: does binary fusion beat the best binary single?
    bestContinuousSingle,
    binarizationHeadroom: round(bestContinuousSingle.auc - fusedAuc, 3), // AUC left on the table by using a single cutoff instead of the graded score
    binarySingleAuc,
    continuousSingleAuc,
  };

  // §6 — criterion validity: engine score vs external standards (Spearman).
  const criterion = CRITERIA.map((c) => {
    const rows = recs.map((r) => ({ f: r.fused, v: r.criteria[c.name] })).filter((x): x is { f: number; v: number } => x.v !== null);
    return { standard: c.name, n: rows.length, spearmanWithEngineScore: round(spearman(rows.map((x) => x.f), rows.map((x) => x.v)), 3) };
  });

  const out = {
    generatedFromRowCount: dataRows, subjectsSeen: latestBySubject.size, scored: recs.length,
    deploymentPrevalenceAssumed: DEPLOY_PREVALENCE,
    operatingCharacteristics: targets,
    ablation,
    criterionValidity: criterion,
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Benchmarks the engine against the accuracy checklist (§1 operating characteristics, §2 fusion ablation, §6 criterion validity).",
      "AUC / sens / spec / LR transport from NACC; PPV/NPV do NOT (enriched) — reported at a deployment-prevalence PARAMETER (15%). Re-derive at the true screened-population rate.",
      "MCI-vs-normal is EXPECTED to be lower than dementia-vs-normal (early detection is harder) — reported honestly, not over-claimed. The 80/80 bar is for impaired-vs-normal.",
      "Ablation: fused MUST beat the best single signal or the fusion has a bug. Single-signal AUCs use the raw oriented variable; fused is the engine's post-test probability.",
      "Executive is excluded from the fused engine here (raw Trail-B vs the deployed B-A contrast); mapping cutoffs remain the placeholders under review; all numbers sign-off gated.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — ACCURACY BENCHMARK (operating characteristics · ablation · criterion validity; SHADOW)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Subjects scored: ${recs.length.toLocaleString()}   deployment prevalence assumed for PPV/NPV: ${pct(DEPLOY_PREVALENCE)}`);
  console.log("");
  console.log("  §1 OPERATING CHARACTERISTICS per target (Youden-optimal point; PPV/NPV at deployment prevalence):");
  for (const t of targets) {
    const y = t.youdenOptimal;
    console.log(`    ${t.target.padEnd(34)} AUC ${t.auc.toFixed(3)}  sens ${pct(y.sensitivity)}  spec ${pct(y.specificity)}  LR+ ${y.lrPos ?? "–"}  LR− ${y.lrNeg}  PPV ${pct(y.ppvAtDeployPrev)}  NPV ${pct(y.npvAtDeployPrev)}  ${t.meets8080Anywhere ? "✓80/80 reachable" : "✗ below 80/80"}`);
  }
  console.log("");
  console.log("  §2 ABLATION (impaired-vs-normal):");
  console.log(`    FUSED engine (binary signals)  AUC ${fusedAuc.toFixed(3)}   ${ablation.fusedBeatsBestBinarySingle ? "✓ beats the best BINARY single signal (fusion works)" : "✗ does NOT beat the best binary single — investigate"}`);
  console.log("    single BINARY signals (at cutoff — the fair fusion comparison):");
  for (const s of binarySingleAuc) console.log(`      ${s.signal.padEnd(16)} AUC ${s.auc.toFixed(3)}   (n=${s.n.toLocaleString()})`);
  console.log(`    single CONTINUOUS signals (full score range — the headroom the cutoff discards):`);
  for (const s of continuousSingleAuc) console.log(`      ${s.signal.padEnd(16)} AUC ${s.auc.toFixed(3)}   (n=${s.n.toLocaleString()})`);
  console.log(`    -> BINARIZATION HEADROOM: continuous best ${bestContinuousSingle.auc.toFixed(3)} vs fused ${fusedAuc.toFixed(3)} = ${ablation.binarizationHeadroom.toFixed(3)} AUC lost to single-cutoff scoring (feed a GRADED cognitive LR).`);
  console.log("");
  console.log("  §6 CRITERION VALIDITY (Spearman, engine score vs external standard):");
  for (const c of criterion) console.log(`    ${c.standard.padEnd(10)} ρ ${c.spearmanWithEngineScore >= 0 ? " " : ""}${c.spearmanWithEngineScore.toFixed(3)}   (n=${c.n.toLocaleString()})`);
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC benchmark analysis failed:", err);
  process.exitCode = 1;
}
