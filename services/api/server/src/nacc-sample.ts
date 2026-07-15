import type { CalibrationSample, SignalOutcome } from "@dp/contracts";

/**
 * NACC UDS4 -> CalibrationSample ingestion (the calibration loop's public-dataset arm).
 *
 * Turns one NACC investigator-CSV row (one participant-VISIT) into a labeled {@link CalibrationSample}
 * the engine's `fitCalibration` already consumes, mirroring the prospective arm in `calibration-sample.ts`.
 * NACC supplies the reference LABEL (NACCUDSD) and the collectable-signal analogues; imaging/CSF are NOT
 * used (hard constraint) and speech stays with DementiaBank. See docs/nacc-mapping.md for the full map.
 *
 * MISSING-VALUE CODES: reconciled against uds4-rdd.csv (the NACC Researcher's Data Dictionary) — the
 * `allowable_codes` column for each variable. They are now PER-VARIABLE (a signal's fallback variable can
 * be a different instrument on a different scale — MoCA vs MMSE — with different sentinels AND a different
 * cutoff), which the RDD makes unavoidable: e.g. NACCMOCA sentinels are 88/99/-4 while Trail-Making-A's
 * are the 3-digit 995-998/-4 (so an 88-second Trail time is a REAL value, not "missing").
 *
 * REMAINING HONESTY GATES (this is why the config still carries `verified:false`):
 *  1. CUTOFFS still need clinical sign-off. NACCMOCA<26 is the one defensible published cutoff
 *     (Nasreddine 2005); the Benson-copy and Trail-Making-A cutoffs are decision-analytic PLACEHOLDERS,
 *     and the MMSE-fallback codes+cutoff are CONVENTIONAL (the RDD row for NACCMMSE has blank
 *     allowable_codes, so they could not be RDD-confirmed). Sign off per docs/analysis-plan.md.
 *  2. The labelMode (which NACCUDSD/etiology values count as "case") is a CLINICAL decision — see
 *     naccCaseStatus. binary_udsd is the v1 default; degenerative mode is experimental + sign-off-gated.
 *  3. NACC is memory-clinic-ENRICHED -> its LRs transport but its base rate does NOT. Fit LRs here; keep
 *     a community prior and recompute PPV/NPV at the deployment prevalence (fitCalibration warns).
 *  4. SUBJECT-LEVEL, not row-level: dedupe to one visit per participant (see mapNaccRows) or
 *     pseudo-replication inflates accuracy.
 *
 * `mapNaccRows` REFUSES to emit samples while `config.verified` is false, so unverified cutoffs can never
 * silently feed the fitter (matches CLAUDE.md "don't fake data to pass").
 */

/** How ONE candidate NACC variable is turned into a pos/neg outcome: its own missing-decode + cutoff. */
export interface NaccVariableMap {
  /** NACC variable name (uds4-rdd.csv `variable_name`). */
  name: string;
  /** Sentinel values for THIS variable meaning missing/not-administered -> DROP the signal (never model).
   * Reconciled from the RDD `allowable_codes`; a value NOT in this list is a real measurement. */
  missingCodes: number[];
  /** Cutoff on this variable. */
  cutoff: number;
  /** "below" -> pos when value < cutoff (impaired-low: recall, MoCA). "above" -> pos when value > cutoff (slow: trail seconds). */
  direction: "below" | "above";
  /** Provenance / cutoff justification for the audit trail. */
  note: string;
}

/** How one engine signal is derived from NACC: candidate variables in priority order, each self-describing. */
export interface NaccSignalMap {
  /** The FIRST non-missing variable drives the outcome, using ITS OWN codes+cutoff (variables may differ
   * in scale, so codes and cutoff are per-variable, not shared across the list). */
  variables: NaccVariableMap[];
}

