/**
 * NACC UDS4 cutoff SWEEP — turns "what cutoff?" from a guess into a curve. For each single-variable signal
 * it holds the RAW NACC value + the reference label, then sweeps a range of candidate thresholds and reports
 * sensitivity / specificity / LR+ / LR- at each — so a clinician can pick a SPECIFICITY-FIRST operating point
 * (Brief §6: at low prevalence, false positives are the dominant harm) instead of inheriting a placeholder.
 *
 * Complements `nacc-calibrate-cli.ts` (which fits LRs at a FIXED cutoff). Same governance: streams the
 * DUA-restricted CSV where it lives (never copied in), writes only a DE-IDENTIFIED AGGREGATE (the curves)
 * to a gitignored path, and is a SHADOW CANDIDATE — never auto-applied. The compound `memory_pattern`
 * signal is not swept here (two sub-thresholds + low N; see docs/nacc-mapping.md §7).
 *
 *   npm run sweep:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { NACC_UDS4_MAPPING, naccCaseStatus } from "./nacc-sample.js";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-cutoff-sweep.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run sweep:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const config = NACC_UDS4_MAPPING;

const range = (lo: number, hi: number, step: number): number[] => {
  const xs: number[] = [];
  for (let v = lo; v <= hi + 1e-9; v += step) xs.push(Math.round(v * 100) / 100);
  return xs;
};

/** Candidate thresholds to sweep per signal (on the signal's PRIMARY NACC variable). */
const CANDIDATES: Record<string, number[]> = {
  cognitive: range(20, 29, 1), // NACCMOCA (education-corrected, 0-30) — MMSE fallback excluded here for a clean single-scale sweep
  clock: range(9, 17, 1), // UDSBENTC Benson copy 0-17
  speed: range(40, 150, 10), // TRAILA seconds
  fluency: range(8, 22, 1), // ANIMALS in 60s
  executive: range(90, 300, 15), // TRAILB seconds
  naming: range(18, 31, 1), // MINTTOTS 0-32
};

// Build a sweep spec per signal from the RECONCILED config (primary variable + its codes/direction/current cutoff).
interface SweepSpec {
  signal: string;
  variable: string;
  missingCodes: number[];
  direction: "below" | "above";
  current: number;
  candidates: number[];
}
const specs: SweepSpec[] = Object.entries(config.signals)
  .filter(([name]) => CANDIDATES[name])
  .map(([name, sig]) => {
    const v = sig.variables[0]!; // primary variable
    return { signal: name, variable: v.name, missingCodes: v.missingCodes, direction: v.direction, current: v.cutoff, candidates: CANDIDATES[name]! };
  });

const neededCols = new Set<string>([
  config.idVar,
  config.visitOrderVar,
  config.label.udsdVar,
  config.label.alzdVar,
  config.label.etprVar,
  ...specs.map((s) => s.variable),
]);

// Subject-level dedupe (latest visit); keep only the reduced row.
const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

const round = (x: number, dp = 3): number => Math.round(x * 10 ** dp) / 10 ** dp;

interface Point { cutoff: number; n: number; sens: number; spec: number; lrPos: number; lrNeg: number; tp: number; fn: number; tn: number; fp: number }

