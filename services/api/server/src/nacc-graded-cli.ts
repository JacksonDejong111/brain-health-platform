/**
 * NACC UDS4 GRADED cognitive scoring — measures the per-score interval likelihood ratios that let the engine
 * use the FULL recall score instead of a single pos/neg cutoff (checklist §3 / benchmark §16 "binarization
 * headroom"). For each delayed-recall level (0..max) it computes LR(score) = P(score | case) / P(score |
 * non-case) on the impaired-vs-normal label — a graded LR table the engine can look up by raw score. It also
 * reports the AUC of the GRADED score vs the BINARY (single-cutoff) version, quantifying the accuracy the
 * cutoff throws away.
 *
 * Analog: NACC's MoCA delayed recall (MOCARECN, 0-5) stands in for our Five-Word-Test recall (0-5); the LRs
 * transport in kind (they ARE likelihood ratios), so they seed the placeholder graded bands pending
 * calibration on our own task + outcomes.
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * SHADOW analysis, never applied.
 *
 *   npm run graded:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, round } from "./nacc-stats.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-graded.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run graded:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const UDSD_VAR = "NACCUDSD";
// Graded scores to profile. `binaryCut` = the score at/below which the current engine calls it "positive".
const SCORES = [
  { name: "recall_moca", var: "MOCARECN", miss: [-4, 95, 96, 97, 98], max: 5, higherWorse: false, binaryCut: 1 }, // our FWT-recall analog (0-5), positive if <=1
  { name: "moca_total", var: "NACCMOCA", miss: [-4, 88, 99], max: 30, higherWorse: false, binaryCut: 25 }, // reference: the big-headroom continuous scale
] as const;
const neededCols = new Set<string>([ID_VAR, VISIT_VAR, UDSD_VAR, ...SCORES.map((s) => s.var)]);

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

  const results = SCORES.map((s) => {
    const cases: number[] = [], controls: number[] = [];
    for (const { row } of latestBySubject.values()) {
      const udsd = naccNumericOrNull(row[UDSD_VAR], [-4]);
      if (udsd === null || ![1, 3, 4].includes(udsd)) continue;
      const v = naccNumericOrNull(row[s.var], [...s.miss]);
      if (v === null) continue;
      if (udsd === 1) controls.push(v); else cases.push(v);
    }
    const nCase = cases.length, nCtrl = controls.length;
    // Per-level interval LR (small Haldane-Anscombe-style smoothing so a rare level never yields 0/Inf).
    const levels: Array<{ score: number; caseFrac: number; controlFrac: number; lr: number }> = [];
    for (let score = 0; score <= s.max; score++) {
      const c = cases.filter((x) => Math.round(x) === score).length;
      const k = controls.filter((x) => Math.round(x) === score).length;
      const caseFrac = (c + 0.5) / (nCase + 1);
      const controlFrac = (k + 0.5) / (nCtrl + 1);
      levels.push({ score, caseFrac: round(caseFrac, 4), controlFrac: round(controlFrac, 4), lr: round(caseFrac / controlFrac, 2) });
    }
    // Cumulative (<=score) interval LRs — the shape the engine uses (a band captures "score at most X").
    const bands: Array<{ maxScore: number; lr: number }> = [];
    for (let score = 0; score <= s.max; score++) {
      const c = cases.filter((x) => Math.round(x) === score).length;
      const k = controls.filter((x) => Math.round(x) === score).length;
      bands.push({ maxScore: score, lr: round(((c + 0.5) / (nCase + 1)) / ((k + 0.5) / (nCtrl + 1)), 2) });
    }
    // AUC: graded (continuous, oriented so higher = more impaired) vs binary (single cutoff).
    const all = [...cases.map((v) => ({ v, y: 1 })), ...controls.map((v) => ({ v, y: 0 }))];
    const orient = (v: number) => (s.higherWorse ? v : -v); // higher oriented = more impaired -> higher case prob
    const gradedAuc = round(auc(all.map((x) => orient(x.v)), all.map((x) => x.y)), 3);
    const binaryAuc = round(auc(all.map((x) => (s.higherWorse ? (x.v >= s.binaryCut ? 1 : 0) : (x.v <= s.binaryCut ? 1 : 0))), all.map((x) => x.y)), 3);
    return { score: s.name, variable: s.var, max: s.max, binaryCutoff: s.binaryCut, nCase, nControl: nCtrl, gradedAuc, binaryAuc, headroom: round(gradedAuc - binaryAuc, 3), perLevelLr: levels, gradedBands: bands };
  });

  const out = {
    generatedFromRowCount: dataRows, subjectsSeen: latestBySubject.size,
    label: "impaired-vs-normal (NACCUDSD: normal=non-case, MCI|dementia=case)",
    scores: results,
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Measures the per-score interval likelihood ratios for GRADED (not binary) cognitive scoring.",
      "LRs transport in kind; NACC's MoCA recall is the analog for our Five-Word-Test recall (both 0-5), so the bands SEED the placeholder graded table pending calibration on our own task + outcomes.",
      "headroom = graded AUC − binary(single-cutoff) AUC = the discrimination a single cutoff throws away for this scale. Haldane-Anscombe smoothing on rare levels; sign-off gated.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — GRADED COGNITIVE SCORING (interval LRs per score; graded vs binary AUC; SHADOW)");
  console.log("  ────────────────────────────────────────────────────────────────────────────────────────────");
  for (const r of results) {
    console.log("");
    console.log(`  ${r.score}  (${r.variable}, 0-${r.max}; binary cutoff <=${r.binaryCutoff})   n_case ${r.nCase.toLocaleString()} / n_ctrl ${r.nControl.toLocaleString()}`);
    console.log(`    graded AUC ${r.gradedAuc.toFixed(3)}  vs  binary AUC ${r.binaryAuc.toFixed(3)}   -> headroom ${r.headroom >= 0 ? "+" : ""}${r.headroom.toFixed(3)}`);
    console.log(`    per-score interval LR:  ${r.perLevelLr.map((l) => `${l.score}:${l.lr}`).join("  ")}`);
    console.log(`    graded bands (score<=X -> LR): ${r.gradedBands.map((b) => `${b.maxScore}:${b.lr}`).join("  ")}`);
  }
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC graded-scoring analysis failed:", err);
  process.exitCode = 1;
}