export interface NaccMappingConfig {
  /** MUST be true (every cutoff reconciled + signed off) before use on real data. Missing-value codes are
   * already RDD-reconciled; the outstanding blockers are the placeholder cutoffs + the labelMode (see above). */
  verified: boolean;
  /** Subject key for the subject-level dedupe (NACC's participant id). */
  idVar: string;
  /** Visit-ordering variable so we can pick ONE visit per subject (e.g. latest). */
  visitOrderVar: string;
  /** Autopsy-availability flag = the top provenance tier. RDD NACCAUTP: 0 No, 1 Yes, 8 not deceased. */
  autopsyVar: string;
  autopsyYesCode: number;
  label: {
    /** Cognitive-status variable = the ground-truth label. */
    udsdVar: string;
    /** NACCUDSD codings (RDD): 1 normal, 2 impaired-not-MCI, 3 MCI, 4 dementia, 8 behavioral-only. */
    normal: number;
    impairedNotMci: number;
    mci: number;
    dementia: number;
    /** NACCUDSD=8: "No cognitive impairment, only behavioral impairment" -> excluded in v1 (not a
     * cognitive case, not clearly normal). Kept explicit so the exclusion is auditable, not silent. */
    behavioralOnly: number;
    /** Etiology flags for the degenerative-target refinement (mirrors CASE_BY_OUTCOME: reversible = non-case). */
    alzdVar: string; // NACCALZD (AD as presumptive cause)
    etprVar: string; // NACCETPR (primary etiology)
    /** NACCETPR codes counted as neurodegenerative in `degenerative` labelMode. PLACEHOLDER set,
     * sign-off-gated. NOTE the open decision: 8 = "Vascular brain injury / vascular dementia" is
     * deliberately EXCLUDED here, but vascular dementia is non-reversible and arguably a screening target,
     * so binary_udsd (the v1 default) — which counts ALL MCI/dementia regardless of etiology — is the
     * safer router behavior. Resolve before using degenerative mode. */
    etprDegenerativeCodes: number[];
    /** NACCETPR sentinels: 88 = not cognitively impaired, 99 = missing/unknown. */
    etprMissingCodes: number[];
  };
  /**
   * "binary_udsd" (v1 per the plan): normal = non-case, MCI|dementia = case, impaired-not-MCI &
   * behavioral-only = EXCLUDE. Counts every MCI/dementia as a case regardless of etiology (the safe
   * default for a screening ROUTER — it still catches vascular, NPH, etc.).
   * "degenerative": additionally treat MCI|dementia whose etiology is clearly non-degenerative as non-case.
   */
  labelMode: "binary_udsd" | "degenerative";
  /** Engine signal name -> its NACC derivation, for single-variable signals (first non-missing variable wins). */
  signals: Record<string, NaccSignalMap>;
  /**
   * The `memory_pattern` fusion feature is COMPOUND (recall + recognition, not a single cutoff), so it has
   * its own derivation. It is the engine's highest-value discriminator (storage vs retrieval) yet NO
   * calibration source emits it today — NACC's recognition ladder can fill that gap.
   */
  memoryPattern: {
    /** Free delayed recall variable + its RDD sentinels; recall is "impaired" when < recallImpairedBelow. */
    recallVar: string;
    recallMissing: number[];
    recallImpairedBelow: number;
    /** Recognition variables [hits, correct-rejections] + sentinels; "preserved" when their sum >= recogPreservedAtLeast. */
    recogVars: [string, string];
    recogMissing: number[];
    recogPreservedAtLeast: number;
    note: string;
  };
}

/**
 * The UDS4 mapping (docs/nacc-mapping.md) as executable config. Missing-value codes are reconciled against
 * uds4-rdd.csv; `verified:false` because the CUTOFFS + labelMode still need sign-off (see the file header).
 */