const started = Date.now();
try {
  // eslint-disable-next-line no-console
  console.error(`Streaming ${csvPath} …`);
  const { dataRows, foundColumns } = await streamNaccCsv(
    csvPath,
    neededCols,
    (row) => {
      const id = row[config.idVar];
      if (!id) return;
      const order = Number(row[config.visitOrderVar] ?? 0);
      const prev = latestBySubject.get(id);
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row });
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows, ${latestBySubject.size.toLocaleString()} subjects\n`),
  );

  // Reduce to labeled subjects: case status + one raw value per swept variable.
  const labeled: Array<{ cs: boolean; vals: Record<string, number | null> }> = [];
  for (const { row } of latestBySubject.values()) {
    const cs = naccCaseStatus(row, config);
    if (cs === null) continue;
    const vals: Record<string, number | null> = {};
    for (const s of specs) vals[s.signal] = naccNumericOrNull(row[s.variable], s.missingCodes);
    labeled.push({ cs, vals });
  }

  const sweep: Record<string, { variable: string; direction: string; n: number; cases: number; current: number; points: Point[]; picks: Record<string, number | null> }> = {};

  for (const s of specs) {
    const rows = labeled.filter((r) => r.vals[s.signal] !== null);
    const n = rows.length;
    const cases = rows.filter((r) => r.cs).length;
    const points: Point[] = s.candidates.map((cutoff) => {
      let tp = 0, fn = 0, tn = 0, fp = 0;
      for (const r of rows) {
        const val = r.vals[s.signal]!;
        const positive = s.direction === "below" ? val < cutoff : val > cutoff;
        if (r.cs) positive ? tp++ : fn++;
        else positive ? fp++ : tn++;
      }
      const sens = (tp + 0.5) / (tp + fn + 1); // Haldane-Anscombe, like fitCalibration
      const spec = (tn + 0.5) / (tn + fp + 1);
      return { cutoff, n, sens: round(sens), spec: round(spec), lrPos: round(sens / (1 - spec), 2), lrNeg: round((1 - sens) / spec, 2), tp, fn, tn, fp };
    });

    // Specificity-first operating points (the reason for the sweep).
    const best = (filter: (p: Point) => boolean, key: (p: Point) => number): number | null => {
      const ok = points.filter(filter);
      if (ok.length === 0) return null;
      return ok.reduce((a, b) => (key(b) > key(a) ? b : a)).cutoff;
    };
    const picks = {
      ruleIn_spec95: best((p) => p.spec >= 0.95, (p) => p.sens), // rule-IN: high specificity, then max sensitivity
      ruleIn_spec90: best((p) => p.spec >= 0.9, (p) => p.sens),
      ruleOut_sens90: best((p) => p.sens >= 0.9, (p) => p.spec), // rule-OUT: high sensitivity, then max specificity
    };
    sweep[s.signal] = { variable: s.variable, direction: s.direction, n, cases, current: s.current, points, picks };
  }

  const out = {
    generatedFromRowCount: dataRows,
    subjects: latestBySubject.size,
    labeledSubjects: labeled.length,
    missingColumns: [...neededCols].filter((c) => !foundColumns.includes(c)),
    sweep,
    provisional: [
      "SHADOW CANDIDATE — de-identified aggregate curves for clinician cutoff sign-off. Never auto-applied.",
      "Sweep is on each signal's PRIMARY NACC variable (cognitive = NACCMOCA only; the MMSE fallback is a different scale and is not swept here).",
      "NACC is memory-clinic ENRICHED + spectrum-biased: sens/spec transport imperfectly to the community worried-well. Recompute PPV/NPV at the deployment prevalence; validate on a community sample.",
      "picks.ruleIn_* target high SPECIFICITY (the clinician-referral end); picks.ruleOut_sens90 targets high SENSITIVITY (the safe clear-out end). Two-cutoff routing needs both.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 CUTOFF SWEEP — SHADOW CANDIDATE (for specificity-first cutoff sign-off; NEVER auto-applied)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Labeled subjects: ${labeled.length.toLocaleString()}   (◀ = current config cutoff, ★ = rule-in spec≥95%, ○ = rule-out sens≥90%)`);
  for (const s of specs) {
    const w = sweep[s.signal]!;
    console.log("");
    console.log(`  ${s.signal}  [${w.variable} ${w.direction} cutoff]   n=${w.n.toLocaleString()}, cases=${pct(w.cases / w.n)}`);
    console.log("     cutoff   sens   spec    LR+    LR-");
    for (const p of w.points) {
      const marks =
        (p.cutoff === w.current ? " ◀" : "") +
        (p.cutoff === w.picks.ruleIn_spec95 ? " ★" : "") +
        (p.cutoff === w.picks.ruleOut_sens90 ? " ○" : "");
      console.log(
        `    ${String(p.cutoff).padStart(6)}   ${pct(p.sens).padStart(4)}   ${pct(p.spec).padStart(4)}  ${p.lrPos.toFixed(2).padStart(6)}  ${p.lrNeg.toFixed(2).padStart(5)}${marks}`,
      );
    }
    console.log(`     picks: rule-in(spec≥95%)=${w.picks.ruleIn_spec95 ?? "—"}, rule-in(spec≥90%)=${w.picks.ruleIn_spec90 ?? "—"}, rule-out(sens≥90%)=${w.picks.ruleOut_sens90 ?? "—"}  (current ${w.current})`);
  }
  console.log("");
  console.log(`  Wrote de-identified sweep -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC cutoff sweep failed:", err);
  process.exitCode = 1;
}
