/**
 * NACC UDS4 SUBTYPE + STAGE SEPARABILITY analysis — the honesty check BEFORE building any clinician-facing
 * "cognitive profile" panel. The product question: with the domains our deployed battery actually captures
 * (memory recall, naming, fluency, processing speed, executive/Trails-B, visuospatial/Benson), can we
 * legitimately give a clinician ANY estimate of (a) how ADVANCED the impairment is (stage) or (b) what TYPE
 * it looks like (AD vs vascular vs Lewy body vs FTLD)? If our domains don't separate these above chance —
 * or only separate them because sicker people score worse on everything (the severity confound) — then a
 * "profile consistent with X" panel would be dishonest and must not be built.
 *
 * This never outputs a diagnosis. It measures SEPARABILITY (AUC) on NACC's OWN reference labels:
 *   - STAGE:  CDRGLOB (global Clinical Dementia Rating; 0.5 very-mild, 1 mild, 2 moderate, 3 severe) and
 *             CDRSUM (sum of boxes, continuous). The actionable boundaries: MCI-level (0.5) vs dementia-range
 *             (>=1), and mild (1) vs moderate-severe (>=2).
 *   - TYPE:   NACCETPR primary etiologic diagnosis, among DEMENTIA cases (NACCUDSD=4): 1=AD, 2=LBD,
 *             8=Vascular, 6/7=FTLD. Pairwise held-out AUC, plus the SEVERITY-CONFOUND control (does the
 *             profile beat a severity-only model, i.e. is it shape or just "how bad?").
 *
 * Method mirrors the other runners: restricted DUA data is streamed where it lives; only a DE-IDENTIFIED
 * AGGREGATE is written (gitignored data/). Subject-level dedupe (latest visit — dx most settled). Held-out
 * (fit on a train split, score a held-out test split, subject-hashed) so numbers aren't self-fit-inflated.
 *
 * CAVEATS baked into the output: (1) CDR is derived partly FROM cognitive testing + informant/function, so
 * using cognitive tasks to predict CDR is partly circular and INFLATES staging AUC — a modest number at an
 * adjacent boundary is therefore a strong "we can't stage" signal. (2) NACC is memory-clinic ENRICHED +
 * spectrum-biased: absolute rates and class mixes do NOT transport to the community; the DIRECTION (do the
 * domains carry subtype/stage shape) is the transportable read. (3) Trail-B non-completion correlates with
 * severity/dysexecutive, so complete-case models lean toward the less impaired — reported N makes this visible.
 * SHADOW analysis, never applied; every downstream use is clinical-sign-off gated.
 *
 *   npm run subtype:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv" [outPath]
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { streamNaccCsv, naccNumericOrNull } from "./nacc-csv-stream.js";
import { auc, fitLogistic, predictLogistic, round } from "./nacc-stats.js";

const csvPath = process.argv[2] ?? process.env.NACC_CSV;
const outPath = process.argv[3] ?? process.env.NACC_OUT ?? "data/nacc-subtype.json";
if (!csvPath) {
  // eslint-disable-next-line no-console
  console.error('Usage: npm run subtype:nacc -w @dp/api -- "<path-to-investigator_nacc*.csv>" [outPath]');
  process.exit(1);
}

const ID_VAR = "NACCID";
const VISIT_VAR = "NACCVNUM";

// Oriented domain PROFILE features (what the deployed battery captures). `sign` orients each so a HIGHER
// oriented value = MORE impaired (lower cognition -> negate; slower Trail time -> keep). AUC is rank-based,
// so orientation is all that matters for the descriptive/per-signal views; the logistic standardizes.
const PROFILE = [
  { name: "memory", var: "MOCARECN", miss: [-4, 95, 96, 97, 98], sign: -1 }, // MoCA delayed recall (0-5)
  { name: "naming", var: "MINTTOTS", miss: [-4, 95, 96, 97, 98], sign: -1 }, // MINT confrontation naming (0-32)
  { name: "fluency", var: "ANIMALS", miss: [-4, 95, 96, 97, 98], sign: -1 }, // animal category fluency
  { name: "speed", var: "TRAILA", miss: [-4, 995, 996, 997, 998], sign: 1 }, // Trail Making A seconds
  { name: "executive", var: "TRAILB", miss: [-4, 995, 996, 997, 998], sign: 1 }, // Trail Making B seconds
  { name: "visuospatial", var: "UDSBENTC", miss: [-4, 95, 96, 97, 98], sign: -1 }, // Benson figure copy (0-17)
] as const;
// Severity controls (the "is it just how-bad?" comparator) + demographics.
const GLOBAL = { name: "global", var: "NACCMOCA", miss: [-4, 88, 99], sign: -1 } as const; // MoCA total (0-30)
const CDRSUM = "CDRSUM";
const CDRGLOB = "CDRGLOB";
const NACCUDSD = "NACCUDSD";
const NACCETPR = "NACCETPR";

const neededCols = new Set<string>([
  ID_VAR, VISIT_VAR, NACCUDSD, NACCETPR, CDRSUM, CDRGLOB, GLOBAL.var, ...PROFILE.map((p) => p.var),
]);

// Latest visit per subject (dx most settled) — subject-level, no pseudo-replication.
const latestBySubject = new Map<string, { order: number; row: Record<string, string> }>();

/** Deterministic FNV hash of the subject id -> stable ~30% held-out test split (subject-level). */
function isTest(id: string): boolean {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0) % 10 >= 7;
}

