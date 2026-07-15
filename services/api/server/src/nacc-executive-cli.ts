/**
 * NACC UDS4 EXECUTIVE incremental-validity analysis — should the Trail Making executive signal be FUSED
 * into the tier, or is it redundant with the speed signal that's already fused?
 *
 * Trail B is timed, so it shares variance with the SDMT processing-speed task (which IS fused). The question
 * is whether Trail B — and specifically the B-minus-A CONTRAST (which residualizes out the pure-speed part,
 * isolating set-shifting/executive) — adds discrimination BEYOND the fused signals {cognition, memory, speed}.
 * If the contrast adds, that's the evidence to fuse it (a documented one-line change); if not, keep it
 * supplementary. Same method as the naming analysis (nacc-incremental-cli.ts).
 *
 *   (A) LOGISTIC ΔAUC + LR test (continuous): does adding Trail B / the B-A contrast improve a model that
 *       already has {cognition, memory, speed}? Reports each model's AUC, the ΔAUC, the added coef's Wald z,
 *       and the LR χ²(1).
 *   (B) STRATIFIED conditional LR: within each (cognition × speed) binary stratum, does Trail B still separate
 *       cases? The (normal, normal) cell = people BOTH the memory screen and the speed task clear — if Trail B
 *       flags cases there, it rescues what the fused signals miss (the vascular/executive presentation).
 *
 * PROVISIONAL / governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE
 * written (gitignored). Cutoffs are placeholders (binary/stratified view is illustrative; the continuous
 * logistic view is cutoff-independent). NACC is enriched + spectrum-biased — the RANKING transports, the
 * absolute ΔAUC does not. In NACC, "speed" = Trail A (SDMT isn't in NACC); the deployed fused speed signal
 * is SDMT, which overlaps Trail A. Shadow analysis, never applied.
 *
 *   npm run executive:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { NACC_UDS4_MAPPING, naccCaseStatus } from "./nacc-sample.js";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, fitLogistic, round, sigmoid } from "./nacc-stats.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-executive.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run executive:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}
const config = NACC_UDS4_MAPPING;

// Signals (NACC vars + placeholder cutoffs for the binary/stratified view). "speed" = Trail A (NACC has no SDMT).
const VARS: Record<string, { name: string; miss: number[]; cut: number; dir: "below" | "above" }> = {
  cognitive: { name: "NACCMOCA", miss: [-4, 88, 99], cut: 26, dir: "below" },
  memory: { name: "MOCARECN", miss: [-4, 95, 96, 97, 98], cut: 4, dir: "below" }, // MoCA delayed recall 0-5
  fluency: { name: "ANIMALS", miss: [-4, 95, 96, 97, 98], cut: 15, dir: "below" },
  speed: { name: "TRAILA", miss: [-4, 995, 996, 997, 998], cut: 78, dir: "above" },
  executive: { name: "TRAILB", miss: [-4, 995, 996, 997, 998], cut: 180, dir: "above" },
  clock: { name: "UDSBENTC", miss: [-4, 95, 96, 97, 98], cut: 15, dir: "below" },
};
const neededCols = new Set<string>([
  config.idVar, config.visitOrderVar, config.label.udsdVar, config.label.alzdVar, config.label.etprVar,
  ...Object.values(VARS).map((v) => v.name),
]);
const chiSqLabel = (x: number): string => (x >= 10.83 ? "p<0.001" : x >= 6.63 ? "p<0.01" : x >= 3.84 ? "p<0.05" : "n.s.");

const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

interface Subj { cs: number; v: Record<string, number | null> }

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

  const subjects: Subj[] = [];
  for (const { row } of latestBySubject.values()) {
    const cs = naccCaseStatus(row, config);
    if (cs === null) continue;
    const v: Record<string, number | null> = {};
    for (const [k, d] of Object.entries(VARS)) v[k] = naccNumericOrNull(row[d.name], d.miss);
    // The B-minus-A executive CONTRAST: extra time for set-shifting, isolated from raw speed. Higher = worse.
    v.executive_contrast = v.executive != null && v.speed != null ? v.executive - v.speed : null;
    subjects.push({ cs: cs ? 1 : 0, v });
  }

  function compare(label: string, baseline: string[], added: string) {
    const cols = [...baseline, added];
    const rows = subjects.filter((s) => cols.every((c) => s.v[c] !== null));
    const y = rows.map((r) => r.cs);
    const stats = cols.map((c) => {
      const xs = rows.map((r) => r.v[c]!);
      const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
      const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length || 1)) || 1;
      return { c, mean, sd };
    });
    const z = (c: string, val: number) => { const st = stats.find((s) => s.c === c)!; return (val - st.mean) / st.sd; };
    const Xbase = rows.map((r) => [1, ...baseline.map((c) => z(c, r.v[c]!))]);
    const Xfull = rows.map((r) => [1, ...cols.map((c) => z(c, r.v[c]!))]);
    const mBase = fitLogistic(Xbase, y);
    const mFull = fitLogistic(Xfull, y);
    const aucBase = auc(Xbase.map((xi) => sigmoid(xi.reduce((a, b, j) => a + b * mBase.beta[j]!, 0))), y);
    const aucFull = auc(Xfull.map((xi) => sigmoid(xi.reduce((a, b, j) => a + b * mFull.beta[j]!, 0))), y);
    const idx = cols.length; // intercept + baseline... + added is last
    const lrChiSq = 2 * (mFull.loglik - mBase.loglik);
    return {
      label, baseline, added, n: rows.length, cases: y.reduce((a, b) => a + b, 0),
      aucBase: round(aucBase, 4), aucFull: round(aucFull, 4), deltaAuc: round(aucFull - aucBase, 4),
      addedBetaStd: round(mFull.beta[idx]!, 3), addedWaldZ: round(mFull.beta[idx]! / mFull.se[idx]!, 2),
      lrChiSq: round(lrChiSq, 1), lrVerdict: chiSqLabel(lrChiSq),
    };
  }

  const comparisons = [
    compare("Trail B beyond memory + speed (the fused set)", ["cognitive", "memory", "speed"], "executive"),
    compare("Trail B beyond the full battery", ["cognitive", "memory", "fluency", "clock", "speed"], "executive"),
    compare("the B-minus-A executive CONTRAST beyond memory + speed", ["cognitive", "memory", "speed"], "executive_contrast"),
  ];

  // Stratified: Trail B's LR+ within each (cognition × speed) binary stratum.
  const bin = (s: string, val: number | null): boolean | null => {
    if (val === null) return null;
    const d = VARS[s]!;
    return d.dir === "below" ? val < d.cut : val > d.cut;
  };
  const stratRows = subjects.filter((s) => ["cognitive", "speed", "executive"].every((c) => s.v[c] !== null));
  const strata: Array<{ cog: boolean; spd: boolean; n: number; caseRate: number; exLrPos: number; exLrNeg: number }> = [];
  for (const cog of [false, true]) for (const spd of [false, true]) {
    const cell = stratRows.filter((s) => bin("cognitive", s.v.cognitive ?? null) === cog && bin("speed", s.v.speed ?? null) === spd);
    let tp = 0, fn = 0, tn = 0, fp = 0;
    for (const s of cell) { const ex = bin("executive", s.v.executive ?? null)!; if (s.cs === 1) ex ? tp++ : fn++; else ex ? fp++ : tn++; }
    const sens = (tp + 0.5) / (tp + fn + 1), spec = (tn + 0.5) / (tn + fp + 1);
    strata.push({ cog, spd, n: cell.length, caseRate: round((tp + fn) / (cell.length || 1), 3), exLrPos: round(sens / (1 - spec), 2), exLrNeg: round((1 - sens) / spec, 2) });
  }

  const out = {
    generatedFromRowCount: dataRows, subjects: subjects.length,
    logisticComparisons: comparisons,
    stratifiedConditional: { note: "Trail B's LR within each (cognition × speed) stratum; the (normal, normal) cell = cases the memory + speed screens clear", strata },
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Answers: should the executive (Trail B) signal, esp. the B-A contrast, be FUSED (does it add beyond the fused memory + speed signals)?",
      "In NACC, 'speed' = Trail A (SDMT is not in NACC); the deployed fused speed signal is SDMT, which overlaps Trail A — so this is a conservative proxy for the double-count concern.",
      "Continuous logistic view is cutoff-independent; the stratified view uses placeholder binary cutoffs (illustrative).",
      "NACC is enriched + spectrum-biased: the RANKING (adds vs redundant) transports; the absolute ΔAUC does not.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — SHOULD THE EXECUTIVE (TRAIL B) SIGNAL BE FUSED?  (incremental validity; SHADOW)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────────────────");
  for (const c of comparisons) {
    console.log("");
    console.log(`  ${c.label}`);
    console.log(`    baseline = {${c.baseline.join(", ")}}   n=${c.n.toLocaleString()} complete cases, ${pct(c.cases / c.n)} cases`);
    console.log(`    AUC ${c.aucBase.toFixed(3)}  ->  ${c.aucFull.toFixed(3)}   (ΔAUC ${c.deltaAuc >= 0 ? "+" : ""}${c.deltaAuc.toFixed(3)})`);
    console.log(`    ${c.added} coef (std) ${c.addedBetaStd}  Wald z ${c.addedWaldZ}   |   LR χ²(1) ${c.lrChiSq} → ${c.lrVerdict}`);
  }
  console.log("");
  console.log("  Stratified: Trail B's LR+ WITHIN each cognition×speed stratum (does it add independent signal?)");
  console.log("     cognition  speed     n       cases    TrailB LR+   LR-");
  for (const s of strata) {
    console.log(`     ${(s.cog ? "impaired" : "normal ").padEnd(9)}  ${(s.spd ? "impaired" : "normal ").padEnd(7)}  ${String(s.n).padStart(6)}  ${pct(s.caseRate).padStart(6)}    ${s.exLrPos.toFixed(2).padStart(8)}   ${s.exLrNeg.toFixed(2)}`);
  }
  console.log("     ^ the (normal, normal) row = people the memory + speed screens BOTH clear; Trail B LR+ > 1 there = it rescues missed (executive/vascular) cases.");
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC executive analysis failed:", err);
  process.exitCode = 1;
}
