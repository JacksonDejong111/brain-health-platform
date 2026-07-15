import type { CalibrationSample, SignalOutcome } from "@dp/contracts";

/**
 * NACC UDS4 -> CalibrationSample ingestion (the calibration loop's public-dataset arm).
 *
 * Turns one NACC investigator-CSV row (one participant-VISIT) into a labeled {@link CalibrationSample}
 * the engine's `fitCalibration` already consumes, mirroring the prospective arm in `calibration-sample.ts`.
 * NACC supplies the reference LABEL (NACCUDSD) and the collectable-signal analogues; imaging/CSF are NOT
 * used (hard constraint) and speech stays with DementiaBank. See docs/nacc-mapping.md for the full map.
 *
 * CRITICAL HONESTY GATES (this is why the config carries `verified:false`):
 *  1. NACC MISSING-VALUE CODES ARE PER-VARIABLE. A blanket "88/99 = missing" is WRONG — e.g. a Trail
 *     Making time of 88 seconds is a real value, but 995/998 mean "physically unable / not administered".
 *     Every sentinel below is a PLACEHOLDER; reconcile it against uds4-rdd.csv before running on real data.
 *  2. The per-signal CUTOFFS that binarize a raw score into pos/neg are decision-analytic placeholders
 *     (NACCMOCA<26 is the one defensible published cutoff, Nasreddine 2005); the rest await sign-off per
 *     docs/analysis-plan.md.
 *  3. NACC is memory-clinic-ENRICHED -> its LRs transport but its base rate does NOT. Fit LRs here; keep
 *     a community prior and recompute PPV/NPV at the deployment prevalence (fitCalibration warns).
 *  4. SUBJECT-LEVEL, not row-level: dedupe to one visit per participant (see rowsToCalibrationSamples)
 *     or pseudo-replication inflates accuracy.
 *
 * `mapNaccRows` REFUSES to emit samples while `config.verified` is false, so unverified codes/cutoffs
 * can never silently feed the fitter (matches CLAUDE.md "don't fake data to pass").
 */

/** How one engine signal is derived from NACC variable(s): first present variable, missing-decode, cutoff. */
export interface NaccSignalMap {
  /** NACC variables in priority order; the first non-missing one drives the outcome. */
  variables: string[];
  /** Per-this-signal sentinel values meaning missing/not-administered -> DROP the signal (never model). PLACEHOLDER. */
  missingCodes: number[];
  /** Cutoff on the chosen variable. PLACEHOLDER unless noted. */
  cutoff: number;
  /** "below" -> pos when value < cutoff (impaired-low: recall, MoCA). "above" -> pos when value > cutoff (slow: trail seconds). */
  direction: "below" | "above";
  /** Provenance / cutoff justification for the audit trail. */
  note: string;
}

export interface NaccMappingConfig {
  /** MUST be true (every code + cutoff reconciled with uds4-rdd.csv + signed off) before use on real data. */
  verified: boolean;
  /** Subject key for the subject-level dedupe (NACC's participant id). */
  idVar: string;
  /** Visit-ordering variable so we can pick ONE visit per subject (e.g. latest). */
  visitOrderVar: string;
  label: {
    /** Cognitive-status variable = the ground-truth label. */
    udsdVar: string;
    /** NACCUDSD codings (RDD): 1 normal, 2 impaired-not-MCI, 3 MCI, 4 dementia. */
    normal: number;
    impairedNotMci: number;
    mci: number;
    dementia: number;
    /** Etiology flags for the degenerative-target refinement (mirrors CASE_BY_OUTCOME: reversible = non-case). */
    alzdVar: string; // NACCALZD (AD as presumptive cause)
    etprVar: string; // NACCETPR (primary etiology)
  };
  /**
   * "binary_udsd" (v1 per the plan): normal = non-case, MCI|dementia = case, impaired-not-MCI = EXCLUDE.
   * "degenerative": additionally treat MCI|dementia whose etiology is clearly non-degenerative as non-case.
   */
  labelMode: "binary_udsd" | "degenerative";
  /** Engine signal name -> its NACC derivation. Only signals fitCalibration consumes (cognitive/clock/speed). */
  signals: Record<string, NaccSignalMap>;
}

/**
 * The UDS4 mapping (docs/nacc-mapping.md) as executable config. verified:false -> PLACEHOLDER: variable
 * names come from the mapping doc, but the missing-codes and cutoffs MUST be checked against uds4-rdd.csv
 * and signed off before this is run on real NACC data.
 */