export const NACC_UDS4_MAPPING: NaccMappingConfig = {
  verified: false,
  idVar: "NACCID",
  visitOrderVar: "NACCVNUM",
  autopsyVar: "NACCAUTP",
  autopsyYesCode: 1,
  label: {
    udsdVar: "NACCUDSD",
    normal: 1,
    impairedNotMci: 2,
    mci: 3,
    dementia: 4,
    behavioralOnly: 8,
    alzdVar: "NACCALZD",
    etprVar: "NACCETPR",
    // Neurodegenerative etiologies (RDD NACCETPR): 1 AD, 2 LBD, 3 MSA, 4 PSP, 5 CBD, 6 FTLD-MND,
    // 7 FTLD-other, 10 Down, 11 Huntington, 12 Prion, 32 CTE, 33 CAA, 34 LATE. 8 (vascular) is the open
    // decision noted above; 13-31 are TBI/psychiatric/reversible/medical -> non-degenerative here.
    etprDegenerativeCodes: [1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 32, 33, 34],
    etprMissingCodes: [88, 99],
  },
  labelMode: "binary_udsd",
  signals: {
    // Global cognition -> the primary "thinking task positive" analogue.
    cognitive: {
      variables: [
        {
          name: "NACCMOCA",
          missingCodes: [-4, 88, 99],
          cutoff: 26,
          direction: "below",
          note:
            "MoCA education-corrected total (0-30); <26 = impaired (Nasreddine et al. 2005 JAGS — the one " +
            "PUBLISHED, non-placeholder cutoff). RDD sentinels: 88 = item(s)/whole test not administered, " +
            "99 = education missing (score not education-correctable), -4 = not available.",
        },
        {
          name: "NACCMMSE",
          missingCodes: [-4, 88],
          cutoff: 24,
          direction: "below",
          note:
            "MMSE fallback (0-30); <24 = impaired (Folstein conventional). CAUTION: the RDD row for " +
            "NACCMMSE has BLANK allowable_codes, so these missing codes and this cutoff are CONVENTIONAL, " +
            "not RDD-confirmed — a remaining sign-off item. Different scale from MoCA -> its own cutoff " +
            "(do NOT reuse MoCA's 26).",
        },
      ],
    },
    // Visuospatial -> our clock signal. Benson figure copy; cutoff is a PLACEHOLDER.
    clock: {
      variables: [
        {
          name: "UDSBENTC",
          missingCodes: [-4, 95, 96, 97, 98],
          cutoff: 15,
          direction: "below",
          note:
            "Benson figure copy (0-17); lower = worse visuospatial. RDD sentinels: 95 = physical problem, " +
            "96 = cognitive/behavior problem, 97 = other problem, 98 = verbal refusal, -4 = not available. " +
            "Cutoff <15 is a PLACEHOLDER pending sign-off.",
        },
      ],
    },
    // Processing speed -> our speed signal. Trail Making A seconds; slower = impaired; cutoff PLACEHOLDER.
    speed: {
      variables: [
        {
          name: "TRAILA",
          missingCodes: [-4, 995, 996, 997, 998],
          cutoff: 78,
          direction: "above",
          note:
            "Trail Making A seconds (0-150); slower = worse. RDD sentinels are 3-DIGIT (995 = physical, " +
            "996 = cognitive/behavior, 997 = other, 998 = verbal refusal, -4 = NA), so a 2-digit time like " +
            "88s is a REAL value. Cutoff >78s is a PLACEHOLDER (TMT-A is strongly age-dependent) pending sign-off.",
        },
      ],
    },
    // Category (semantic) fluency. Our clinic battery collects animal fluency; NOT currently fused into the
    // tier — this fit measures its standalone discriminative value to inform a fusion decision (sign-off).
    fluency: {
      variables: [
        {
          name: "ANIMALS",
          missingCodes: [-4, 95, 96, 97, 98],
          cutoff: 15,
          direction: "below",
          note:
            "Animal (category) fluency — unique animals in 60s (0-77); fewer = worse. RDD sentinels: " +
            "95/96/97/98 (physical/cognitive/other/refusal), -4 = NA. Cutoff <15 is a PLACEHOLDER (fluency " +
            "is strongly age/education/language-dependent and should be NORMED, not a flat cutoff) pending sign-off.",
        },
      ],
    },
    // Executive / set-shifting = Trail Making B. Our battery collects TMT-B; NOT currently fused (its speed
    // component would double-count `speed`) — this fit measures the standalone B value (the B-minus-A contrast
    // is the executive-specific part; that needs the paired analysis + sign-off before fusing).
    executive: {
      variables: [
        {
          name: "TRAILB",
          missingCodes: [-4, 995, 996, 997, 998],
          cutoff: 180,
          direction: "above",
          note:
            "Trail Making B seconds (0-300; set-shifting/executive); slower = worse. 3-digit sentinels " +
            "995-998 + -4. Cutoff >180s is a PLACEHOLDER (age-dependent; 300 is a censoring ceiling) pending sign-off.",
        },
      ],
    },
    // Confrontation naming / anomia = MINT. There is NO naming task in the product yet — this fit measures
    // whether the domain carries signal, informing the sign-off-gated decision to add one (see docs/nacc-mapping.md §5).
    naming: {
      variables: [
        {
          name: "MINTTOTS",
          missingCodes: [-4, 95, 96, 97, 98],
          cutoff: 26,
          direction: "below",
          note:
            "Multilingual Naming Test total (0-32; confrontation naming/anomia); fewer = worse. RDD " +
            "sentinels 95-98 + -4. Cutoff <26 is a PLACEHOLDER pending sign-off.",
        },
      ],
    },
  },
  memoryPattern: {
    recallVar: "CERADJ6REC",
    recallMissing: [-4, 88, 95, 96, 97, 98],
    recallImpairedBelow: 5,
    recogVars: ["CERADJ7YES", "CERADJ7NO"],
    recogMissing: [-4, 88, 95, 96, 97, 98],
    recogPreservedAtLeast: 18,
    note:
      "Storage-vs-retrieval contrast from the CERAD word list (UDS4 C2): free delayed recall (CERADJ6REC, " +
      "0-10) + recognition (CERADJ7YES hits + CERADJ7NO correct-rejections, 0-20). Emitted ONLY when recall " +
      "is impaired (< recallImpairedBelow): recognition preserved (sum >= recogPreservedAtLeast) = RETRIEVAL " +
      "pattern (neg, points to non-AD/normal); recognition still failed = STORAGE pattern (pos, AD-specific). " +
      "Mirrors the engine's memory_pattern (intact recall -> no signal, not fused). Rey-administered " +
      "participants (VERBALTEST=1) have no CERAD -> dropped, never imputed. ALL cutoffs PLACEHOLDER pending sign-off.",
  },
};