interface Subject {
  id: string;
  udsd: number | null;
  etpr: number | null;
  cdrglob: number | null;
  cdrsum: number | null;
  global: number | null;
  f: Record<string, number | null>; // oriented profile features (raw, oriented so higher = worse)
}

/** Standardize a feature list on a train subset, return a design-row builder (with intercept). */
function standardizer(train: Subject[], cols: string[], get: (s: Subject, c: string) => number | null) {
  const stats = cols.map((c) => {
    const xs = train.map((s) => get(s, c)).filter((x): x is number => x !== null);
    const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (xs.length || 1)) || 1;
    return { c, mean, sd };
  });
  const design = (s: Subject) => [1, ...cols.map((c) => { const st = stats.find((x) => x.c === c)!; return ((get(s, c) ?? st.mean) - st.mean) / st.sd; })];
  return { design };
}

/** Held-out logistic AUC for a binary label over the given feature columns (complete-case on those cols). */
function heldOutAuc(
  subjects: Subject[],
  label: (s: Subject) => 0 | 1 | null,
  cols: string[],
  get: (s: Subject, c: string) => number | null,
): { auc: number; trainN: number; testN: number; testPos: number } {
  const labeled = subjects
    .map((s) => ({ s, y: label(s) }))
    .filter((x): x is { s: Subject; y: 0 | 1 } => x.y !== null && cols.every((c) => get(x.s, c) !== null));
  const train = labeled.filter((x) => !isTest(x.s.id));
  const test = labeled.filter((x) => isTest(x.s.id));
  if (train.length < 20 || test.length < 10) return { auc: 0.5, trainN: train.length, testN: test.length, testPos: test.filter((x) => x.y === 1).length };
  const { design } = standardizer(train.map((x) => x.s), cols, get);
  const model = fitLogistic(train.map((x) => design(x.s)), train.map((x) => x.y));
  const preds = test.map((x) => predictLogistic(model.beta, design(x.s)));
  return { auc: round(auc(preds, test.map((x) => x.y)), 3), trainN: train.length, testN: test.length, testPos: test.filter((x) => x.y === 1).length };
}

