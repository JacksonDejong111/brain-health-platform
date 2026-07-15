/**
 * NACC UDS4 calibration runner — the PUBLIC-DATASET arm of the calibration loop (complements the
 * prospective `calibrate-cli.ts`). Streams the NACC investigator CSV, maps each participant-visit to a
 * de-identified {@link CalibrationSample} via `nacc-sample.ts`, dedupes to ONE visit per subject, and runs
 * the real `fitCalibration`. Prints a SHADOW CANDIDATE for clinical review — it NEVER touches the live
 * scoring config (CLAUDE.md: never auto-applied).
 *
 * PROVISIONAL: the shipped mapping is `verified:false` because most per-signal CUTOFFS are placeholders
 * (only MoCA<26 is published). This runner deliberately runs at those placeholder cutoffs to MEASURE the
 * loop end-to-end; the fitted LRs are provisional and must be re-run after cutoff sign-off (see the cutoff
 * sweep, `nacc-cutoff-sweep-cli.ts`, for choosing them). Nothing is silent — the caveats print and are
 * written into the report JSON.
 *
 * GOVERNANCE: NACC is restricted-access data under a Data Use Agreement. Point this at the CSV where it
 * already lives (outside the repo) — do NOT copy it in. Only the DE-IDENTIFIED AGGREGATE (per-signal LRs,
 * 2x2 counts, prevalence) is written out, to a gitignored path. No participant row ever leaves this process.
 *
 *   npm run calibrate:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fitCalibration } from "@dp/scoring";
import type { CalibrationSample } from "@dp/contracts";
import { NACC_UDS4_MAPPING, naccNeededColumns, naccRowToCalibrationSample } from "./nacc-sample.js";
import { streamNaccCsv } from "./nacc-csv-stream.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-calibration.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run calibrate:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const config = NACC_UDS4_MAPPING;
const needed = new Set(naccNeededColumns(config));

// Subject-level dedupe: keep ONE visit per participant (the latest), or a longitudinal cohort pseudo-replicates.
const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

const started = Date.now();
try {
  // eslint-disable-next-line no-console
  console.error(`Streaming ${csvPath} …`);
  const { dataRows, foundColumns } = await streamNaccCsv(
    csvPath,
    needed,
    (row) => {
      const id = row[config.idVar];
      if (!id) return;
      const order = Number(row[config.visitOrderVar] ?? 0);
      const prev = latestBySubject.get(id);
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row });
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows, ${latestBySubject.size.toLocaleString()} subjects\n`),
  );

  const missingCols = naccNeededColumns(config).filter((c) => !foundColumns.includes(c));

  const samples: CalibrationSample[] = [];
  let unlabeledOrNoSignal = 0;
  for (const { row } of latestBySubject.values()) {
    const s = naccRowToCalibrationSample(row, config);
    if (s) samples.push(s); else unlabeledOrNoSignal++;
  }

  const report = fitCalibration(samples);
  const autopsy = samples.filter((s) => s.referenceStandard === "autopsy_neuropathology").length;

  const provisional = [
    "verified:false — per-signal CUTOFFS are placeholders except MoCA<26 (Nasreddine 2005). These LRs are PROVISIONAL; re-run after cutoff sign-off (see nacc-cutoff-sweep-cli.ts).",
    "fluency / executive (Trail B) / naming are NOT currently fused into the tier — their LRs here measure standalone discriminative value to inform a fusion decision (sign-off).",
    "NACC is memory-clinic ENRICHED: use the LRs, NOT this base rate; recompute PPV/NPV at the community deployment prevalence.",
    "SPECTRUM BIAS: NACC cases are memory-clinic patients (more clearly impaired) and its normals are cleaner than the community worried-well, so these LRs may be OPTIMISTIC for the deployment spectrum. Validate on a community sample before trusting the magnitudes.",
    "labelMode=binary_udsd: normal=non-case, MCI|dementia=case, impaired-not-MCI & behavioral-only excluded. A clinical decision (see nacc-sample.ts).",
  ];

  const out = {
    generatedFromRowCount: dataRows,
    subjects: latestBySubject.size,
    labeledSamples: samples.length,
    excludedUnlabeledOrNoSignal: unlabeledOrNoSignal,
    autopsyConfirmed: autopsy,
    missingColumns: missingCols,
    report,
    provisional,
    meta: {
      source: "NACC UDS4 investigator CSV",
      mappingVerified: config.verified,
      labelMode: config.labelMode,
      note: "DE-IDENTIFIED AGGREGATE ONLY. Shadow candidate — never auto-applied. Compare to /packages/config placeholders, get clinical sign-off, then bump the config version.",
    },
  };

  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 CALIBRATION — SHADOW CANDIDATE (PROVISIONAL; pending cutoff sign-off; NEVER auto-applied)");
  console.log("  ─────────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Rows streamed           : ${dataRows.toLocaleString()}`);
  console.log(`  Subjects (deduped)      : ${latestBySubject.size.toLocaleString()}`);
  console.log(`  Labeled samples         : ${samples.length.toLocaleString()}  (autopsy-confirmed: ${autopsy.toLocaleString()})`);
  console.log(`  Excluded (no label/sig) : ${unlabeledOrNoSignal.toLocaleString()}`);
  console.log(`  Dataset prevalence      : ${pct(report.prevalence)}  (cases ${report.cases.toLocaleString()} / n ${report.n.toLocaleString()})`);
  if (missingCols.length) console.log(`  ⚠ Columns NOT found     : ${missingCols.join(", ")}`);
  console.log("");
  const signals = Object.keys(report.perSignal).sort();
  if (signals.length === 0) {
    console.log("  No fittable signals — check the column mapping.");
  } else {
    console.log("  Per-signal (candidate) likelihood ratios:");
    for (const name of signals) {
      const s = report.perSignal[name]!;
      const c = s.counts;
      console.log(
        `    ${name.padEnd(16)} LR+ ${s.lrPos.toFixed(2).padStart(7)}  LR- ${s.lrNeg.toFixed(2).padStart(6)}` +
          `   (sens ${pct(s.sensitivity)}, spec ${pct(s.specificity)}; TP ${c.truePos}/FN ${c.falseNeg}/TN ${c.trueNeg}/FP ${c.falsePos})`,
      );
    }
  }
  console.log("");
  console.log("  PROVISIONAL — read before using:");
  for (const p of provisional) console.log(`    • ${p}`);
  if (report.warnings.length) {
    console.log("");
    console.log("  Fitter warnings:");
    for (const w of report.warnings) console.log(`    • ${w}`);
  }
  console.log("");
  console.log(`  Wrote de-identified aggregate -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC calibration run failed:", err);
  process.exitCode = 1;
}