/** Parse a NACC cell to a number, or null if blank/non-numeric/missing-coded for that variable. */
function numericOrNull(raw: unknown, missingCodes: number[]): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : Number(String(raw).trim());
  if (!Number.isFinite(n)) return null;
  if (missingCodes.includes(n)) return null; // decoded missing -> no signal (never model the sentinel)
  return n;
}

/** Derive one signal's pos/neg outcome from a row, or null when no usable (non-missing) variable is present. */
function signalOutcome(row: Record<string, unknown>, map: NaccSignalMap): SignalOutcome | null {
  for (const v of map.variables) {
    const n = numericOrNull(row[v.name], v.missingCodes);
    if (n === null) continue;
    const positive = v.direction === "below" ? n < v.cutoff : n > v.cutoff;
    return positive ? "pos" : "neg";
  }
  return null; // every candidate variable missing -> omit this signal (never impute), like fitCalibration
}

/**
 * Compound `memory_pattern` signal: storage vs retrieval, from recall + recognition. Emitted ONLY when
 * recall is impaired (parity with the engine, which fuses memory_pattern only as storage/retrieval — an
 * intact recall yields no signal). "pos" = storage (AD-specific, recognition did NOT rescue); "neg" =
 * retrieval (recognition preserved). null when recall is intact, missing, or recognition is uninterpretable.
 */
function naccMemoryPattern(row: Record<string, unknown>, config: NaccMappingConfig): SignalOutcome | null {
  const mp = config.memoryPattern;
  const recall = numericOrNull(row[mp.recallVar], mp.recallMissing);
  if (recall === null) return null; // recall not administered / not interpretable -> no signal
  if (recall >= mp.recallImpairedBelow) return null; // recall intact -> "intact" pattern, not fused
  const hits = numericOrNull(row[mp.recogVars[0]], mp.recogMissing);
  const crej = numericOrNull(row[mp.recogVars[1]], mp.recogMissing);
  if (hits === null || crej === null) return null; // recognition not interpretable -> drop (never impute)
  const preserved = hits + crej >= mp.recogPreservedAtLeast;
  return preserved ? "neg" : "pos"; // preserved = retrieval (non-AD); failed = storage (AD-specific)
}

/** The NACC columns the mapping actually reads — so a streaming runner extracts only these (not all 1737). */
export function naccNeededColumns(config: NaccMappingConfig = NACC_UDS4_MAPPING): string[] {
  const cols = new Set<string>([
    config.idVar,
    config.visitOrderVar,
    config.autopsyVar,
    config.label.udsdVar,
    config.label.alzdVar,
    config.label.etprVar,
  ]);
  for (const sig of Object.values(config.signals)) for (const v of sig.variables) cols.add(v.name);
  cols.add(config.memoryPattern.recallVar);
  for (const v of config.memoryPattern.recogVars) cols.add(v);
  return [...cols];
}

/**
 * The reference-standard label for a row: true = case (target = neurodegenerative MCI/dementia), false =
 * non-case, null = EXCLUDE (no usable label). Mirrors CASE_BY_OUTCOME in calibration-sample.ts.
 */
