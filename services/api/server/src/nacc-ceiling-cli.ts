/**
 * NACC UDS4 CEILING / FLOOR audit — checklist §3, the "silent accuracy killer". If healthy people and
 * early-MCI people both pile up at the top of a task's scale, the task cannot separate them and is dead
 * weight. This plots each cognitive task's score distribution BY LABEL (normal / MCI / dementia) and reports:
 *   - % of the HEALTHY group at (or within 2 of) the ceiling — a high value = ceiling effect;
 *   - the SAME for the MCI group — if both cluster at the top, the task fails at early detection specifically;
 *   - Cohen's d for normal-vs-MCI (the hardest, most important separation) — small d + high ceiling = drop it;
 *   - range utilization (is the full scale actually used, or is it compressed?).
 *
 * The checklist singles out memory recall: 3-word recall ceilings badly; a 5-word list + recognition is better —
 * this confirms whether OUR memory measure still ceilings in the healthy group.
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * Distributions transport in SHAPE; NACC's case-mix is enriched (fewer truly-healthy) so treat the healthy-group
 * ceiling % as indicative, re-checked on our own instruments. SHADOW, never applied.
 *
 *   npm run ceiling:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { round } from "./nacc-stats.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-ceiling.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run ceiling:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const UDSD_VAR = "NACCUDSD";
// max = theoretical ceiling for bounded higher-is-better scales (null = unbounded, e.g. Trail seconds/fluency).
const TASKS = [
  { name: "memory_recall (MoCA delayed)", var: "MOCARECN", miss: [-4, 95, 96, 97, 98], max: 5, higherBetter: true },
  { name: "memory_recall (CERAD delayed)", var: "CERADJ6REC", miss: [-4, 88, 95, 96, 97, 98], max: 10, higherBetter: true },
  { name: "global (MoCA total)", var: "NACCMOCA", miss: [-4, 88, 99], max: 30, higherBetter: true },
  { name: "naming (MINT)", var: "MINTTOTS", miss: [-4, 95, 96, 97, 98], max: 32, higherBetter: true },
  { name: "visuospatial (Benson copy)", var: "UDSBENTC", miss: [-4, 95, 96, 97, 98], max: 17, higherBetter: true },
  { name: "fluency (animals)", var: "ANIMALS", miss: [-4, 95, 96, 97, 98], max: null, higherBetter: true },
  { name: "speed (Trail A sec)", var: "TRAILA", miss: [-4, 995, 996, 997, 998], max: null, higherBetter: false },
  { name: "executive (Trail B sec)", var: "TRAILB", miss: [-4, 995, 996, 997, 998], max: null, higherBetter: false },
] as const;
const neededCols = new Set<string>([ID_VAR, VISIT_VAR, UDSD_VAR, ...TASKS.map((t) => t.var)]);

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]): number => { if (xs.length < 2) return 0; const m = mean(xs); return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1)); };
const quantile = (sorted: number[], q: number): number => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))]! : NaN);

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

  // Per task, values split by label group.
  const byLabel: Record<number, Record<string, number[]>> = { 1: {}, 3: {}, 4: {} };
  for (const g of [1, 3, 4]) for (const t of TASKS) byLabel[g]![t.name] = [];
  for (const { row } of latestBySubject.values()) {
    const udsd = naccNumericOrNull(row[UDSD_VAR], [-4]);
    if (udsd === null || ![1, 3, 4].includes(udsd)) continue;
    for (const t of TASKS) { const v = naccNumericOrNull(row[t.var], [...t.miss]); if (v !== null) byLabel[udsd]![t.name]!.push(v); }
  }

  function groupStats(vals: number[], t: (typeof TASKS)[number]) {
    if (vals.length === 0) return { n: 0 };
    const sorted = [...vals].sort((a, b) => a - b);
    const best = t.higherBetter ? t.max : null; // ceiling end for bounded higher-better
    const atMax = best !== null ? vals.filter((v) => v >= best).length / vals.length : null;
    const nearMax = best !== null ? vals.filter((v) => v >= best - 2).length / vals.length : null;
    return {
      n: vals.length,
      mean: round(mean(vals), 2),
      median: round(quantile(sorted, 0.5), 1),
      p25: round(quantile(sorted, 0.25), 1),
      p75: round(quantile(sorted, 0.75), 1),
      pctAtCeiling: atMax === null ? null : round(atMax, 3),
      pctWithin2OfCeiling: nearMax === null ? null : round(nearMax, 3),
    };
  }

  const tasks = TASKS.map((t) => {
    const normal = byLabel[1]![t.name]!, mci = byLabel[3]![t.name]!, dementia = byLabel[4]![t.name]!;
    const nStats = groupStats(normal, t), mStats = groupStats(mci, t);
    // Cohen's d for the hardest split: normal vs MCI, oriented so + = healthy performs better (task separates).
    const pooled = Math.sqrt(((sd(normal) ** 2) * (normal.length - 1) + (sd(mci) ** 2) * (mci.length - 1)) / Math.max(1, normal.length + mci.length - 2));
    const rawD = pooled > 0 ? (mean(normal) - mean(mci)) / pooled : 0;
    const cohensD_normalVsMci = round(t.higherBetter ? rawD : -rawD, 3);
    // Ceiling concern: for a bounded scale, healthy pile up near the top AND separation from MCI is weak.
    const ceilingConcern = t.max !== null && (nStats.pctWithin2OfCeiling ?? 0) > 0.3 && Math.abs(cohensD_normalVsMci) < 0.5;
    // Range utilization: IQR of the impaired-range population / theoretical range (compressed if tiny).
    const all = [...normal, ...mci, ...dementia];
    const rangeUsed = t.max !== null && all.length ? round((quantile([...all].sort((a, b) => a - b), 0.95) - quantile([...all].sort((a, b) => a - b), 0.05)) / t.max, 3) : null;
    return {
      task: t.name, variable: t.var, max: t.max, higherBetter: t.higherBetter,
      normal: nStats, mci: mStats, dementia: groupStats(dementia, t),
      cohensD_normalVsMci, rangeUtilization: rangeUsed, ceilingConcern,
    };
  });

  const flagged = tasks.filter((t) => t.ceilingConcern).map((t) => t.task);
  const out = {
    generatedFromRowCount: dataRows, subjectsSeen: latestBySubject.size,
    tasks,
    ceilingConcerns: flagged,
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Checklist §3: does a task ceiling in the healthy group (and early-MCI), making it dead weight for early detection?",
      "pctWithin2OfCeiling in the NORMAL group is the ceiling read; Cohen's d (normal vs MCI) is the separation read. High ceiling + low d (< 0.5) = flagged concern -> adaptive difficulty / a harder task.",
      "NACC is enriched (fewer truly-healthy) so the healthy-group ceiling % is indicative; and NACC's instruments (MoCA/CERAD/Benson/MINT) are NOT identical to ours — re-check on OUR tasks before acting.",
      "The fix for a flagged ceiling is adaptive difficulty (items matched to ability), the checklist's recommended solution — a product change, sign-off gated, not done here.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number | null): string => (x === null ? "  – " : `${(x * 100).toFixed(0)}%`);
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — CEILING / FLOOR AUDIT (does a task fail to separate healthy from early-MCI?; SHADOW)");
  console.log("  ──────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  ${"task".padEnd(30)} ${"normal@ceil".padStart(11)} ${"MCI@ceil".padStart(9)}  ${"d(norm-MCI)".padStart(11)}  ${"flag".padStart(4)}`);
  for (const t of tasks) {
    console.log(
      `  ${t.task.padEnd(30)} ${(t.max === null ? "n/a (unbounded)" : pct(t.normal.pctWithin2OfCeiling ?? null)).padStart(11)} ${(t.max === null ? "n/a" : pct(t.mci.pctWithin2OfCeiling ?? null)).padStart(9)}  ${t.cohensD_normalVsMci.toFixed(2).padStart(11)}  ${t.ceilingConcern ? "⚠" : "ok"}`,
    );
  }
  console.log("");
  console.log(`  Flagged for ceiling (healthy pile up near max + weak normal-vs-MCI separation): ${flagged.length ? flagged.join(", ") : "none"}`);
  console.log("  (normal@ceil / MCI@ceil = % within 2 of the max, bounded scales only; d = Cohen's d, higher = better separation)");
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC ceiling audit failed:", err);
  process.exitCode = 1;
}
