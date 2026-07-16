/**
 * NACC UDS4 FAIRNESS / SUBGROUP audit — does the model perform EQUALLY across sex, education, age, and race?
 * This is a release GATE, not a nicety: before any of the model's output is shown to a patient (and the
 * cognitive-profile / monitoring-risk features are already gated on it), we must show it does not discriminate
 * better for some groups than others.
 *
 * Per subgroup level it reports DISCRIMINATION (AUC — does the model rank cases above non-cases equally well?)
 * and CALIBRATION SLOPE (is it equally well-scaled?), then flags the DISPARITY (the AUC gap across a dimension's
 * levels). AUC/slope are classifier properties and transport from NACC; the ABSOLUTE performance and the group
 * MIX do not (NACC is enriched AND historically skews White + highly educated), so thin groups are flagged
 * low-power and the whole audit must be repeated on our own, representative population.
 *
 * Governance: restricted DUA data streamed where it lives, only a DE-IDENTIFIED AGGREGATE written (gitignored).
 * SHADOW/audit — never applied; it GATES patient-facing use, it does not tune the model.
 *
 *   npm run fairness:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, fitLogistic, round } from "./nacc-stats.js";
import { naccRowToCalibrationSample, naccNeededColumns } from "./nacc-sample.js";
import { computePostTest } from "@dp/scoring";
import type { AgeBand, Intake } from "@dp/contracts";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-fairness.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run fairness:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";
const AGE_VAR = "NACCAGE";
const SEX_VAR = "NACCSEX";
const EDUC_VAR = "EDUC";
const RACE_VAR = "NACCNIHR";
const neededCols = new Set<string>([...naccNeededColumns(), AGE_VAR, SEX_VAR, EDUC_VAR, RACE_VAR]);

function ageBandFromAge(age: number): AgeBand | null {
  if (age < 55) return null;
  if (age < 60) return "55-59";
  if (age < 65) return "60-64";
  if (age < 70) return "65-69";
  if (age < 75) return "70-74";
  if (age < 80) return "75-79";
  if (age < 85) return "80-84";
  return "85+";
}
const NEUTRAL: Omit<Intake, "ageBand"> = {
  scd: "scd_none", informant: "inf_low", functional: "func_none", famhx: "famhx_no",
  cardiometabolic: [], hearing: "hearing_ok", educationYears: null,
  acuteOnset: false, lowLanguageFluency: false, sensoryBlock: false, moodScreenPositive: false,
};
const clampP = (p: number): number => Math.min(1 - 1e-6, Math.max(1e-6, p));
const logit = (p: number): number => Math.log(p / (1 - p));
const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

// Subgroup mappings. Each returns a level label or null (drop from that dimension — unknown/sentinel).
const SEX: Record<number, string> = { 1: "Male", 2: "Female" };
const RACE: Record<number, string> = { 1: "White", 2: "Black", 3: "AmInd/AKNative", 4: "NH/PacIsl", 5: "Asian", 6: "Multiracial", 7: "MENA" };
function educLevel(e: number | null): string | null {
  if (e === null || e === 99) return null; // 99 = unknown
  if (e <= 12) return "≤12 yrs";
  if (e <= 16) return "13–16 yrs";
  return "17+ yrs";
}

interface Pt { p: number; y: number; sex: string | null; educ: string | null; race: string | null; age: AgeBand }

const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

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
      const prev = latestBySubject.get(id);
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row });
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  const pts: Pt[] = [];
  for (const { row } of latestBySubject.values()) {
    const sample = naccRowToCalibrationSample(row);
    if (!sample || !sample.signals.cognitive) continue;
    const age = naccNumericOrNull(row[AGE_VAR], []);
    const band = age === null ? null : ageBandFromAge(age);
    if (!band) continue;
    const testPositive = sample.signals.cognitive === "pos";
    const mp = sample.signals.memory_pattern;
    const p = computePostTest(
      { ...NEUTRAL, ageBand: band },
      testPositive,
      {
        memoryPattern: mp === "pos" ? "storage" : mp === "neg" ? "retrieval" : undefined,
        clock: sample.signals.clock as "pos" | "neg" | undefined,
        speed: sample.signals.speed as "pos" | "neg" | undefined,
        coherentProfile: testPositive && (sample.signals.clock === "pos" || sample.signals.speed === "pos"),
      },
    ).postTestProb;
    const sexN = naccNumericOrNull(row[SEX_VAR], [8, 9]); // NACCSEX 8=prefer-not, 9=unknown
    const raceN = naccNumericOrNull(row[RACE_VAR], [99]);
    pts.push({
      p, y: sample.caseStatus ? 1 : 0,
      sex: sexN !== null ? SEX[sexN] ?? null : null,
      educ: educLevel(naccNumericOrNull(row[EDUC_VAR], [])),
      race: raceN !== null ? RACE[raceN] ?? null : null,
      age: band,
    });
  }

  const MIN_PER_CLASS = 30; // below this (cases OR controls), AUC/slope are too noisy to judge fairness
  interface LevelStat { level: string; n: number; prevalence: number; auc: number; calibrationSlope: number; adequatePower: boolean }
  function levelStats(level: string, group: Pt[]): LevelStat {
    const ys = group.map((x) => x.y);
    const cases = ys.filter((y) => y === 1).length;
    const controls = group.length - cases;
    const adequate = cases >= MIN_PER_CLASS && controls >= MIN_PER_CLASS;
    const a = adequate ? auc(group.map((x) => x.p), ys) : NaN;
    let slope = NaN;
    if (adequate) {
      const m = fitLogistic(group.map((x) => [1, logit(clampP(x.p))]), ys);
      slope = m.beta[1]!;
    }
    return { level, n: group.length, prevalence: round(mean(ys), 3), auc: round(a, 3), calibrationSlope: round(slope, 3), adequatePower: adequate };
  }

  function dimension(name: string, keyOf: (p: Pt) => string | null, order?: string[]) {
    const groups = new Map<string, Pt[]>();
    for (const p of pts) { const k = keyOf(p); if (k === null) continue; (groups.get(k) ?? groups.set(k, []).get(k)!).push(p); }
    const levels: LevelStat[] = [...groups.entries()].map(([level, g]) => levelStats(level, g));
    if (order) levels.sort((x, y) => order.indexOf(x.level) - order.indexOf(y.level));
    else levels.sort((x, y) => y.n - x.n);
    const powered = levels.filter((l) => l.adequatePower && Number.isFinite(l.auc));
    const aucs = powered.map((l) => l.auc);
    const aucGap = aucs.length >= 2 ? round(Math.max(...aucs) - Math.min(...aucs), 3) : null;
    // Disparity flag: >0.05 AUC gap between adequately-powered groups is a fairness concern to investigate.
    const concern = aucGap !== null && aucGap > 0.05;
    return { dimension: name, aucGapAcrossLevels: aucGap, disparityConcern: concern, levels };
  }

  const dimensions = [
    dimension("sex", (p) => p.sex, ["Female", "Male"]),
    dimension("education", (p) => p.educ, ["≤12 yrs", "13–16 yrs", "17+ yrs"]),
    dimension("age_band", (p) => p.age, ["55-59", "60-64", "65-69", "70-74", "75-79", "80-84", "85+"]),
    dimension("race", (p) => p.race),
  ];

  const overallAuc = round(auc(pts.map((x) => x.p), pts.map((x) => x.y)), 3);
  const out = {
    generatedFromRowCount: dataRows,
    scored: pts.length,
    overallAuc,
    minPerClassForPower: MIN_PER_CLASS,
    disparityFlagThresholdAuc: 0.05,
    dimensions,
    provisional: [
      "SHADOW AUDIT — de-identified aggregate; never applied. It GATES patient-facing use of the model's output, it does not tune the model.",
      "AUC + calibration slope transport from NACC; the ABSOLUTE performance and the group MIX do NOT (enriched + historically White/high-education) — thin groups are flagged low-power and the audit MUST be repeated on our own representative population.",
      "A >0.05 AUC gap between adequately-powered groups is flagged as a disparity to INVESTIGATE, not a verdict; small real gaps can also reflect subgroup label noise or case-mix, not model bias.",
      "This is the fairness gate named in the roadmap for any patient-facing monitoring-risk / profile use. Hispanic ethnicity was not in this extract; add it (+ intersectional cells) when available.",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — FAIRNESS / SUBGROUP AUDIT  (release gate; SHADOW)");
  console.log("  ───────────────────────────────────────────────────────────────");
  console.log(`  Subjects scored: ${pts.length.toLocaleString()}   overall AUC ${overallAuc.toFixed(3)}   (low-power = <${MIN_PER_CLASS} cases or controls)`);
  for (const d of dimensions) {
    console.log("");
    console.log(`  ${d.dimension.toUpperCase()}   AUC gap ${d.aucGapAcrossLevels ?? "–"}${d.disparityConcern ? "   ⚠ DISPARITY > 0.05 — investigate" : ""}`);
    console.log(`    ${"level".padEnd(16)} ${"n".padStart(7)}  ${"prev".padStart(5)}  ${"AUC".padStart(5)}  ${"slope".padStart(6)}`);
    for (const l of d.levels) {
      const aucStr = Number.isFinite(l.auc) ? l.auc.toFixed(3) : "  –  ";
      const slopeStr = Number.isFinite(l.calibrationSlope) ? l.calibrationSlope.toFixed(2) : "  –  ";
      console.log(`    ${l.level.padEnd(16)} ${l.n.toLocaleString().padStart(7)}  ${(l.prevalence * 100).toFixed(0).padStart(4)}%  ${aucStr.padStart(5)}  ${slopeStr.padStart(6)}${l.adequatePower ? "" : "  (low power)"}`);
    }
  }
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC fairness audit failed:", err);
  process.exitCode = 1;
}