export const NACC_UDS4_MAPPING: NaccMappingConfig = {
  verified: false,
  idVar: "NACCID",
  visitOrderVar: "NACCVNUM",
  label: {
    udsdVar: "NACCUDSD",
    normal: 1,
    impairedNotMci: 2,
    mci: 3,
    dementia: 4,
    alzdVar: "NACCALZD",
    etprVar: "NACCETPR",
  },
  labelMode: "binary_udsd",
  signals: {
    // Global cognition -> the primary "thinking task positive" analogue. NACCMOCA is education-corrected;
    // <26 is the canonical published cutoff (Nasreddine et al. 2005). This is the one non-placeholder cutoff.
    cognitive: {
      variables: ["NACCMOCA", "NACCMMSE"],
      missingCodes: [-4, 88, 888, 95, 96, 97, 98],
      cutoff: 26,
      direction: "below",
      note: "MoCA<26 (Nasreddine 2005); falls back to MMSE (placeholder cutoff — see below). VERIFY MMSE fallback cutoff before use.",
    },
    // Visuospatial -> our clock signal. Benson figure copy; cutoff is a PLACEHOLDER.
    clock: {
      variables: ["UDSBENTC"],
      missingCodes: [-4, 88, 95, 96, 97, 98],
      cutoff: 15,
      direction: "below",
      note: "PLACEHOLDER cutoff for Benson copy (max 17); reconcile with RDD + sign-off.",
    },
    // Processing speed -> our speed signal. Trail Making A seconds; slower = impaired; cutoff PLACEHOLDER.
    speed: {
      variables: ["TRAILA"],
      missingCodes: [-4, 995, 996, 997, 998],
      cutoff: 78,
      direction: "above",
      note: "PLACEHOLDER cutoff for TMT-A seconds (age-dependent; ~78s is a common abnormal threshold). Sentinels 995-998 = unable/not-done. VERIFY.",
    },
  },
};

/** Parse a NACC cell to a number, or null if blank/non-numeric/missing-coded for that signal. */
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
    const n = numericOrNull(row[v], map.missingCodes);
    if (n === null) continue;
    const positive = map.direction === "below" ? n < map.cutoff : n > map.cutoff;
    return positive ? "pos" : "neg";
  }
  return null; // every candidate variable missing -> omit this signal (never impute), like fitCalibration
}

/**
 * The reference-standard label for a row: true = case (target = neurodegenerative MCI/dementia), false =
 * non-case, null = EXCLUDE (no usable label). Mirrors CASE_BY_OUTCOME in calibration-sample.ts.
 */
export function naccCaseStatus(row: Record<string, unknown>, config: NaccMappingConfig = NACC_UDS4_MAPPING): boolean | null {
  const udsd = numericOrNull(row[config.label.udsdVar], [-4]);
  if (udsd === null) return null;
  const L = config.label;
  if (udsd === L.normal) return false;
  if (udsd === L.impairedNotMci) return null; // ambiguous -> exclude (never impute a label)
  const impaired = udsd === L.mci || udsd === L.dementia;
  if (!impaired) return null;
  if (config.labelMode === "binary_udsd") return true;
  // degenerative mode: down-label a clearly non-degenerative/reversible etiology to non-case (like "reversible")
  const alzd = numericOrNull(row[L.alzdVar], [-4]);
  const degenerative = alzd === 1; // AD presumptive; extend with NACCETPR degenerative set when the RDD is in hand
  return degenerative ? true : false;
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
  if (Object.keys(signals).length === 0) return null; // no usable signal -> nothing to learn from

  // Autopsy subset (neuropathology present) is the top provenance tier; else clinical consensus (D1).
  const hasNp = row.NPFORMVER !== undefined && row.NPFORMVER !== "" && row.NPFORMVER !== null;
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
 * config is unverified, so unreconciled codes/cutoffs can never silently feed the fitter.
 */
export function mapNaccRows(
  rows: Array<Record<string, unknown>>,
  config: NaccMappingConfig = NACC_UDS4_MAPPING,
): { samples: CalibrationSample[]; warnings: string[]; subjects: number; skipped: number } {
  const warnings: string[] = [];
  if (!config.verified) {
    warnings.push(
      "NACC mapping config is verified:false — missing-value codes and cutoffs are PLACEHOLDERS not yet " +
        "reconciled with uds4-rdd.csv / signed off. Refusing to emit samples (set verified:true only after review).",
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
