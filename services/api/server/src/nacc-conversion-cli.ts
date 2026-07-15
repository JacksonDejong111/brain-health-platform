/**
 * NACC UDS4 CONVERSION-PREDICTION analysis — the early-detection question, which is what a screening /
 * monitoring product actually claims: of people who were NORMAL at baseline, does the baseline screen's
 * signals separate those who later CONVERTED to MCI/dementia from those who stayed stable?
 *
 * This uses NACC's longitudinal structure (the other runners used one cross-sectional snapshot). For each
 * participant we take the BASELINE visit's cognitive signals as predictors, and NACC's own incidence
 * derivations as the outcome: NACCIDEM (progressed to dementia during follow-up) / NACCMCII (progressed to
 * MCI). Converter = either == 1; stable = both == 0; no-follow-up / ambiguous (code 8) = excluded.
 *
 * Honest expectations: predicting the FUTURE from a currently-NORMAL screen is intrinsically harder than
 * recognizing someone already impaired, so AUCs here are modest by nature — even modest risk stratification
 * is valuable for a monitoring product. Reported OUT-OF-SAMPLE (fit on a train split, evaluated on a held-out
 * test split, subject-level) so the numbers aren't inflated by fitting and scoring the same people.
 *
 * PROVISIONAL / governance: same as the other runners — restricted DUA data streamed where it lives, only a
 * DE-IDENTIFIED AGGREGATE written (gitignored). NACC is enriched + spectrum-biased, so absolute conversion
 * rates and AUCs don't transport to the community worried-well; the DIRECTION (does a baseline screen carry
 * conversion signal, and does risk stratify) is the transportable finding. Shadow analysis, never applied.
 *
 *   npm run conversion:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, fitLogistic, predictLogistic, round } from "./nacc-stats.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-conversion.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run conversion:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
// Baseline predictors (from the FIRST visit). sign orients each so a HIGHER oriented value = higher risk
// (lower cognition = risk, so negate; slower Trail time / older age = risk, so keep).
const PREDICTORS = [
  { name: "cognitive", var: "NACCMOCA", miss: [-4, 88, 99], sign: -1 },
  { name: "memory", var: "MOCARECN", miss: [-4, 95, 96, 97, 98], sign: -1 },
  { name: "fluency", var: "ANIMALS", miss: [-4, 95, 96, 97, 98], sign: -1 },
  { name: "speed", var: "TRAILA", miss: [-4, 995, 996, 997, 998], sign: 1 },
  { name: "executive", var: "TRAILB", miss: [-4, 995, 996, 997, 998], sign: 1 },
  { name: "age", var: "NACCAGE", miss: [] as number[], sign: 1 },
];
const neededCols = new Set<string>([
  ID_VAR, VISIT_VAR, "NACCUDSD", "NACCIDEM", "NACCMCII", "NACCDAYS", ...PREDICTORS.map((p) => p.var),
]);

// Dedupe to the EARLIEST visit per subject (baseline). NACCIDEM/NACCMCII/NACCDAYS are cross-sectional
// (constant across a subject's rows), so the baseline row also carries the follow-up outcome + duration.
const baselineBySubject = new Map<string, { order: number; row: Record<string, string> }>();

/** Deterministic FNV hash of the subject id -> a stable train/test split (subject-level, reproducible). */
function isTest(id: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 10 >= 7; // ~30% test
}

