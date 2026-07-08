/**
 * Calibration refresh runner — the PROSPECTIVE arm of the calibration loop.
 *
 * Reads every completed screening that carries a clinician WORKUP OUTCOME (the reference-standard
 * label), materializes them as de-identified calibration samples, and fits measured priors/likelihood
 * ratios over the full dataset. Prints a SHADOW CANDIDATE for clinical review — it does NOT touch the
 * live scoring config (CLAUDE.md: never auto-applied).
 *
 * Runs on the SERVICE connection (cross-org, trusted backend work — like the migration runner and the
 * audit log; there is no principal-scoped HTTP route for it). Use the DIRECT or SESSION-pooler
 * connection (port 5432), not the transaction pooler on :6543.
 *
 *   # bash
 *   DATABASE_URL="postgresql://...:5432/postgres" npm run calibrate -w @dp/api
 *
 *   # PowerShell
 *   $env:DATABASE_URL="postgresql://...:5432/postgres"; npm run calibrate -w @dp/api
 */
import { createPgClient, PgCalibrationRepo, PgClinicRepo } from "@dp/db";
import { refreshProspectiveCalibration } from "./calibration-refresh.js";

const url = process.env.DATABASE_URL;
if (!url) {
  // eslint-disable-next-line no-console
  console.error("DATABASE_URL is required (use the direct or session-pooler connection, not :6543).");
  process.exit(1);
}

// TLS handling identical to the migration runner / API runtime.
const db = createPgClient(url, {
  ssl: process.env.DATABASE_SSL !== "false",
  verify: process.env.PGSSL_STRICT === "1",
  ca: process.env.PGSSL_CA,
});

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

try {
  const { scanned, materialized, report } = await refreshProspectiveCalibration(
    new PgClinicRepo(db),
    new PgCalibrationRepo(db),
  );

  /* eslint-disable no-console */
  console.log("");
  console.log("  CALIBRATION — SHADOW CANDIDATE (pending clinical sign-off; NEVER auto-applied)");
  console.log("  ───────────────────────────────────────────────────────────────────────────");
  console.log(`  Labeled screenings read : ${scanned}`);
  console.log(`  Prospective samples      : ${materialized}`);
  console.log(`  Full dataset (all sources): n=${report.n}, cases=${report.cases}, prevalence=${pct(report.prevalence)}`);
  console.log("");
  const signals = Object.keys(report.perSignal).sort();
  if (signals.length === 0) {
    console.log("  No fittable signals yet — record more workup outcomes, then re-run.");
  } else {
    console.log("  Per-signal (candidate) likelihood ratios:");
    for (const name of signals) {
      const s = report.perSignal[name]!;
      const c = s.counts;
      console.log(
        `    ${name.padEnd(18)} LR+ ${s.lrPos.toFixed(2).padStart(6)}  LR- ${s.lrNeg.toFixed(2).padStart(6)}` +
          `   (sens ${pct(s.sensitivity)}, spec ${pct(s.specificity)}; TP ${c.truePos}/FN ${c.falseNeg}/TN ${c.trueNeg}/FP ${c.falsePos})`,
      );
    }
  }
  if (report.warnings.length) {
    console.log("");
    console.log("  Warnings:");
    for (const w of report.warnings) console.log(`    • ${w}`);
  }
  console.log("");
  console.log("  These are CANDIDATE values. Compare against the placeholders in /packages/config, have a");
  console.log("  clinician sign off, then bump the config version — do not wire them in automatically.");
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("Calibration refresh failed:", err);
  process.exitCode = 1;
} finally {
  await db.close();
}
