/**
 * NACC UDS4 WITHIN-PERSON / TEST-RETEST calibration — the parameters behind the "Confirmed decline" flag.
 *
 * For the general population the product's real engine isn't a single snapshot — it compares a person to
 * THEIR OWN past scores (longitudinal-data-model §10). The numbers that decide "this is a real drop, not a
 * bad day" are currently cold-start placeholders in `detection.v0_1.json`: the test-retest reliability `r`
 * (delayed_recall 0.78, clock 0.8), the practice effect `PRACTICE_CURVE.gain_1_to_2` (0.5), and the
 * `expected_aging_slope`. NACC has real repeat testing on tens of thousands of people, so we can MEASURE them.
 *
 * Method: pair each subject's CONSECUTIVE visits; keep pairs where the person was cognitively NORMAL
 * (NACCUDSD=1) at BOTH visits — the reference "no true decline" population for a Reliable Change Index. Per
 * cognitive measure compute: test-retest reliability r, practice effect, SD of change → SEM = SD·√(1−r),
 * SEdiff = √2·SEM, the RCI cutoff (a change beyond ±1.96·SEdiff after removing practice is "reliable"), and
 * the EMPIRICAL false-positive rate at that cutoff (should land near 5% — the check that the RCI is honest).
 * Plus the annual aging slope by age band (the normal drift the slope arm subtracts).
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * NACC's absolute score levels are memory-clinic-skewed; the RELIABILITY / practice / RCI STRUCTURE is the
 * transportable part, but even those are re-validated on our own instrument + population. SHADOW, never applied.
 *
 *   npm run retest:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { round } from "./nacc-stats.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-retest.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run retest:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const UDSD_VAR = "NACCUDSD";
const AGE_VAR = "NACCAGE";
const DAYS_VAR = "NACCDAYS";
// Cognitive measures + their RDD sentinels + orientation (higher = better?). `detectionKey` links to the
// placeholder `r` in detection.v0_1.json where one exists.
const MEASURES = [
  { name: "delayed_recall", var: "MOCARECN", miss: [-4, 95, 96, 97, 98], higherBetter: true, detectionKey: "delayed_recall", placeholderR: 0.78 },
  { name: "global_moca", var: "NACCMOCA", miss: [-4, 88, 99], higherBetter: true, detectionKey: null, placeholderR: null },
  { name: "fluency", var: "ANIMALS", miss: [-4, 95, 96, 97, 98], higherBetter: true, detectionKey: null, placeholderR: null },
  { name: "speed", var: "TRAILA", miss: [-4, 995, 996, 997, 998], higherBetter: false, detectionKey: null, placeholderR: null },
  { name: "executive", var: "TRAILB", miss: [-4, 995, 996, 997, 998], higherBetter: false, detectionKey: null, placeholderR: null },
  { name: "visuospatial", var: "UDSBENTC", miss: [-4, 95, 96, 97, 98], higherBetter: true, detectionKey: "clock_draw", placeholderR: 0.8 },
] as const;

const neededCols = new Set<string>([ID_VAR, VISIT_VAR, UDSD_VAR, AGE_VAR, DAYS_VAR, ...MEASURES.map((m) => m.var)]);

function ageBandFromAge(age: number): string | null {
  if (age < 55) return null;
  if (age < 60) return "55-59";
  if (age < 65) return "60-64";
  if (age < 70) return "65-69";
  if (age < 75) return "70-74";
  if (age < 80) return "75-79";
  if (age < 85) return "80-84";
  return "85+";
}

const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs: number[]): number => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / (xs.length - 1));
};
function pearson(a: number[], b: number[]): number {
  const n = a.length;
  if (n < 2) return 0;
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) { const xa = a[i]! - ma, xb = b[i]! - mb; num += xa * xb; da += xa * xa; db += xb * xb; }
  const den = Math.sqrt(da * db);
  return den === 0 ? 0 : num / den;
}

interface Visit { order: number; udsd: number | null; age: number | null; days: number | null; vals: Record<string, number | null> }

const bySubject = new Map<string, Visit[]>();

const started = Date.now();
try {
  // eslint-disable-next-line no-console
  console.error(`Streaming ${csvPath} …`);
  const { dataRows } = await streamNaccCsv(
    csvPath, neededCols,
    (row) => {
      const id = row[ID_VAR];
      if (!id) return;
      const vals: Record<string, number | null> = {};
      for (const m of MEASURES) vals[m.name] = naccNumericOrNull(row[m.var], [...m.miss]);
      const visit: Visit = {
        order: Number(row[VISIT_VAR] ?? 0),
        udsd: naccNumericOrNull(row[UDSD_VAR], [-4]),
        age: naccNumericOrNull(row[AGE_VAR], []),
        days: naccNumericOrNull(row[DAYS_VAR], []),
        vals,
      };
      const arr = bySubject.get(id);
      if (arr) arr.push(visit); else bySubject.set(id, [visit]);
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  // Consecutive visit PAIRS where the person was NORMAL (NACCUDSD=1) at both — the RCI reference population.
  interface Pair { v1: Visit; v2: Visit; intervalYears: number | null }
  const stablePairs: Pair[] = [];
  let subjectsWithPair = 0;
  for (const visits of bySubject.values()) {
    visits.sort((a, b) => a.order - b.order);
    // NACCDAYS = days from initial to MOST RECENT visit (a subject-total, constant across the subject's rows),
    // so the per-visit interval ≈ total span / number of visit-steps. NACC UDS visits are ~annual; this
    // recovers the real spacing for the per-year aging slope (the RCI itself is per visit-pair, no interval needed).
    const orders = visits.map((v) => v.order);
    const span = Math.max(...orders) - Math.min(...orders);
    const totalDays = visits.find((v) => v.days !== null)?.days ?? null;
    const yrsPerStep = span > 0 && totalDays !== null ? totalDays / 365.25 / span : null;
    let contributed = false;
    for (let i = 0; i + 1 < visits.length; i++) {
      const v1 = visits[i]!, v2 = visits[i + 1]!;
      if (v1.udsd === 1 && v2.udsd === 1) {
        stablePairs.push({ v1, v2, intervalYears: yrsPerStep !== null ? yrsPerStep * (v2.order - v1.order) : null });
        contributed = true;
      }
    }
    if (contributed) subjectsWithPair++;
  }

  const intervalsYr = stablePairs.map((p) => p.intervalYears).filter((x): x is number => x !== null && x > 0).sort((a, b) => a - b);
  const medianIntervalYears = intervalsYr.length ? round(intervalsYr[Math.floor(intervalsYr.length / 2)]!, 2) : null;

  const measures = MEASURES.map((m) => {
    const paired = stablePairs
      .map((p) => ({ v1: p.v1.vals[m.name], v2: p.v2.vals[m.name], age: p.v1.age, years: p.intervalYears }))
      .filter((x): x is { v1: number; v2: number; age: number | null; years: number | null } => x.v1 !== null && x.v2 !== null);
    const n = paired.length;
    if (n < 30) return { measure: m.name, variable: m.var, n, note: "too few stable pairs to estimate" };

    const v1s = paired.map((x) => x.v1), v2s = paired.map((x) => x.v2);
    const changes = paired.map((x) => x.v2 - x.v1);
    const r = pearson(v1s, v2s);
    const sdBaseline = sd(v1s);
    const practiceRaw = mean(changes);
    const sdChange = sd(changes);
    const sem = sdBaseline * Math.sqrt(Math.max(0, 1 - r)); // standard error of measurement
    const seDiff = sem * Math.SQRT2; // standard error of the DIFFERENCE (Jacobson-Truax RCI denominator)
    const rci95 = 1.96 * seDiff; // reliable change at 95% (two-sided)
    const rci90 = 1.645 * seDiff; // one-sided (matches detection Z_CRIT 1.645)
    // Empirical false-positive rate: of STABLE pairs, how many exceed the cutoff after removing practice?
    const centered = changes.map((c) => c - practiceRaw);
    const fp95TwoSided = centered.filter((c) => Math.abs(c) > rci95).length / n;
    // one-sided DECLINE FP (a "worse" change past the 1.645 cutoff): direction depends on the measure.
    const declineSign = m.higherBetter ? -1 : 1; // a decline is a DROP (higherBetter) or a RISE in time (trails)
    const fpDecline = centered.filter((c) => declineSign * c > rci90).length / n;

    // Annual aging slope by band (normal-drift the slope arm subtracts), in raw units/yr.
    const byBand: Record<string, number[]> = {};
    for (const x of paired) {
      if (x.years === null || x.years <= 0 || x.age === null) continue;
      const band = ageBandFromAge(x.age);
      if (!band) continue;
      (byBand[band] ??= []).push((x.v2 - x.v1) / x.years);
    }
    const agingSlopePerYear: Record<string, { meanPerYear: number; n: number }> = {};
    for (const [band, arr] of Object.entries(byBand)) if (arr.length >= 20) agingSlopePerYear[band] = { meanPerYear: round(mean(arr), 3), n: arr.length };

    return {
      measure: m.name, variable: m.var, higherBetter: m.higherBetter, n,
      testRetestReliability: round(r, 3),
      placeholderR: m.placeholderR,
      sdBaseline: round(sdBaseline, 2),
      practiceEffectRaw: round(practiceRaw, 3),
      practiceEffectSd: round(sdBaseline > 0 ? practiceRaw / sdBaseline : 0, 3),
      sem: round(sem, 3),
      seDiff: round(seDiff, 3),
      rciCutoff95Raw: round(rci95, 2),
      rciCutoff90Raw: round(rci90, 2),
      empiricalFalsePositive95: round(fp95TwoSided, 3),
      empiricalDeclineFalsePositive90: round(fpDecline, 3),
      agingSlopePerYear,
    };
  });

  const out = {
    generatedFromRowCount: dataRows,
    subjectsSeen: bySubject.size,
    stablePairs: stablePairs.length,
    subjectsContributing: subjectsWithPair,
    medianIntervalYears,
    referencePopulation: "consecutive visit pairs where NACCUDSD=1 (normal) at BOTH visits — the 'no true decline' reference for a Reliable Change Index",
    measures,
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Measures the within-person RCI parameters (reliability, practice effect, change SD, aging slope) behind the 'Confirmed decline' flag.",
      "Reference = stable-NORMAL consecutive pairs (no diagnostic change). test-retest reliability r + practice effect + SEdiff give a real Reliable Change Index; the empirical false-positive rate near 5% is the check that the RCI is honest.",
      "NACC's absolute score levels are memory-clinic-skewed and its instruments (MoCA/Benson/Trails) are not identical to our tasks — so re-validate the reliability + practice on OUR instrument + population before applying.",
      "expected_aging_slope is estimated only where >=20 stable pairs fall in a band; sparse bands are omitted (the engine already skips a band with no slope entry).",
      "Placeholder detection constants (detection.v0_1.json: r, PRACTICE_CURVE.gain_1_to_2, expected_aging_slope) are the sign-off-gated targets these numbers inform.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — WITHIN-PERSON TEST-RETEST / RELIABLE-CHANGE CALIBRATION  (SHADOW)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────");
  console.log(`  Subjects: ${bySubject.size.toLocaleString()}   stable-normal consecutive pairs: ${stablePairs.length.toLocaleString()}   median interval ${medianIntervalYears ?? "?"} yr`);
  console.log("");
  console.log("  Per measure (stable-normal pairs = the 'no true decline' reference):");
  console.log(`    ${"measure".padEnd(14)} ${"n".padStart(6)}  ${"r".padStart(5)} ${"(plc)".padStart(6)}  ${"practice".padStart(9)}  ${"RCI±95".padStart(7)}  ${"FP%".padStart(5)}`);
  for (const m of measures as Array<Record<string, number | string | undefined>>) {
    if (m.testRetestReliability === undefined) { console.log(`    ${String(m.measure).padEnd(14)} ${String(m.n).padStart(6)}  (too few pairs)`); continue; }
    const plc = m.placeholderR == null ? "  –  " : Number(m.placeholderR).toFixed(2);
    console.log(
      `    ${String(m.measure).padEnd(14)} ${String(m.n).padStart(6)}  ${Number(m.testRetestReliability).toFixed(2).padStart(5)} ${plc.padStart(6)}  ` +
        `${Number(m.practiceEffectRaw).toFixed(2).padStart(9)}  ${Number(m.rciCutoff95Raw).toFixed(1).padStart(7)}  ${(Number(m.empiricalFalsePositive95) * 100).toFixed(1).padStart(5)}`,
    );
  }
  console.log("");
  console.log("  r = measured test-retest reliability (plc = current placeholder); practice = mean change v1->v2 (raw units);");
  console.log("  RCI±95 = reliable-change cutoff (raw units); FP% = empirical two-sided false-positive rate (should be ~5%).");
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC test-retest analysis failed:", err);
  process.exitCode = 1;
}