export function naccCaseStatus(row: Record<string, unknown>, config: NaccMappingConfig = NACC_UDS4_MAPPING): boolean | null {
  const L = config.label;
  const udsd = numericOrNull(row[L.udsdVar], [-4]);
  if (udsd === null) return null; // blank / NA -> no label
  if (udsd === L.normal) return false;
  if (udsd === L.impairedNotMci) return null; // ambiguous -> exclude (never impute a label)
  if (udsd === L.behavioralOnly) return null; // behavioral-only impairment, cognition intact -> exclude
  const impaired = udsd === L.mci || udsd === L.dementia;
  if (!impaired) return null; // any unrecognized code -> exclude, never impute
  if (config.labelMode === "binary_udsd") return true; // v1: all MCI/dementia are cases (router-safe)
  // degenerative mode (EXPERIMENTAL, sign-off-gated): down-label a clearly non-degenerative etiology to
  // non-case. Prefer the primary-etiology variable; fall back to the AD flag when etiology is missing.
  const etpr = numericOrNull(row[L.etprVar], L.etprMissingCodes);
  if (etpr !== null) return L.etprDegenerativeCodes.includes(etpr);
  const alzd = numericOrNull(row[L.alzdVar], [-4, 8]); // 8 = no cognitive impairment
  return alzd === 1;
}

/** Map ONE NACC row (participant-visit) to a CalibrationSample, or null if unlabeled / no usable signal. */
export function naccRowToCalibrationSample(row: Record<string, unknown>, config: NaccMappingConfig = NACC_UDS4_MAPPING): CalibrationSample | null {
  const caseStatus = naccCaseStatus(row, config);
  if (caseStatus === null) return null;

  const signals: Record<string, SignalOutcome> = {};
  for (const [name, map] of Object.entries(config.signals)) {
    const outcome = signalOutcome(row, map);
    if (outcome) signals[name] = outcome;
  }
  const mp = naccMemoryPattern(row, config); // compound signal (recall + recognition)
  if (mp) signals.memory_pattern = mp;
  if (Object.keys(signals).length === 0) return null; // no usable signal -> nothing to learn from

  // Autopsy subset (NACCAUTP=1) is the top provenance tier; else clinical consensus (D1). NB: NPFORMVER is
  // NOT usable for this — it is -4 ("not available") for most rows, so a non-empty check tags everyone.
  const hasNp = numericOrNull(row[config.autopsyVar], []) === config.autopsyYesCode;
  return {
    caseStatus,
    referenceStandard: hasNp ? "autopsy_neuropathology" : "clinical_consensus",
    signals,
    source: "NACC",
  };
}

/**
 * Map MANY NACC rows to CalibrationSamples with SUBJECT-LEVEL dedupe (one visit per participant — the
 * latest labeled visit — so a longitudinal cohort does not pseudo-replicate). Refuses to emit while the
 * config is unverified, so unreconciled cutoffs can never silently feed the fitter.
 */
export function mapNaccRows(
  rows: Array<Record<string, unknown>>,
  config: NaccMappingConfig = NACC_UDS4_MAPPING,
): { samples: CalibrationSample[]; warnings: string[]; subjects: number; skipped: number } {
  const warnings: string[] = [];
  if (!config.verified) {
    warnings.push(
      "NACC mapping config is verified:false — missing-value codes are RDD-reconciled, but the CUTOFFS " +
        "(Benson copy, TMT-A, MMSE fallback) and the labelMode still need clinical sign-off. Refusing to " +
        "emit samples (set verified:true only after that review).",
    );
    return { samples: [], warnings, subjects: 0, skipped: rows.length };
  }

  // Keep one row per subject: the highest visit-order (latest). Ties/absent order -> last seen.
  const latestBySubject = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const id = String(row[config.idVar] ?? "");
    if (!id) continue;
    const prev = latestBySubject.get(id);
    if (!prev) { latestBySubject.set(id, row); continue; }
    const order = Number(row[config.visitOrderVar] ?? 0);
    const prevOrder = Number(prev[config.visitOrderVar] ?? 0);
    if (order >= prevOrder) latestBySubject.set(id, row);
  }

  const samples: CalibrationSample[] = [];
  let skipped = 0;
  for (const row of latestBySubject.values()) {
    const s = naccRowToCalibrationSample(row, config);
    if (s) samples.push(s); else skipped++;
  }
  if (samples.length > 0) {
    warnings.push(
      `NACC is enriched-prevalence: ${samples.filter((s) => s.caseStatus).length}/${samples.length} cases. Use the ` +
        "fitted LRs, NOT this base rate — recompute PPV/NPV at the community deployment prevalence.",
    );
  }
  return { samples, warnings, subjects: latestBySubject.size, skipped };
}