const getProfile = (s: Subject, c: string): number | null => s.f[c] ?? null;
const profileCols = PROFILE.map((p) => p.name);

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
      if (!prev || order >= prev.order) latestBySubject.set(id, { order, row }); // keep LATEST
    },
    (n) => process.stderr.write(`  …${n.toLocaleString()} rows\n`),
  );

  const subjects: Subject[] = [];
  for (const { row } of latestBySubject.values()) {
    const f: Record<string, number | null> = {};
    for (const p of PROFILE) { const v = naccNumericOrNull(row[p.var], [...p.miss]); f[p.name] = v === null ? null : p.sign * v; }
    subjects.push({
      id: String(row[ID_VAR]),
      udsd: naccNumericOrNull(row[NACCUDSD], [-4]),
      etpr: naccNumericOrNull(row[NACCETPR], [88, 99]),
      cdrglob: naccNumericOrNull(row[CDRGLOB], [99]),
      cdrsum: naccNumericOrNull(row[CDRSUM], [99]),
      global: (() => { const v = naccNumericOrNull(row[GLOBAL.var], [...GLOBAL.miss]); return v === null ? null : GLOBAL.sign * v; })(),
      f,
    });
  }

  // ---------------------------------------------------------------------------------------------------
  // PART A — STAGING separability (CDR). Among impaired subjects with a valid CDR global.
  // ---------------------------------------------------------------------------------------------------
  const staged = subjects.filter((s) => s.cdrglob !== null && s.cdrglob >= 0.5); // impaired range only
  const stageCounts = { "0.5": 0, "1": 0, "2": 0, "3": 0 } as Record<string, number>;
  for (const s of staged) { const k = String(s.cdrglob); if (k in stageCounts) stageCounts[k]!++; }

  // Descriptive: does each domain worsen monotonically across CDR stages? (rank-based per-signal AUC for
  // "this stage-or-worse" is severity-tautological; instead report mean oriented feature by stage.)
  const stageProfile = ["0.5", "1", "2", "3"].map((k) => {
    const cell = staged.filter((s) => String(s.cdrglob) === k);
    const means: Record<string, number | null> = {};
    for (const c of profileCols) {
      const xs = cell.map((s) => s.f[c]).filter((x): x is number => x !== null && x !== undefined);
      means[c] = xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 2) : null;
    }
    return { stage: k, n: cell.length, meanOrientedFeature: means };
  });

  // Actionable adjacent-boundary separability (held-out, domain profile):
  const stageMciVsDementia = heldOutAuc(staged, (s) => (s.cdrglob === 0.5 ? 0 : s.cdrglob! >= 1 ? 1 : null), profileCols, getProfile);
  const stageMildVsModSevere = heldOutAuc(staged.filter((s) => s.cdrglob! >= 1), (s) => (s.cdrglob === 1 ? 0 : s.cdrglob! >= 2 ? 1 : null), profileCols, getProfile);

  // ---------------------------------------------------------------------------------------------------
  // PART B — TYPE separability (NACCETPR), among DEMENTIA cases. Pairwise held-out AUC + severity control.
  // ---------------------------------------------------------------------------------------------------
  const CLASS: Record<string, (etpr: number) => boolean> = {
    AD: (e) => e === 1,
    LBD: (e) => e === 2,
    Vascular: (e) => e === 8,
    FTLD: (e) => e === 6 || e === 7,
  };
  const demented = subjects.filter((s) => s.udsd === 4 && s.etpr !== null);
  const classCounts: Record<string, number> = {};
  for (const [name, pred] of Object.entries(CLASS)) classCounts[name] = demented.filter((s) => pred(s.etpr!)).length;
  const otherCount = demented.filter((s) => !Object.values(CLASS).some((p) => p(s.etpr!))).length;

  // For each pair AD-vs-X: profile model vs severity-only (CDRSUM + global cognition) vs profile+severity.
  const getSeverity = (s: Subject, c: string): number | null => (c === "cdrsum" ? s.cdrsum : c === "global" ? s.global : null);
  const getBoth = (s: Subject, c: string): number | null => (c === "cdrsum" || c === "global" ? getSeverity(s, c) : getProfile(s, c));
  const MIN_PER_CLASS = 60; // below this, a pairwise held-out AUC is too noisy to report as a finding
  const pairs: Array<Record<string, unknown>> = [];
  for (const other of ["Vascular", "LBD", "FTLD"]) {
    const inPair = demented.filter((s) => CLASS.AD!(s.etpr!) || CLASS[other]!(s.etpr!));
    const label = (s: Subject): 0 | 1 | null => (CLASS.AD!(s.etpr!) ? 0 : CLASS[other]!(s.etpr!) ? 1 : null); // 1 = the non-AD class
    const nAD = inPair.filter((s) => CLASS.AD!(s.etpr!)).length;
    const nOther = inPair.filter((s) => CLASS[other]!(s.etpr!)).length;
    const adequate = nAD >= MIN_PER_CLASS && nOther >= MIN_PER_CLASS;
    const profile = heldOutAuc(inPair, label, profileCols, getProfile);
    const severity = heldOutAuc(inPair, label, ["cdrsum", "global"], getSeverity);
    const both = heldOutAuc(inPair, label, [...profileCols, "cdrsum", "global"], getBoth);
    pairs.push({
      contrast: `AD_vs_${other}`, nAD, nOther, adequatePower: adequate,
      profileAuc: profile.auc, severityOnlyAuc: severity.auc, profilePlusSeverityAuc: both.auc,
      profileBeatsSeverity: round(profile.auc - severity.auc, 3),
      testN: profile.testN, note: adequate ? undefined : `class N below ${MIN_PER_CLASS} — held-out AUC is low-confidence, reported for completeness only`,
    });
  }

  // One-vs-rest: AD-etiology vs all other dementia etiologies (robustness view; larger N).
  const adVsRest = heldOutAuc(demented, (s) => (CLASS.AD!(s.etpr!) ? 0 : 1), profileCols, getProfile);
  const adVsRestSeverity = heldOutAuc(demented, (s) => (CLASS.AD!(s.etpr!) ? 0 : 1), ["cdrsum", "global"], getSeverity);

  // Descriptive profile-by-etiology (the interpretable table that would justify — or not — a profile panel).
  const typeProfile = Object.keys(CLASS).map((name) => {
    const cell = demented.filter((s) => CLASS[name]!(s.etpr!));
    const means: Record<string, number | null> = {};
    for (const c of profileCols) {
      const xs = cell.map((s) => s.f[c]).filter((x): x is number => x !== null && x !== undefined);
      means[c] = xs.length ? round(xs.reduce((a, b) => a + b, 0) / xs.length, 2) : null;
    }
    const cdr = cell.map((s) => s.cdrsum).filter((x): x is number => x !== null);
    return { etiology: name, n: cell.length, meanCdrSum: cdr.length ? round(cdr.reduce((a, b) => a + b, 0) / cdr.length, 2) : null, meanOrientedFeature: means };
  });

  const out = {
    generatedFromRowCount: dataRows,
    subjectsSeen: latestBySubject.size,
    profileFeatures: PROFILE.map((p) => ({ name: p.name, variable: p.var })),
    staging: {
      note: "CDRGLOB stages among impaired subjects (>=0.5). Held-out AUC uses the domain profile only.",
      cohortN: staged.length, stageCounts,
      profileByStage: stageProfile,
      mciVsDementiaRange: { boundary: "CDR 0.5 vs >=1", ...stageMciVsDementia },
      mildVsModerateSevere: { boundary: "CDR 1 vs >=2 (dementia-range only)", ...stageMildVsModSevere },
      circularityCaveat: "CDR is scored partly FROM cognition + informant/function -> predicting it from cognitive tasks is partly circular and INFLATES these AUCs. Treat a modest adjacent-boundary AUC as a strong 'cannot stage' signal.",
    },
    type: {
      note: "NACCETPR primary etiology among DEMENTIA cases (NACCUDSD=4). 1=AD, 2=LBD, 8=Vascular, 6/7=FTLD.",
      dementiaCasesWithEtiology: demented.length, classCounts, otherEtiologies: otherCount,
      pairwise: pairs,
      adVsRest: { note: "AD vs all other dementia etiologies", profileAuc: adVsRest.auc, severityOnlyAuc: adVsRestSeverity.auc, testN: adVsRest.testN },
      profileByEtiology: typeProfile,
      severityConfoundTest: "profileBeatsSeverity = profileAuc - severityOnlyAuc. If ~0 or negative, the 'separation' is just how-advanced (severity), NOT type shape -> a subtype panel would be dishonest. If clearly positive, the profile SHAPE carries type signal.",
    },
    provisional: [
      "SHADOW ANALYSIS — de-identified aggregate; never applied. Answers ONLY: do our captured domains separate stage/type above chance, and is any type-separation shape vs. just severity?",
      "This NEVER produces a diagnosis. Any downstream 'profile consistent with' surface is clinician-only, hedged, and clinical-sign-off gated (project brief constraints 2 + 5).",
      "CDR staging AUC is INFLATED by circularity (CDR partly derives from cognition/function). NACC is enriched + spectrum-biased: absolute rates + class mixes do NOT transport; direction does.",
      "Rare etiologies (LBD/FTLD/vascular) have small N here -> pairwise AUCs flagged low-power are for completeness, not findings. We cannot honestly subtype a class we barely observe.",
      "Trail-B non-completion correlates with severity/dysexecutive; complete-case models lean toward the less impaired (reported N shows the attrition).",
    ],
  };
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, JSON.stringify(out, null, 2));

  const pct = (x: number): string => x.toFixed(3);
  /* eslint-disable no-console */
  console.log("");
  console.log("  NACC UDS4 — CAN OUR DOMAINS SEPARATE STAGE / TYPE?  (honesty check; SHADOW; never a diagnosis)");
  console.log("  ──────────────────────────────────────────────────────────────────────────────────────────────");
  console.log(`  Subjects (latest visit)               : ${latestBySubject.size.toLocaleString()}`);
  console.log("");
  console.log("  PART A — STAGING (CDR global), impaired subjects only:");
  console.log(`    stage counts  0.5=${stageCounts["0.5"]}  1=${stageCounts["1"]}  2=${stageCounts["2"]}  3=${stageCounts["3"]}   (n=${staged.length.toLocaleString()})`);
  console.log(`    MCI-level (0.5) vs dementia-range (>=1)  held-out AUC ${pct(stageMciVsDementia.auc)}   (train ${stageMciVsDementia.trainN}/test ${stageMciVsDementia.testN})`);
  console.log(`    mild (1) vs moderate-severe (>=2)        held-out AUC ${pct(stageMildVsModSevere.auc)}   (train ${stageMildVsModSevere.trainN}/test ${stageMildVsModSevere.testN})`);
  console.log("    ! CDR staging AUC is inflated by circularity (CDR derives partly from cognition/function).");
  console.log("");
  console.log("  PART B — TYPE (NACCETPR primary etiology), dementia cases only:");
  console.log(`    class counts  AD=${classCounts.AD}  Vascular=${classCounts.Vascular}  LBD=${classCounts.LBD}  FTLD=${classCounts.FTLD}  other=${otherCount}   (n=${demented.length.toLocaleString()})`);
  for (const p of pairs as Array<{ contrast: string; profileAuc: number; severityOnlyAuc: number; profileBeatsSeverity: number; adequatePower: boolean; nAD: number; nOther: number }>) {
    console.log(`    ${p.contrast.padEnd(14)} profile AUC ${pct(p.profileAuc)}  vs severity-only ${pct(p.severityOnlyAuc)}  -> profile adds ${p.profileBeatsSeverity >= 0 ? "+" : ""}${p.profileBeatsSeverity.toFixed(3)}   ${p.adequatePower ? "" : "(LOW POWER)"}`);
  }
  console.log(`    AD vs rest     profile AUC ${pct(adVsRest.auc)}  vs severity-only ${pct(adVsRestSeverity.auc)}`);
  console.log("");
  console.log("  Mean oriented domain impairment by etiology (higher = worse; the 'profile shape' read):");
  console.log(`    ${"".padEnd(10)} ${profileCols.map((c) => c.slice(0, 6).padStart(7)).join("")}   CDR-SB`);
  for (const t of typeProfile) {
    console.log(`    ${t.etiology.padEnd(10)} ${profileCols.map((c) => (t.meanOrientedFeature[c] === null ? "   -  " : t.meanOrientedFeature[c]!.toFixed(1)).padStart(7)).join("")}   ${t.meanCdrSum ?? "-"}   (n=${t.n})`);
  }
  console.log("");
  for (const p of out.provisional) console.log(`  • ${p}`);
  console.log("");
  console.log(`  Wrote de-identified analysis -> ${outPath}  (${((Date.now() - started) / 1000).toFixed(1)}s)`);
  console.log("");
  /* eslint-enable no-console */
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("NACC subtype/stage analysis failed:", err);
  process.exitCode = 1;
}