interface Subject { id: string; converted: number; v: Record<string, number | null>; followYears: number | null }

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
      const prev = baselineBySubject.get(id);
      if (!prev || order < prev.order) baselineBySubject.set(id, { order, row }); // keep EARLIEST
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  // Build the cohort: baseline-normal (NACCUDSD==1), with a clean conversion label from the incidence flags.
  const subjects: Subject[] = [];
  let notBaselineNormal = 0, noFollowup = 0;
  for (const { row } of baselineBySubject.values()) {
    if (naccNumericOrNull(row.NACCUDSD, []) !== 1) { notBaselineNormal++; continue; } // normal at baseline only
    const idem = naccNumericOrNull(row.NACCIDEM, []);
    const mcii = naccNumericOrNull(row.NACCMCII, []);
    let converted: number;
    if (idem === 1 || mcii === 1) converted = 1;
    else if (idem === 0 && mcii === 0) converted = 0;
    else { noFollowup++; continue; } // 8 / other -> initial-visit-only or ambiguous -> can't assess conversion
    const v: Record<string, number | null> = {};
    for (const p of PREDICTORS) v[p.name] = naccNumericOrNull(row[p.var], p.miss);
    const days = naccNumericOrNull(row.NACCDAYS, []);
    subjects.push({ id: String(row[ID_VAR]), converted, v, followYears: days === null ? null : round(days / 365.25, 1) });
  }

  const nConv = subjects.filter((s) => s.converted === 1).length;
  const follow = subjects.map((s) => s.followYears).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const medianFollow = follow.length ? follow[Math.floor(follow.length / 2)]! : null;

  // (1) Per-signal AUC for CONVERSION (single oriented baseline variable -> future conversion; in-sample is
  // fine for a single raw predictor). >0.5 means the baseline signal carries early-detection signal.
  const perSignal = PREDICTORS.map((p) => {
    const rows = subjects.filter((s) => s.v[p.name] !== null);
    const a = auc(rows.map((s) => p.sign * s.v[p.name]!), rows.map((s) => s.converted));
    return { signal: p.name, variable: p.var, n: rows.length, auc: round(a, 3) };
  });

  // (2) Combined baseline model, OUT-OF-SAMPLE: fit logit(convert) ~ all baseline signals on the TRAIN split,
  // evaluate on the held-out TEST split. Standardize predictors on TRAIN only.
  const cols = PREDICTORS.map((p) => p.name);
  const complete = subjects.filter((s) => cols.every((c) => s.v[c] !== null));
  const train = complete.filter((s) => !isTest(s.id));
  const test = complete.filter((s) => isTest(s.id));
  const stats = cols.map((c) => {
    const xs = train.map((s) => s.v[c]!);
    const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length || 1)) || 1;
    return { c, mean, sd };
  });
  const design = (s: Subject) => [1, ...cols.map((c) => { const st = stats.find((x) => x.c === c)!; return (s.v[c]! - st.mean) / st.sd; })];
  const model = fitLogistic(train.map(design), train.map((s) => s.converted));
  const testProbs = test.map((s) => predictLogistic(model.beta, design(s)));
  const testY = test.map((s) => s.converted);
  const combinedAuc = round(auc(testProbs, testY), 3);

  // (3) Risk stratification on the TEST split: bucket by predicted risk into quartiles; the conversion RATE
  // per quartile is the interpretable "does a baseline screen stratify future risk" result.
  const order = test.map((s, i) => ({ p: testProbs[i]!, y: s.converted })).sort((a, b) => a.p - b.p);
  const q = Math.floor(order.length / 4);
  const quartiles = [0, 1, 2, 3].map((k) => {
    const slice = order.slice(k * q, k === 3 ? order.length : (k + 1) * q);
    const conv = slice.filter((x) => x.y === 1).length;
    return { quartile: k + 1, n: slice.length, converters: conv, conversionRate: round(conv / (slice.length || 1), 3) };
  });

  const out = {
    generatedFromRowCount: dataRows,
    subjectsSeen: baselineBySubject.size,
    cohort: {
      note: "baseline-normal (NACCUDSD=1 at first visit) with follow-up; converter = NACCIDEM==1 or NACCMCII==1, stable = both 0",
      n: subjects.length, converters: nConv, conversionRate: round(nConv / (subjects.length || 1), 3),
      medianFollowupYears: medianFollow, excludedNotBaselineNormal: notBaselineNormal, excludedNoFollowup: noFollowup,
    },
    perSignalAuc: perSignal,
    combinedModel: { trainN: train.length, testN: test.length, heldOutAuc: combinedAuc },
    riskStratification: { note: "TEST split, quartiles of predicted baseline risk", quartiles },
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Answers: does a BASELINE screen predict who converts (the early-detection claim)?",
      "Predicting the future from a currently-NORMAL screen is intrinsically hard -> AUCs are modest by design; risk STRATIFICATION (top vs bottom quartile) is the practical readout.",
      "Held-out (train/test) so numbers aren't inflated. NACC is enriched + spectrum-biased: absolute conversion rates/AUCs do NOT transport to the community worried-well; the DIRECTION does.",
      "Age is included as a predictor (a strong, legitimate conversion factor the engine already uses in its prior) — but it is not a cognitive-task signal.",
      "v1 is binary 'converted ever during available follow-up'; a time-to-event (survival) model that accounts for follow-up length is the natural refinement.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — DOES A BASELINE SCREEN PREDICT CONVERSION?  (early detection; longitudinal; SHADOW)");
  console.log("  ──────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Baseline-normal cohort with follow-up : ${subjects.length.toLocaleString()}`);
  console.log(`  Converted to MCI/dementia             : ${nConv.toLocaleString()} (${pct(nConv / (subjects.length || 1))})   median follow-up ${medianFollow ?? "?"} yrs`);
  console.log(`  (excluded: ${notBaselineNormal.toLocaleString()} not baseline-normal, ${noFollowup.toLocaleString()} no follow-up)`);
  console.log("");
  console.log("  Per-signal AUC for predicting CONVERSION (>0.5 = the baseline signal carries early-detection signal):");
  for (const s of [...perSignal].sort((a, b) => b.auc - a.auc)) {
    console.log(`    ${s.signal.padEnd(11)} ${s.auc.toFixed(3)}   (n=${s.n.toLocaleString()}, ${s.variable})`);
  }
  console.log("");
  console.log(`  Combined baseline model — HELD-OUT test AUC: ${combinedAuc.toFixed(3)}   (train ${train.length.toLocaleString()} / test ${test.length.toLocaleString()})`);
  console.log("");
  console.log("  Risk stratification (held-out test, quartiles of predicted baseline risk):");
  for (const qk of quartiles) {
    console.log(`    Q${qk.quartile} ${qk.quartile === 1 ? "(lowest risk) " : qk.quartile === 4 ? "(highest risk)" : "              "}  conversion ${pct(qk.conversionRate).padStart(6)}   (${qk.converters}/${qk.n})`);
  }
  const lo = quartiles[0]!.conversionRate, hi = quartiles[3]!.conversionRate;
  console.log(`    -> highest-risk quartile converted ${lo > 0 ? `${round(hi / lo, 1)}x` : "much"} more often than the lowest.`);
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC conversion analysis failed:", err);
  process.exitCode = 1;
}
