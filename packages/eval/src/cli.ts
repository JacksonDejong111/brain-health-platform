import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { runFullEval } from "./index.js";

/**
 * Run the full cross-sectional evaluation and write it where the demo report page can fetch it
 * (apps/demo/public/report.json, served at /demo/report.json). Prints a console summary too.
 *
 * Run: npm run eval -w @dp/eval
 */
const OUT = fileURLToPath(new URL("../../../apps/demo/public/report.json", import.meta.url));

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;

async function main(): Promise<void> {
  const report = runFullEval();
  const stamped = { ...report, generatedAt: new Date().toISOString() };

  await mkdir(dirname(OUT), { recursive: true });
  await writeFile(OUT, JSON.stringify(stamped, null, 2), "utf8");

  const cs = report.crossSectional;
  /* eslint-disable no-console */
  console.log("\n=== Brain-health triage — synthetic-cohort evaluation ===");
  console.log("(DESIGN VERIFICATION + FACE VALIDITY ONLY — not clinical validation)\n");
  console.log(`Cohort N:                 ${cs.n.toLocaleString()}`);
  console.log(`Observed prevalence:      ${pct(cs.observedPrevalence)}`);
  console.log(`Stage-1 discrimination:   AUC ${cs.aucStage1.toFixed(3)}`);
  console.log("");
  console.log("Routed-to-clinician (rule_in) operating point:");
  console.log(`  sensitivity ${pct(cs.clinicianReferral.sensitivity)}  specificity ${pct(cs.clinicianReferral.specificity)}`);
  console.log(`  PPV ${pct(cs.clinicianReferral.ppv)}  NPV ${pct(cs.clinicianReferral.npv)}`);
  console.log(`Missed-case rate (cases cleared at Tier 0): ${pct(cs.missedCaseRate)}`);
  console.log("");
  console.log("Triage funnel:");
  console.log(`  cleared (rule_out):     ${pct(cs.visitReduction.clearedFraction)}`);
  console.log(`  to stage-2 confirm:     ${pct(cs.visitReduction.sentToStage2Fraction)}`);
  console.log(`  to clinician (rule_in): ${pct(cs.visitReduction.clinicianFraction)}`);
  console.log("");
  if (cs.speedSignal) {
    const sp = cs.speedSignal;
    const asmt = report.meta.engineAssumptions.speedLr;
    console.log("Processing-speed signal (new multi-domain detector):");
    console.log(`  fires in ${pct(sp.posRateCases)} of cases vs ${pct(sp.posRateControls)} of controls`);
    console.log(`  implied LR+ ${sp.impliedLrPos} / LR- ${sp.impliedLrNeg}  (engine assumes ${asmt.pos} / ${asmt.neg})`);
    console.log("");
  }
  console.log("Robustness (engine held fixed; generative reality varied):");
  for (const s of report.robustness) {
    console.log(
      `  ${s.label.padEnd(28)} AUC ${s.aucStage1.toFixed(3)}  sens ${pct(s.clinicianSensitivity)}  spec ${pct(s.clinicianSpecificity)}  PPV ${pct(s.clinicianPpv)}  missed ${pct(s.missedCaseRate)}`,
    );
  }
  console.log("");
  console.log("Calibration recovery (fitCalibration on the synthetic cohort):");
  for (const sig of report.calibration.signals) {
    console.log(
      `  ${sig.signal.padEnd(22)} assumed LR+ ${sig.assumedLrPos}  true LR+ ${sig.trueLrPos}  recovered LR+ ${sig.recoveredLrPos}`,
    );
  }
  console.log(`\nWrote ${OUT}\n`);
  /* eslint-enable no-console */
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});
