/**
 * Maps the clinical questionnaire's self-report answers onto the deterministic engine, exactly like
 * the conversational flow does — the LLM is not involved. Produces the risk tier, pre/post-test
 * probability, and the contributing-factor trace that the doctor dashboard presents as the analysis.
 *
 * MEMORY TASK — Dubois Five-Word Test (FWT) paradigm. The five words are encoded *with semantic
 * category cues* (controlled encoding), an immediate cued recall confirms they were learned, and after
 * a delay the patient does delayed FREE recall followed by CUED recall (the category is given for
 * words not recalled freely). The signature readout is storage-vs-retrieval: if a category cue rescues
 * a forgotten word, it's a *retrieval* problem (less specific for AD); if the word is lost even with
 * the cue, it's a *storage* deficit — the amnestic/Alzheimer's pattern. This is a recognized instrument
 * rather than an ad-hoc list, which is what clinical reviewers expect.
 *
 * CATEGORY FLUENCY ("name as many animals as you can") is an independent, language-light signal scored
 * against age/education-adjusted norms.
 *
 * ALL cutoffs and word content here are PLACEHOLDERS pending clinician + localization review. Only the
 * delayed total-recall positivity feeds the Bayesian tier today; the encoding score, the storage/
 * retrieval pattern, and fluency are scored, reported to the clinician, and ride in the trace as
 * SUPPLEMENTARY signals — folding them into the tier needs calibrated likelihood ratios + sign-off.
 */
import {
  computePostTest,
  computePrognosis,
  computeCognitiveProfile,
  explainScreening,
  insightDiscrepancy,
  type Prognosis,
  type CognitiveProfile,
  type ScreeningTrace,
} from "@dp/scoring";
import { assessFormSafety } from "@dp/safety";
import { getFwtConfig, getInstrumentsConfig, getPrognosisConfig, getCognitiveProfileConfig } from "@dp/config";
import type { AgeBand, CardiometabolicCode, FusionSignal, InsightDiscrepancy, Intake, SafetyAssessment, Tier, Zone } from "@dp/contracts";

export interface QuestionnaireAnswers {
  sex?: "M" | "F" | "other";
  educationYears?: number;
  memoryConcern?: "none" | "mild" | "definite";
  familyHistory?: "yes" | "no";
  functionalDifficulty?: "none" | "one" | "multi";
  conditions?: string[];
  hearing?: "untreated" | "ok";
  phq2LittleInterest?: number;
  phq2Down?: number;
  /**
   * SAFETY-RELEVANT form responses (rule-based safety, deterministic — NOT the LLM). Sudden-onset
   * neurological change (acute-neuro gate) and new difficulty / unsafe moments driving or operating
   * machinery (operating-safety) route to a safety path and persist to the clinician handoff. `selfHarm`
   * is only ever present when the sign-off-gated self-harm item is enabled (the handling pipeline exists
   * regardless). Mood uses the PHQ-2 above.
   */
  acuteOnset?: boolean;
  operatingConcern?: boolean;
  selfHarm?: boolean;
  /** FWT immediate cued recall (controlled encoding), one answer per category index. */
  immediateCued?: string[];
  /** FWT delayed FREE recall: the words typed from memory (any order). */
  freeRecall?: string[];
  /** FWT delayed CUED recall: one answer per category index (category prompt given). */
  delayedCued?: string[];
  /**
   * MEMORY RECOGNITION trial (brief v3): the words the patient selected as "seen before" from a mixed
   * list of the 5 targets + 5 semantically-matched distractors. Recognition that rescues a failed free
   * recall points to a RETRIEVAL problem (non-AD); recognition that stays impaired is the STORAGE
   * pattern (AD-specific). Recorded separately from recall so the pattern is a fusion feature, not a gate.
   */
  recognition?: string[];
  /**
   * CLOCK-DRAWING task (brief v3): stroke-level capture (visuospatial + executive). Real clock scoring
   * (number placement, hand accuracy, spatial layout) is a deferred vision-model step — like the speech
   * classifier — so today we derive a conservative attempt/degeneracy heuristic from the strokes and
   * PERSIST the raw stroke features for that future scorer. `strokes` is a list of pen-down paths; each
   * point carries device-normalized coords + a timestamp (ms from task start) so hesitations/pen-lifts
   * are recoverable.
   */
  clock?: {
    strokes?: Array<Array<{ x: number; y: number; t: number }>>;
    /** Canvas dimensions the coords were captured in (for coverage). */
    width?: number;
    height?: number;
    /** Total time on the clock task, ms. */
    elapsedMs?: number;
  };
  /**
   * PROCESSING-SPEED task (SDMT-style symbol matching). The patient answers each shown symbol with its
   * matching digit as fast as they can. The ENGINE (not the client) scores each response against the
   * token's symbol->digit key. This is the vascular/subcortical/mixed detector a memory test can't see,
   * and it is gaming-resistant because it's speeded.
   */
  speed?: {
    responses?: Array<{ symbol: string; answer: number; t?: number }>;
    elapsedMs?: number;
  };
  /**
   * TRAIL MAKING TEST (executive / set-shifting). TMT-A taps numbers 1..N in order; TMT-B alternates
   * number/letter 1->A->2->B. The client captures the RAW tap sequence (target label + timestamp); the
   * ENGINE validates it against the required order (recomputed from config) + times it (constraint 4).
   */
  trail?: {
    a?: { taps?: Array<{ id: string; t: number }>; elapsedMs?: number };
    b?: { taps?: Array<{ id: string; t: number }>; elapsedMs?: number };
  };
  /** CATEGORY FLUENCY: the animal names the patient produced within the time limit. */
  fluencyAnimals?: string[];
  /**
   * NAMING (confrontation / responsive — word-finding / anomia). One answer per shown item, in the SAME
   * order the client received them from `namingSpecForToken` (the order is token-seeded, so the engine
   * re-derives it and scores positionally — the client is never told the target). Voice- or text-answered.
   */
  naming?: string[];
  /** Time (ms) the patient spent on the delayed FREE recall step — an unusually long time can indicate
   *  looking the words up (unsupervised setting), so it flags session validity, not a low score. */
  freeRecallElapsedMs?: number;
  /** Encode->delayed-recall gap (ms). An implausibly short delay means the "delayed" recall isn't truly
   *  delayed — a validity flag, not a low score. Removes the old patient-paced-delay confound. */
  delayMs?: number;
  /** Response latencies per recall/recognition task (Priority 3): captured client-side as time-on-task +
   *  time-to-first-response. Keyed immediate/free/cued/recognition. Stored as a process feature. */
  latencies?: Record<string, { elapsedMs?: number; firstResponseMs?: number | null }>;
  /** Language the patient took the questionnaire in (en/es/fr/de) — selects the word set to score against. */
  lang?: string;
}

export interface QuestionnaireResult {
  tier: Tier;
  zone: Zone;
  preTestProb: number;
  postTestProb: number;
  testPositive: boolean;
  /**
   * Dubois FWT readout — FCSRT-style DISCRIMINATING features, not just "words correct" (Priority 2).
   * Each is a separate derived value the clinician sees and that can feed the fusion model once
   * calibrated LRs exist (folding them into the tier needs sign-off, like the other supplementary
   * signals). Interpretation of each (which direction is AD-typical) is a calibration/clinical matter.
   */
  memory: {
    encoding: number; // immediate cued recall correct (0-5) — was it learned?
    freeRecall: number; // delayed FREE recall (0-5), before any cue
    totalRecall: number; // delayed free + cued recovery (0-5) — drives the tier
    cuedRecovery: number; // words missed freely but recovered by the category CUE (= the cued-recall count)
    cueingBenefit: number; // cued minus free (= cuedRecovery); large benefit + poor free recall is the retrieval signature
    cueingIndex: number | null; // ISC = cuedRecovery / (words missed freely); high = cue rescues, low = it doesn't. Null if nothing missed freely.
    intrusions: number; // words produced (free or cued) that were NEVER on the list — a specific error type
    recognitionMinusRecall: number | null; // recall-vs-recognition gap = recognition hits - totalRecall. Null if no recognition trial.
    max: number;
    pattern: "intact" | "retrieval" | "storage";
  };
  /** Category fluency vs an age/education-adjusted normative reference (supplementary). Null if not run. */
  fluency: {
    count: number;
    expectedMean: number;
    sd: number;
    z: number;
    band: "within" | "borderline" | "below";
  } | null;
  /**
   * Confrontation/responsive NAMING (anomia) vs age/education norms (supplementary; NOT fused into the tier,
   * like fluency). `count` correctly named of `total` shown. Null if not run / language not localized. NACC
   * flagged naming as high-value (MINT LR+ ~7.5); content + norms are PLACEHOLDERS pending our own norming.
   */
  naming: {
    count: number;
    total: number;
    expectedMean: number;
    sd: number;
    z: number;
    band: "within" | "borderline" | "below";
  } | null;
  /**
   * Prognostic MONITORING risk (universal/longitudinal layer) — a RELATIVE stratum (low/typical/elevated)
   * for people who screen NORMAL, used to personalize the re-screen CADENCE. CLINICIAN-ONLY (rides in the
   * firewalled result; never patient-facing), never a probability or diagnosis. null unless the screen ruled
   * out. SHADOW/placeholder pending clinical sign-off + calibration on our own outcomes; approach validated
   * by the NACC longitudinal conversion analysis (docs/nacc-mapping.md §9).
   */
  monitoringRisk: Prognosis | null;
  /**
   * CLINICIAN-ONLY cognitive-profile read — a description of WHERE the impairment falls (the profile SHAPE):
   * a coarse two-way lean (cortical-amnestic vs subcortical/dysexecutive) + the per-domain impairment. NOT a
   * diagnosis, subtype determination, or stage (Brief constraints 2 + 5); decision support to inform the
   * clinician's differential. Rides in the firewalled result (never patient-facing). null unless the screen
   * showed impairment (the complement of monitoringRisk, which applies to clean rule-outs). PLACEHOLDER
   * pending clinical sign-off + own-data calibration; approach validated by the NACC subtype-separability
   * analysis (docs/nacc-mapping.md §11).
   */
  cognitiveProfile: CognitiveProfile | null;
  mood: { phq2: number; positive: boolean };
  /**
   * Rule-based safety assessment of the form responses (deterministic; NOT the LLM). Fired flags persist
   * here (in clinic_screenings.result, firewalled) and surface to the clinician; `response` carries the
   * reviewed patient-facing copy + localized crisis resources for the highest-priority category (null if
   * none). ORTHOGONAL to the dementia tier — a safety flag never changes the score.
   */
  safety: SafetyAssessment;
  /**
   * Decision support for the RULE-OUT goal (keep the worried-well out of the clinic safely). These
   * are SUPPLEMENTARY and never change the deterministic tier — they explain it and shape the
   * clinician recommendation. All thresholds/copy are PLACEHOLDERS pending clinical sign-off.
   *
   * moodLikelyExplanation: objective screen normal + high self-concern + a positive mood screen →
   * the worry is more likely mood/anxiety-driven than dementia (the commonest worried-well profile).
   * Uses PHQ-2 today; adding GAD-2 (anxiety) + a sleep item would sharpen it (sign-off needed).
   */
  moodLikelyExplanation: boolean;
  /**
   * (B) The worried-well signature: high self-concern but a normal objective screen and no informant
   * concern — the discordance that distinguishes the worried-well from early dementia (which usually
   * shows informant concern the patient downplays). Raises rule-out confidence. informantConcern is
   * always false on a self-screen today; kept so informant input can flip it later.
   */
  worriedWell: { concernHigh: boolean; objectiveNormal: boolean; informantConcern: boolean; isPattern: boolean };
  /**
   * Self-vs-informant awareness discrepancy (brief v3 — the reduced-insight / denial case that catches
   * the person who does NOT report their own decline). `informant` is null at self-screen scoring time
   * (no informant yet); when the clinician records the informant AD8 the endpoint patches this with the
   * real contrast and flips worriedWell.informantConcern. SUPPLEMENTARY — surfaced to the clinician, NOT
   * fused into the tier (pending calibration + sign-off; scoring.v0_1.json fusion.lr_insight_discrepancy).
   */
  insightDiscrepancy: InsightDiscrepancy;
  /**
   * (C) Session validity. If the five words weren't reliably ENCODED (poor immediate cued recall) or
   * a sensory confound (untreated hearing) is present, a "positive" delayed recall is uninterpretable
   * — the safe action is a re-test, not a referral. Keeps test artifact out of the "invite in" bucket.
   */
  validity: { flags: string[]; quality: "ok" | "low" };
  /**
   * (A–C) Decision-oriented recommendation for the clinician's real question — does this person need to
   * come in? Derived from the zone + the rule-out signals; does NOT change the tier. Mapping + copy are
   * PLACEHOLDERS pending clinical sign-off.
   *   retest           — uninterpretable/low-quality session; re-screen before deciding
   *   reassure_monitor — normal screen; reassure + remote monitoring, no visit
   *   reassure_mood    — normal screen, likely mood-driven; reassure re: dementia + offer mood support
   *   primary_care     — some signal; primary-care first-line workup (bloods, meds, mood), not specialist
   *   clinical_review  — warrants prompt in-person clinical review
   */
  recommendation: "retest" | "reassure_monitor" | "reassure_mood" | "primary_care" | "clinical_review";
  /**
   * Multi-domain cognitive assessment (brief v3). Per-domain SCORES — each is an independent
   * observation, NOT a pass/fail gate. The scores below drive the fusion features in `fusionSignals`,
   * which are what actually update the single deterministic model. All cutoffs are PLACEHOLDERS
   * pending clinical sign-off.
   */
  domains: {
    memory: {
      /** Delayed total recall (free + cued), 0-5. */
      recall: number;
      max: number;
      /** Recognition trial (null when not administered). */
      recognition: {
        hits: number; // targets correctly recognized (0-5)
        falseAlarms: number; // distractors wrongly endorsed
        discrimination: number; // hits - falseAlarms
        max: number;
        preserved: boolean; // recognition rescued (retrieval pattern) vs stayed impaired (storage)
      } | null;
      /**
       * The storage/retrieval FUSION feature fed to the model — set ONLY when recall is impaired AND
       * a recognition trial was administered ("storage" = AD-specific, "retrieval" = non-AD). Null
       * otherwise (nothing fused).
       */
      fusionPattern: "storage" | "retrieval" | null;
    };
    /** Clock-drawing task (visuospatial + executive). Null when not administered. */
    visuospatial: {
      administered: boolean;
      attempted: boolean;
      strokeCount: number;
      pointCount: number;
      elapsedMs: number | null;
      hesitations: number;
      /** Bounding-box ink coverage as a fraction of the canvas (0-1). */
      coverage: number;
      /**
       * PLACEHOLDER heuristic outcome fed to the model: "pos" only on a degenerate attempt, "neg" on a
       * plausible attempt, null when not attempted (missing, never imputed). Real clock scoring is a
       * deferred vision model; these stroke features are captured for it.
       */
      fusionOutcome: "pos" | "neg" | null;
      /** The target time the patient was asked to draw (varies per session; captured for the future
       *  vision-model scorer to grade the drawn hands against). */
      targetTime?: { h: number; m: number };
    } | null;
    /** Processing speed (SDMT-style symbol matching). Null when not administered. */
    processingSpeed: {
      administered: boolean;
      attempted: number; // responses given
      correct: number; // correct against the key
      expected: number; // age/education-normed expected correct
      z: number; // (correct - expected) / sd
      elapsedMs: number | null;
      /**
       * Fusion feature: "pos" when slowed for age/education (z <= cutoff), "neg" on a normal-speed
       * attempt, null when too few responses to interpret (missing, never imputed).
       */
      fusionOutcome: "pos" | "neg" | null;
    } | null;
    /**
     * Trail Making Test (executive / set-shifting). Null when not administered. The FUSED executive signal
     * is the B-minus-A CONTRAST (`contrastOutcome`), which isolates set-shifting from raw speed so it does
     * NOT double-count the SDMT processing-speed signal — NACC UDS4 incremental validity showed it adds
     * decisively beyond the fused memory+speed set (docs/nacc-mapping.md §10). The raw-Trail-B interpretation
     * (`z` / `fusionOutcome`) stays supplementary display only (its speed component overlaps SDMT).
     * The fused contrast LR is a DOWN-WEIGHTED placeholder pending calibration + clinical sign-off.
     */
    executive: {
      administered: boolean;
      aSeconds: number | null; // TMT-A completion time (speed baseline)
      bSeconds: number | null; // TMT-B completion time (set-shifting)
      bMinusA: number | null; // executive contrast, isolates set-shifting from raw speed
      aErrors: number;
      bErrors: number;
      completedB: boolean;
      expectedBSeconds: number; // age/education-normed expected TMT-B time
      z: number | null; // raw TMT-B: (bSeconds - expected) / sd — higher = slower = worse
      fusionOutcome: "pos" | "neg" | null; // raw-B interpretation — supplementary display only (never fused)
      expectedBMinusASeconds: number | null; // age-normed expected B-A contrast time
      contrastZ: number | null; // (bMinusA - expected) / sd — the executive contrast, isolated from speed
      contrastOutcome: "pos" | "neg" | null; // the FUSED executive signal (null when B not completed)
    } | null;
    /** Cross-domain coherence feature: multiple domains impaired in a consistent way (more specific than any one). */
    coherentProfile: boolean;
  };
  /** The independent signals actually fused into the post-test update (the domain scores feeding the model). */
  fusionSignals: FusionSignal[];
  /**
   * Process, not just answer (Priority 3): per-task response latencies (time-on-task + time-to-first-
   * response) for the recall/recognition tasks. A structured process feature stored on the (firewalled)
   * result. Supplementary — a candidate fusion input once calibrated (slower = generally worse). The
   * Trail Making completion-time/error features and clock stroke dynamics live in `domains` (executive /
   * visuospatial); those already capture the "how", so this fills the remaining recall/recognition gap.
   */
  latencies: Record<string, { elapsedMs: number | null; firstResponseMs: number | null }>;
  trace: ScreeningTrace;
}

// ---- Clinical cutoffs + stimulus content: single source of truth is @dp/config (Brief constraint 9). ----
// All PLACEHOLDER pending clinician + localization sign-off; loaded once from the versioned FWT config
// so a reviewer can approve/calibrate them without a code change.
const FWT = getFwtConfig();
const TOTAL_RECALL_POSITIVE_AT_MOST = FWT.recall.total_recall_positive_at_most;
const FREE_RECALL_INTACT_AT_LEAST = FWT.recall.free_recall_intact_at_least;
const ENCODING_VALID_AT_LEAST = FWT.recall.encoding_valid_at_least;
const RECOGNITION_INTACT_AT_LEAST = FWT.recognition.intact_at_least;
const RECOGNITION_MAX_FALSE_ALARMS = FWT.recognition.max_false_alarms;
const CLOCK_MIN_POINTS = FWT.clock.min_points;
const CLOCK_MIN_COVERAGE = FWT.clock.min_coverage;
const CLOCK_HESITATION_GAP_MS = FWT.clock.hesitation_gap_ms;
/** Free-recall time above this (ms) flags a possible unsupervised lookup — a validity heuristic that
 *  flips the recommendation to "retest", so per audit M20 it now lives in versioned config with the
 *  other validity constants (value unchanged; PLACEHOLDER pending clinical review). */
const RECALL_SUSPICIOUS_MS = FWT.validity.recall_suspicious_ms;
/** Encode->delayed-recall gap below this (ms) makes the "delayed" recall not truly delayed — a validity
 *  flag (not a low score); relocated to config (audit M20). PLACEHOLDER pending calibration. */
const DELAY_MIN_MS = FWT.validity.delay_min_ms;
/** PHQ-2 positive-screen cutoff (audit L14): the published PHQ-2 standard, sourced from the instruments
 *  config (`instruments.phq2.cutoff`) instead of a literal — a positive mood screen is a routing gate. */
const PHQ2_POSITIVE_CUTOFF = getInstrumentsConfig().instruments.phq2!.cutoff;

function fluencyNorm(ageBand: AgeBand | null, eduYears: number | null, count: number) {
  const f = FWT.fluency;
  // unknown/younger age -> the config's young-reference (55-59) mean; no hardcoded clinical value (M17).
  const youngRef = f.base_by_age["55-59"]!;
  const base = ageBand ? f.base_by_age[ageBand] ?? youngRef : youngRef;
  const eduAdj =
    eduYears == null
      ? 0
      : Math.max(f.education_adj_clamp_min, Math.min(f.education_adj_clamp_max, (eduYears - f.reference_education_years) * f.education_adj_per_year));
  const expectedMean = Math.round((base + eduAdj) * 10) / 10;
  const z = Math.round(((count - expectedMean) / f.sd) * 10) / 10;
  const band: "within" | "borderline" | "below" =
    z >= f.band_within_z_at_least ? "within" : z >= f.band_borderline_z_at_least ? "borderline" : "below";
  return { count, expectedMean, sd: f.sd, z, band };
}

/** Naming score vs age/education-adjusted norms — same normative structure as fluency (base_by_age +
 *  clamped education adjustment → expectedMean/z/band). `total` is how many items were shown. PLACEHOLDER
 *  norms pending our own norming study. */
function namingNorm(ageBand: AgeBand | null, eduYears: number | null, count: number, total: number) {
  const f = FWT.naming;
  const youngRef = f.base_by_age["55-59"]!;
  const base = ageBand ? f.base_by_age[ageBand] ?? youngRef : youngRef;
  const eduAdj =
    eduYears == null
      ? 0
      : Math.max(f.education_adj_clamp_min, Math.min(f.education_adj_clamp_max, (eduYears - f.reference_education_years) * f.education_adj_per_year));
  const expectedMean = Math.round((base + eduAdj) * 10) / 10;
  const z = Math.round(((count - expectedMean) / f.sd) * 10) / 10;
  const band: "within" | "borderline" | "below" =
    z >= f.band_within_z_at_least ? "within" : z >= f.band_borderline_z_at_least ? "borderline" : "below";
  return { count, total, expectedMean, sd: f.sd, z, band };
}

type WordForm = { en: string[]; es: string[]; fr: string[]; de: string[] };
const LANG_KEYS = ["en", "es", "fr", "de"] as const;
type LangKey = (typeof LANG_KEYS)[number];
const asLang = (l: string | undefined): LangKey => (LANG_KEYS.includes(l as LangKey) ? (l as LangKey) : "en");
/** Crisis-resource region for the patient's language (localization is a sign-off item). PLACEHOLDER. */
const REGION_BY_LANG: Record<LangKey, string> = { en: "US", es: "ES", fr: "EU", de: "EU" };

/** The five FWT semantic categories + the word-form bank, from versioned config (words[i] ↔ categories[i]). */
const FWT_CATEGORIES: WordForm = FWT.categories;
const FWT_FORMS: WordForm[] = FWT.forms;

/** Stable per-screening form: derived from the (random) token, so GET and scoring agree with no extra storage. */
function formIndexFor(token: string): number {
  let sum = 0;
  for (let i = 0; i < token.length; i++) sum = (sum + token.charCodeAt(i)) % 1_000_000;
  return sum % FWT_FORMS.length;
}

/**
 * Recognition distractors: the words of the NEXT form (same five semantic categories, different
 * exemplars) make semantically-matched foils — the standard recognition-test design. Deriving them
 * from the token means GET and scoring agree with no extra storage.
 */
function distractorIndexFor(token: string): number {
  return (formIndexFor(token) + 1) % FWT_FORMS.length;
}

/** Small deterministic seed from a token (FNV-ish), so a shuffle is stable per screening. */
function seedFor(token: string): number {
  let h = 2166136261;
  for (let i = 0; i < token.length; i++) {
    h ^= token.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Deterministic Fisher-Yates shuffle seeded by the token (mulberry32). */
function seededShuffle<T>(items: T[], seed: number): T[] {
  const out = items.slice();
  let s = seed || 1;
  const rand = () => {
    s |= 0;
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/**
 * The FWT spec for a screening: the words to encode + their category cues, plus the recognition-trial
 * options (the 5 targets + 5 distractors, shuffled per language) — all per language.
 */
export function fwtSpecForToken(
  token: string,
): { words: WordForm; categories: WordForm; recognitionOptions: WordForm } {
  const words = FWT_FORMS[formIndexFor(token)]!;
  const distractors = FWT_FORMS[distractorIndexFor(token)]!;
  const seed = seedFor(token);
  const recognitionOptions = {
    en: seededShuffle([...words.en, ...distractors.en], seed),
    es: seededShuffle([...words.es, ...distractors.es], seed),
    fr: seededShuffle([...words.fr, ...distractors.fr], seed),
    de: seededShuffle([...words.de, ...distractors.de], seed),
  };
  return { words, categories: FWT_CATEGORIES, recognitionOptions };
}

type NamingItem = { answer: string; prompt: string; image?: string };
/**
 * Ordered naming items for a screening + language — a token-seeded shuffle (anti-practice), stable across
 * GET and scoring. INTERNAL: includes the target `answer` (used only server-side to score). Empty array
 * when the language has no localized items yet (naming is then simply skipped for that language).
 */
function namingItemsFor(token: string, lang: LangKey): NamingItem[] {
  const items = FWT.naming.items[lang] ?? [];
  if (items.length === 0) return [];
  return seededShuffle(items, (seedFor(token) ^ 0x5bd1e995) >>> 0); // distinct seed offset from the other tasks
}

/**
 * The client-facing naming spec: per-language ordered prompts (+ optional image), with the target ANSWER
 * STRIPPED (the client must never receive it). The engine re-derives the same order to score positionally.
 */
export function namingSpecForToken(token: string): { items: Record<LangKey, Array<{ prompt: string; image?: string }>> } {
  const strip = (l: LangKey) =>
    namingItemsFor(token, l).map((it) => ({ prompt: it.prompt, ...(it.image ? { image: it.image } : {}) }));
  return { items: { en: strip("en"), es: strip("es"), fr: strip("fr"), de: strip("de") } };
}

/**
 * Processing-speed (SDMT-style) symbol->digit KEY for a screening. Digits 1..N are assigned to the
 * configured symbols, shuffled per token (so the mapping isn't memorizable across sessions). The client
 * renders this legend + presents symbols; the ENGINE scores answers against `key`. Derived from the
 * token so GET and scoring agree with no extra storage. Distinct seed offset from the recognition shuffle.
 */
export function speedSpecForToken(token: string): { symbols: string[]; key: Record<string, number>; timeLimitSeconds: number } {
  const symbols = FWT.processing_speed.symbols;
  const digits = symbols.map((_, i) => i + 1);
  const shuffled = seededShuffle(digits, (seedFor(token) ^ 0x9e3779b9) >>> 0);
  const key: Record<string, number> = {};
  symbols.forEach((s, i) => (key[s] = shuffled[i]!));
  return { symbols, key, timeLimitSeconds: FWT.processing_speed.time_limit_seconds };
}

/** Required tap order: TMT-A is 1..N; TMT-B alternates number/letter (1, A, 2, B, ...). Fixed (not
 *  token-derived) — only the target POSITIONS vary per screening, so the engine recomputes this and
 *  never trusts the client for correctness. */
function trailOrder(kind: "a" | "b", n: number): string[] {
  if (kind === "a") return Array.from({ length: n }, (_, i) => String(i + 1));
  const out: string[] = [];
  for (let i = 0; out.length < n; i++) {
    out.push(String(i + 1));
    if (out.length < n) out.push(String.fromCharCode(65 + i)); // A, B, C, ...
  }
  return out.slice(0, n);
}
/** Seeded target positions on a jittered grid so the path isn't a trivial reading order. Client-only. */
function trailLayout(labels: string[], seed: number, width: number, height: number): Array<{ id: string; x: number; y: number }> {
  const cols = 3;
  const rows = Math.max(1, Math.ceil(labels.length / cols));
  const cells = seededShuffle(Array.from({ length: cols * rows }, (_, i) => i), seed).slice(0, labels.length);
  const cw = width / cols;
  const ch = height / rows;
  let s = seed || 1;
  const rnd = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pad = 28;
  return labels.map((id, i) => {
    const cell = cells[i]!;
    const cx = (cell % cols) * cw;
    const cy = Math.floor(cell / cols) * ch;
    return { id, x: Math.round(cx + pad + rnd() * Math.max(1, cw - 2 * pad)), y: Math.round(cy + pad + rnd() * Math.max(1, ch - 2 * pad)) };
  });
}
/** Trail Making Test layout for a screening (positions for the client to render; order for feedback). */
export function trailSpecForToken(token: string): {
  width: number;
  height: number;
  a: { targets: Array<{ id: string; x: number; y: number }>; order: string[] };
  b: { targets: Array<{ id: string; x: number; y: number }>; order: string[] };
} {
  const width = 320;
  const height = 380;
  const tm = FWT.trail_making;
  const orderA = trailOrder("a", tm.targets_a);
  const orderB = trailOrder("b", tm.targets_b);
  const seed = seedFor(token);
  return {
    width,
    height,
    a: { targets: trailLayout(orderA, (seed ^ 0x0a0a0a0a) >>> 0, width, height), order: orderA },
    b: { targets: trailLayout(orderB, (seed ^ 0x0b0b0b0b) >>> 0, width, height), order: orderB },
  };
}

/** The clock-drawing TARGET TIME for a screening — chosen from config by the token so the task VARIES
 *  across sessions (anti-practice), and GET + scoring derive the same value with no extra storage. */
export function clockTimeForToken(token: string): { h: number; m: number } {
  const times = FWT.clock.target_times && FWT.clock.target_times.length ? FWT.clock.target_times : [[11, 10]];
  const pick = times[((seedFor(token) ^ 0x0c10c10c) >>> 0) % times.length] ?? [11, 10];
  return { h: pick[0] ?? 11, m: pick[1] ?? 10 };
}

/** Case- and accent-insensitive normalization so "rio" matches "río", "kuche" matches "Küche", etc. */
const norm = (s: string): string =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

/** Damerau-Levenshtein (optimal string alignment) edit distance — like Levenshtein, but a swap of two
 *  ADJACENT characters costs 1 edit, not 2, so a common transposition typo ("chiar" for "chair") is a
 *  single edit and stays inside the fuzzy tolerance. Small single-word inputs; OSA needs the row from two
 *  steps back, so three rolling rows. */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prevPrev = new Array<number>(n + 1).fill(0);
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let cur = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(cur[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
      // Adjacent transposition (OSA): a[i-1]==b[j-2] && a[i-2]==b[j-1] -> a single edit, not two.
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prevPrev[j - 2]! + 1);
      }
      cur[j] = v;
    }
    [prevPrev, prev, cur] = [prev, cur, prevPrev];
  }
  return prev[n]!;
}

/**
 * Tolerant word match for the recall task: exact (after norm), or within a small edit distance so a
 * remembered-but-MISSPELLED word isn't scored as a memory failure (typos are common on phones / for
 * older patients, and would otherwise inflate false positives). Short words require an exact match —
 * fuzzy matching 2-3 letter words is unsafe (e.g. "ox" vs "ax"). Tolerances are PLACEHOLDERS in the
 * versioned FWT config, pending clinical sign-off.
 */
function fuzzyMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const fm = FWT.fuzzy_match;
  const len = Math.max(a.length, b.length);
  if (len <= fm.exact_max_len) return false;
  const tol = len >= fm.long_min_len ? fm.tol_long : fm.tol_default;
  return editDistance(a, b) <= tol;
}

export function buildIntake(answers: QuestionnaireAnswers, ageBand: AgeBand | null): Intake {
  const conditions = answers.conditions ?? [];
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  return {
    ageBand,
    scd:
      answers.memoryConcern === "definite"
        ? "scd_definite"
        : answers.memoryConcern === "mild"
          ? "scd_mild"
          : "scd_none",
    // Self-screen: no informant report, so this signal is neutral (it's modeled in the prior only).
    informant: "inf_none",
    functional:
      answers.functionalDifficulty === "multi"
        ? "func_multi"
        : answers.functionalDifficulty === "one"
          ? "func_one"
          : "func_none",
    famhx: answers.familyHistory === "yes" ? "famhx_yes" : "famhx_no",
    cardiometabolic: conditions.filter(
      (c): c is CardiometabolicCode => c === "hypertension" || c === "diabetes",
    ),
    hearing: answers.hearing === "untreated" ? "hearing_untreated" : "hearing_ok",
    educationYears: typeof answers.educationYears === "number" ? answers.educationYears : null,
    sex: answers.sex ?? null,
    // Records the sudden-onset gate in the intake. scoreQuestionnaire does NOT run the eligibility gate,
    // so this never perturbs the tier — the safety layer owns the acute-neuro routing.
    acuteOnset: answers.acuteOnset === true,
    lowLanguageFluency: false,
    sensoryBlock: false,
    moodScreenPositive: phq2 >= PHQ2_POSITIVE_CUTOFF,
  };
}

const arr = (v: unknown): string[] => (Array.isArray(v) ? v.filter((w): w is string => typeof w === "string") : []);

/** How many of `targets` are matched (fuzzily, consume-once) by some entry in `picked`. */
function countMatches(picked: string[], targets: string[]): number {
  const used = new Array<boolean>(picked.length).fill(false);
  let n = 0;
  for (const t of targets) {
    const idx = picked.findIndex((p, j) => !used[j] && fuzzyMatch(p, t));
    if (idx >= 0) {
      used[idx] = true;
      n++;
    }
  }
  return n;
}

/**
 * Clock-drawing task — derive stroke features + a CONSERVATIVE placeholder outcome. This is NOT real
 * clock scoring (which grades number placement, hand angles, spatial arrangement and needs a vision
 * model — deferred, like the speech classifier). The heuristic only distinguishes "plausible attempt"
 * from "not attempted / degenerate", so it can't manufacture false positives from a messy-but-real
 * clock; the rich stroke features are captured so the future scorer can grade properly. All thresholds
 * are PLACEHOLDERS pending clinical sign-off.
 */
function scoreClock(clock: QuestionnaireAnswers["clock"]): NonNullable<QuestionnaireResult["domains"]["visuospatial"]> {
  const strokes = Array.isArray(clock?.strokes) ? clock!.strokes! : [];
  const points = strokes.flat().filter((p) => p && typeof p.x === "number" && typeof p.y === "number");
  const pointCount = points.length;
  const strokeCount = strokes.length;
  const attempted = pointCount >= CLOCK_MIN_POINTS;
  const elapsedMs = typeof clock?.elapsedMs === "number" ? clock!.elapsedMs! : null;

  // Bounding-box coverage relative to the capture canvas.
  let coverage = 0;
  if (pointCount > 0) {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = clock?.width && clock.width > 0 ? clock.width : Math.max(1, maxX);
    const h = clock?.height && clock.height > 0 ? clock.height : Math.max(1, maxY);
    coverage = Math.min(1, ((maxX - minX) * (maxY - minY)) / (w * h));
  }

  // Hesitations: large time gaps between consecutive points WITHIN a stroke (pen paused mid-draw).
  let hesitations = 0;
  for (const s of strokes) {
    for (let i = 1; i < s.length; i++) {
      const prev = s[i - 1];
      const cur = s[i];
      if (prev && cur && typeof prev.t === "number" && typeof cur.t === "number" && cur.t - prev.t > CLOCK_HESITATION_GAP_MS) {
        hesitations++;
      }
    }
  }

  // Conservative fusion outcome: null when not attempted (missing, not imputed); "pos" only when a real
  // attempt is degenerate (near-empty ink); "neg" for a plausible attempt.
  const fusionOutcome: "pos" | "neg" | null = !attempted ? null : coverage < CLOCK_MIN_COVERAGE ? "pos" : "neg";

  return {
    administered: true,
    attempted,
    strokeCount,
    pointCount,
    elapsedMs,
    hesitations,
    coverage: Math.round(coverage * 1000) / 1000,
    fusionOutcome,
  };
}

/**
 * Score the SDMT-style processing-speed task. The ENGINE checks each response against the token's
 * symbol->digit key (constraint 4: the engine scores, not the client), counts correct responses, and
 * norms the count for age/education (expected correct falls with age, rises with education — like
 * fluency). "pos" (slowed) when the z-score is at/below the config cutoff; null when too few responses
 * to interpret (missing, never imputed). All cutoffs/norms are PLACEHOLDERS in the versioned FWT config.
 */
function scoreProcessingSpeed(
  speed: QuestionnaireAnswers["speed"],
  token: string,
  ageBand: AgeBand | null,
  eduYears: number | null,
): NonNullable<QuestionnaireResult["domains"]["processingSpeed"]> {
  const ps = FWT.processing_speed;
  const key = speedSpecForToken(token).key;
  const responses = Array.isArray(speed?.responses) ? speed!.responses! : [];
  let attempted = 0;
  let correct = 0;
  for (const r of responses) {
    if (!r || typeof r.symbol !== "string" || typeof r.answer !== "number") continue;
    attempted++;
    if (key[r.symbol] === r.answer) correct++;
  }
  const elapsedMs = typeof speed?.elapsedMs === "number" ? speed!.elapsedMs! : null;

  const base = ageBand ? ps.expected_by_age[ageBand] ?? ps.expected_by_age["55-59"]! : ps.expected_by_age["55-59"]!;
  const eduAdj =
    eduYears == null
      ? 0
      : Math.max(ps.education_adj_clamp_min, Math.min(ps.education_adj_clamp_max, (eduYears - ps.reference_education_years) * ps.education_adj_per_year));
  const expected = Math.round((base + eduAdj) * 10) / 10;
  const z = Math.round(((correct - expected) / ps.sd) * 10) / 10;
  // Fusion outcome: null unless enough responses to interpret; "pos" when slowed for age/education.
  const fusionOutcome: "pos" | "neg" | null =
    attempted < ps.min_attempts_valid ? null : z <= ps.positive_if_z_at_most ? "pos" : "neg";

  return { administered: true, attempted, correct, expected, z, elapsedMs, fusionOutcome };
}

/**
 * Score the Trail Making Test. The ENGINE validates the raw tap sequence against the required order
 * (constraint 4 — the engine scores, not the client): a tap matching the next-expected target advances
 * the trail; any other tap is a sequencing error. Completion time = first correct tap to last correct
 * tap. TMT-B is normed for age/education (slower = worse) into a SUPPLEMENTARY outcome (NOT fused). All
 * cutoffs/norms are PLACEHOLDERS in the versioned FWT config.
 */
function scoreOneTrail(taps: Array<{ id: string; t: number }>, order: string[]): { seconds: number | null; errors: number; completed: boolean; reached: number } {
  let expected = 0;
  let errors = 0;
  let firstT: number | null = null;
  let lastCorrectT: number | null = null;
  for (const tap of taps) {
    if (!tap || typeof tap.id !== "string" || typeof tap.t !== "number") continue;
    if (firstT === null) firstT = tap.t;
    if (expected < order.length && tap.id === order[expected]) {
      expected++;
      lastCorrectT = tap.t;
    } else {
      errors++; // a tap that isn't the next-expected target
    }
  }
  const seconds = firstT !== null && lastCorrectT !== null ? Math.max(0, Math.round((lastCorrectT - firstT) / 100) / 10) : null;
  return { seconds, errors, completed: expected >= order.length, reached: expected };
}
function scoreTrailMaking(
  trail: QuestionnaireAnswers["trail"],
  ageBand: AgeBand | null,
  eduYears: number | null,
): NonNullable<QuestionnaireResult["domains"]["executive"]> {
  const tm = FWT.trail_making;
  const aTaps = Array.isArray(trail?.a?.taps) ? trail!.a!.taps! : [];
  const bTaps = Array.isArray(trail?.b?.taps) ? trail!.b!.taps! : [];
  const a = scoreOneTrail(aTaps, trailOrder("a", tm.targets_a));
  const b = scoreOneTrail(bTaps, trailOrder("b", tm.targets_b));
  const bMinusA = a.seconds !== null && b.seconds !== null ? Math.round((b.seconds - a.seconds) * 10) / 10 : null;

  // Norm TMT-B time for age/education (slower = worse): expected time RISES with age, FALLS with education.
  const base = ageBand ? tm.expected_b_seconds_by_age[ageBand] ?? tm.expected_b_seconds_by_age["55-59"]! : tm.expected_b_seconds_by_age["55-59"]!;
  const eduAdj =
    eduYears == null
      ? 0
      : Math.max(tm.education_adj_clamp_min, Math.min(tm.education_adj_clamp_max, (eduYears - tm.reference_education_years) * tm.education_adj_per_year));
  const expectedBSeconds = Math.round((base + eduAdj) * 10) / 10;
  const z = b.seconds !== null ? Math.round(((b.seconds - expectedBSeconds) / tm.sd_seconds) * 10) / 10 : null;
  // Raw-B interpretation — supplementary display only (never fused; its speed component overlaps SDMT):
  // "pos" (impaired) when B reached enough targets AND is slow for age/edu; "neg" when normal; null when
  // too few targets reached to interpret (never imputed).
  const fusionOutcome: "pos" | "neg" | null =
    b.reached < tm.min_targets_valid || z === null ? null : z >= tm.positive_if_z_at_least ? "pos" : "neg";

  // The FUSED executive signal: the B-minus-A CONTRAST z (set-shifting cost isolated from raw speed, so it
  // does not double-count SDMT). Requires BOTH parts done validly and a real contrast; null otherwise.
  const c = tm.contrast;
  const expectedBMinusASeconds = ageBand
    ? c.expected_b_minus_a_seconds_by_age[ageBand] ?? c.expected_b_minus_a_seconds_by_age["55-59"]!
    : c.expected_b_minus_a_seconds_by_age["55-59"]!;
  const contrastValid =
    bMinusA !== null && a.reached >= tm.min_targets_valid && b.reached >= tm.min_targets_valid && b.completed;
  const contrastZ = contrastValid ? Math.round(((bMinusA! - expectedBMinusASeconds) / c.sd_seconds) * 10) / 10 : null;
  const contrastOutcome: "pos" | "neg" | null =
    contrastZ === null ? null : contrastZ >= c.positive_if_z_at_least ? "pos" : "neg";

  return {
    administered: true,
    aSeconds: a.seconds,
    bSeconds: b.seconds,
    bMinusA,
    aErrors: a.errors,
    bErrors: b.errors,
    completedB: b.completed,
    expectedBSeconds,
    z,
    fusionOutcome,
    expectedBMinusASeconds: contrastValid ? expectedBMinusASeconds : null,
    contrastZ,
    contrastOutcome,
  };
}

const LAT_TASKS = ["immediate", "free", "cued", "recognition"] as const;
/** Sanitize the client-captured per-task latencies (Priority 3) into a fixed, bounded shape. Untrusted
 *  client timing, so clamp to a sane range and drop anything non-numeric. */
function sanitizeLatencies(
  raw: QuestionnaireAnswers["latencies"],
): Record<string, { elapsedMs: number | null; firstResponseMs: number | null }> {
  const ms = (v: unknown): number | null =>
    typeof v === "number" && isFinite(v) && v >= 0 ? Math.min(3_600_000, Math.round(v)) : null;
  const out: Record<string, { elapsedMs: number | null; firstResponseMs: number | null }> = {};
  if (raw && typeof raw === "object") {
    for (const k of LAT_TASKS) {
      const v = raw[k];
      if (v && typeof v === "object") out[k] = { elapsedMs: ms(v.elapsedMs), firstResponseMs: ms(v.firstResponseMs) };
    }
  }
  return out;
}

/**
 * Score the questionnaire for a screening. The FWT target words are derived from the token (so they
 * match exactly what the patient was shown), in the patient's language.
 */
export function scoreQuestionnaire(
  answers: QuestionnaireAnswers,
  ageBand: AgeBand | null,
  token: string,
): QuestionnaireResult {
  const intake = buildIntake(answers, ageBand);
  const lang = asLang(answers.lang);
  const words = FWT_FORMS[formIndexFor(token)]![lang];
  const target = words.map(norm);

  // ---- Dubois Five-Word Test ----
  // Matching tolerates one-off typos (fuzzyMatch), so a recalled-but-misspelled word still counts.
  const immediate = arr(answers.immediateCued).map(norm);
  const freeEntries = arr(answers.freeRecall).map(norm).filter((w) => w.length > 0);
  const cued = arr(answers.delayedCued).map(norm);

  // Encoding: immediate cued recall is positional (the answer to category i should be word i).
  let encoding = 0;
  for (let i = 0; i < target.length; i++) if (immediate[i] && fuzzyMatch(immediate[i]!, target[i]!)) encoding++;

  // A word is recalled freely (order-independent) or recovered by its category cue (positional). Each
  // free entry is consumed once so a single typo can't be credited against two different target words.
  const usedFree = new Array<boolean>(freeEntries.length).fill(false);
  let freeRecall = 0;
  let totalRecall = 0;
  for (let i = 0; i < target.length; i++) {
    const fi = freeEntries.findIndex((e, j) => !usedFree[j] && fuzzyMatch(e, target[i]!));
    const free = fi >= 0;
    if (free) usedFree[fi] = true;
    const byCue = !!cued[i] && fuzzyMatch(cued[i]!, target[i]!);
    if (free) freeRecall++;
    if (free || byCue) totalRecall++;
  }
  const cuedRecovery = totalRecall - freeRecall;
  const testPositive = totalRecall <= TOTAL_RECALL_POSITIVE_AT_MOST;
  const pattern: "intact" | "retrieval" | "storage" =
    freeRecall >= FREE_RECALL_INTACT_AT_LEAST ? "intact" : totalRecall >= FREE_RECALL_INTACT_AT_LEAST ? "retrieval" : "storage";

  // ---- FCSRT-style discriminating features (Priority 2). Derived from the same paradigm; each is a
  // separate feature the clinician sees + a candidate fusion input (folding needs calibrated LRs). ----
  const cueingBenefit = cuedRecovery; // "cued minus free"
  // Index of Sensitivity to Cueing: of the words missed on free recall, the fraction the cue rescued.
  // High -> a retrieval problem the cue fixes; low -> the cue doesn't help (more storage-like). Null when
  // nothing was missed freely (the index is undefined then).
  const missedFreely = target.length - freeRecall;
  const cueingIndex = missedFreely > 0 ? Math.round((cuedRecovery / missedFreely) * 100) / 100 : null;
  // Intrusions: words the patient produced (free OR cued recall) that were NEVER on the list — a specific
  // error type, not just a low score. Counted once per distinct non-list word (matching uses the same
  // config-driven fuzzy tolerance, so a mis-spelled list word is NOT flagged as an intrusion).
  const isTargetWord = (w: string) => target.some((t) => fuzzyMatch(w, t));
  const intrusionSet = new Set<string>();
  for (const e of freeEntries) if (e && !isTargetWord(e)) intrusionSet.add(e);
  for (const c of cued) if (c && !isTargetWord(c)) intrusionSet.add(c);
  const intrusions = intrusionSet.size;

  // ---- Memory recognition trial (brief v3) ----
  // Targets = this form's words; distractors = the next form's words (semantically-matched foils).
  let recognition: NonNullable<QuestionnaireResult["domains"]["memory"]["recognition"]> | null = null;
  if (Array.isArray(answers.recognition)) {
    const distractors = FWT_FORMS[distractorIndexFor(token)]![lang].map(norm);
    const picked = arr(answers.recognition).map(norm).filter((w) => w.length > 0);
    const hits = countMatches(picked, target);
    const falseAlarms = countMatches(picked, distractors);
    const preserved = hits >= RECOGNITION_INTACT_AT_LEAST && falseAlarms <= RECOGNITION_MAX_FALSE_ALARMS;
    recognition = { hits, falseAlarms, discrimination: hits - falseAlarms, max: target.length, preserved };
  }
  // The storage/retrieval FUSION feature is meaningful ONLY when recall failed AND recognition was run:
  // recognition rescues -> retrieval (non-AD); recognition stays impaired -> storage (AD-specific).
  const fusionPattern: "storage" | "retrieval" | null =
    testPositive && recognition ? (recognition.preserved ? "retrieval" : "storage") : null;
  // Recall-vs-recognition gap (Priority 2): words RECOGNIZED that weren't RECALLED (hits - totalRecall).
  // Null when no recognition trial ran. Which direction is AD-typical is a calibration/sign-off matter.
  const recognitionMinusRecall = recognition ? recognition.hits - totalRecall : null;

  const eduYears = typeof answers.educationYears === "number" ? answers.educationYears : null;

  // ---- Clock-drawing task (brief v3) — SUPPLEMENTARY, NOT fused into the tier. The NACC accuracy audit
  // retired it from fusion: visuospatial/Benson FAILS the test-retest reliability floor (ICC 0.38,
  // docs/nacc-mapping.md §13), CEILINGS in both healthy and early-MCI (§17), and has the worst single-signal
  // discrimination (AUC 0.63, §16) — and our clock isn't even properly scored yet (a coverage heuristic; real
  // clock scoring is a deferred vision model). Fusing an unreliable, unscored, ceiling-prone signal adds false
  // positives. It is still captured + shown to the clinician (like naming/fluency) and can re-earn fusion once a
  // proper scorer + reliability validation on our own task exist. ----
  const clockDomain = answers.clock ? scoreClock(answers.clock) : null;
  if (clockDomain) clockDomain.targetTime = clockTimeForToken(token); // the (varied) time asked for — captured for the future scorer

  // ---- Processing-speed task (SDMT-style): the vascular/subcortical/mixed detector a memory test can't
  // see. Fuses INDEPENDENTLY of the memory result — its whole purpose is to catch cases memory misses. ----
  const speedDomain = answers.speed ? scoreProcessingSpeed(answers.speed, token, ageBand, eduYears) : null;
  const speedOutcome = speedDomain?.fusionOutcome ?? undefined;

  // ---- Trail Making (executive / set-shifting): the domain SDMT speed + memory miss. The B-minus-A
  // CONTRAST is FUSED (isolates set-shifting from raw speed, so no double-count with SDMT) — NACC UDS4
  // incremental validity earned it (docs/nacc-mapping.md §10). Raw-B stays supplementary display only. ----
  const executiveDomain = answers.trail ? scoreTrailMaking(answers.trail, ageBand, eduYears) : null;
  const executiveContrast = executiveDomain?.contrastOutcome ?? undefined;

  // ---- Cross-domain coherence feature: memory impaired AND another domain impaired = a consistent
  // (non-random) multi-domain profile — more specific to real disease than any single low score. Uses the
  // RELIABLE secondary domains (processing speed + the executive B-A contrast); the clock is excluded (it
  // failed the reliability floor — see above). ----
  const coherentProfile = testPositive && (speedOutcome === "pos" || executiveContrast === "pos");

  // ---- Category fluency vs age/education-adjusted norms (supplementary) ----
  let fluency: QuestionnaireResult["fluency"] = null;
  if (Array.isArray(answers.fluencyAnimals)) {
    const unique = new Set(arr(answers.fluencyAnimals).map(norm).filter((w) => w.length > 0));
    fluency = fluencyNorm(ageBand, eduYears, unique.size);
  }

  // ---- Confrontation/responsive naming vs norms (supplementary; NOT fused, like fluency). The engine
  // re-derives the token-seeded item order and matches each positional answer to its target (fuzzy). ----
  let naming: QuestionnaireResult["naming"] = null;
  if (Array.isArray(answers.naming)) {
    const items = namingItemsFor(token, lang);
    if (items.length > 0) {
      const given = arr(answers.naming).map(norm);
      let correct = 0;
      for (let i = 0; i < items.length; i++) {
        const a = given[i];
        if (a && a.length > 0 && fuzzyMatch(a, norm(items[i]!.answer))) correct++;
      }
      naming = namingNorm(ageBand, eduYears, correct, items.length);
    }
  }

  const fusionOptions = {
    ...(fusionPattern ? { memoryPattern: fusionPattern } : {}),
    // clock is deliberately NOT fused (supplementary — see the clock comment above); the engine still supports
    // clock fusion for when a properly-scored, reliability-validated visuospatial task re-earns it.
    ...(speedOutcome ? { speed: speedOutcome } : {}),
    ...(executiveContrast ? { executive: executiveContrast } : {}),
    ...(coherentProfile ? { coherentProfile: true } : {}),
  };
  // Graded cognitive scoring (checklist §3): feed the raw total-recall count so the primary cognitive LR
  // is looked up by score band, not collapsed to pos/neg — recall 0 counts more than recall 3 though both
  // are "positive". testPositive still gates the memory-pattern / coherent-profile features above.
  const post = computePostTest(intake, testPositive, { ...fusionOptions, cognitiveScore: totalRecall });
  const trace = explainScreening(intake, { testPositive, cognitiveScore: totalRecall, ...fusionOptions });

  // ---- Prognostic MONITORING risk (universal/longitudinal layer) — ONLY for a rule-out ("you look normal
  // now; how closely should we monitor?"). A RELATIVE stratum, never a probability/diagnosis; CLINICIAN-ONLY
  // (rides in the firewalled result) and drives only the re-screen cadence. Missing domains omitted, never
  // imputed. SHADOW/placeholder pending sign-off + own-data calibration (approach validated on NACC). ----
  let monitoringRisk: Prognosis | null = null;
  if (post.zone === "rule_out" && !testPositive) {
    const pg = getPrognosisConfig();
    monitoringRisk = computePrognosis({
      ageRisk: ageBand != null ? pg.age_risk_by_band[ageBand] ?? 0 : 0,
      memoryRisk: (pg.memory.ref_mean - totalRecall) / pg.memory.sd,
      fluencyRisk: fluency ? -fluency.z : undefined,
      speedRisk: speedDomain ? -speedDomain.z : undefined,
      executiveRisk: executiveDomain && executiveDomain.z != null ? executiveDomain.z : undefined,
    });
  }

  // ---- CLINICIAN-ONLY cognitive-profile read (the complement of monitoringRisk): for an IMPAIRED screen,
  // describe WHERE the impairment falls — a coarse cortical-amnestic vs subcortical/dysexecutive LEAN + the
  // per-domain impairment. NOT a diagnosis/subtype/stage; decision support only. Inputs are oriented so
  // higher = worse (recall/naming/fluency/speed z's are performance-oriented -> negated; the executive
  // CONTRAST z is already impairment-oriented). Missing domains omitted, never imputed. Approach validated by
  // the NACC subtype-separability analysis (docs/nacc-mapping.md §11); all numbers PLACEHOLDER pending sign-off. ----
  let cognitiveProfile: CognitiveProfile | null = null;
  if (!(post.zone === "rule_out" && !testPositive)) {
    const cp = getCognitiveProfileConfig();
    cognitiveProfile = computeCognitiveProfile(
      {
        memory: (cp.memory.ref_mean - totalRecall) / cp.memory.sd,
        naming: naming ? -naming.z : undefined,
        fluency: fluency ? -fluency.z : undefined,
        speed: speedDomain && speedDomain.z != null ? -speedDomain.z : undefined,
        executive: executiveDomain && executiveDomain.contrastZ != null ? executiveDomain.contrastZ : undefined,
      },
      cp,
    );
  }
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  const moodPositive = phq2 >= PHQ2_POSITIVE_CUTOFF;

  // ---- Rule-based safety on the form responses (deterministic; runs PARALLEL to the score and never
  // changes it). Maps explicit fields -> safety categories; fired flags persist in the result + reach the
  // clinician, and `response` carries reviewed crisis copy/resources for the patient. Self-harm fires only
  // when the sign-off-gated item is enabled AND answered yes (the pipeline is built either way). ----
  const safety = assessFormSafety(
    {
      acuteOnset: answers.acuteOnset === true,
      operatingConcern: answers.operatingConcern === true,
      moodScreenPositive: moodPositive,
      selfHarm: answers.selfHarm === true,
    },
    { region: REGION_BY_LANG[lang] },
  );

  // (A) Mood-likely explanation: objective screen normal + high self-concern + positive mood screen.
  const objectiveNormal = post.zone === "rule_out" && !testPositive;
  const concernHigh = answers.memoryConcern === "mild" || answers.memoryConcern === "definite";
  const moodLikelyExplanation = objectiveNormal && concernHigh && moodPositive;

  // (B) Worried-well discordance: high concern, normal objective, no informant concern (self-screen).
  const informantConcern = false; // self-screen has no informant; the AD8 endpoint flips this on informant input
  const worriedWell = { concernHigh, objectiveNormal, informantConcern, isPattern: concernHigh && objectiveNormal && !informantConcern };

  // (B') Self-vs-informant awareness discrepancy (brief v3). No informant at self-screen scoring time, so
  // this is direction=null now; the AD8 endpoint recomputes it (self vs the informant AD8) on informant
  // input. `self` is stored so that recompute needs only the AD8, not the original answers.
  const insight = insightDiscrepancy(intake.scd, null);

  // (C) Session validity: uninterpretable if encoding was poor or a sensory confound is present.
  const validityFlags: string[] = [];
  if (encoding < ENCODING_VALID_AT_LEAST) validityFlags.push("encoding_incomplete");
  if (intake.hearing === "hearing_untreated") validityFlags.push("untreated_hearing");
  // Quality reflects whether the MEMORY result is interpretable (encoding + sensory), which drives retest.
  const quality: "ok" | "low" = validityFlags.length ? "low" : "ok";
  // A clock that was offered but not attempted is missing supplementary data — note it, but it does NOT
  // make the (still-interpretable) memory result low-quality.
  if (clockDomain && !clockDomain.attempted) validityFlags.push("clock_not_attempted");
  // Timed-input hardening (unsupervised setting): an unusually long free-recall time can indicate the
  // patient looked the words up. Informational flag only — it does not change the score.
  if (typeof answers.freeRecallElapsedMs === "number" && answers.freeRecallElapsedMs > RECALL_SUSPICIOUS_MS) {
    validityFlags.push("recall_unusually_slow");
  }
  // Fixed-delay validity: an implausibly short encode->recall gap means the delayed recall isn't truly
  // delayed (the memory result is compromised). Informational flag only — it does not change the score.
  if (typeof answers.delayMs === "number" && answers.delayMs < DELAY_MIN_MS) {
    validityFlags.push("delay_too_short");
  }
  const validity = { flags: validityFlags, quality };

  // (A–C) Decision-oriented recommendation (does this person need to come in?). Derived; not the tier.
  let recommendation: QuestionnaireResult["recommendation"];
  if (testPositive && quality === "low") recommendation = "retest";
  else if (post.zone === "rule_out") recommendation = moodLikelyExplanation ? "reassure_mood" : "reassure_monitor";
  else if (post.zone === "monitor") recommendation = "primary_care";
  else recommendation = "clinical_review";

  return {
    tier: post.tier,
    zone: post.zone,
    preTestProb: post.preTestProb,
    postTestProb: post.postTestProb,
    testPositive,
    memory: { encoding, freeRecall, totalRecall, cuedRecovery, cueingBenefit, cueingIndex, intrusions, recognitionMinusRecall, max: target.length, pattern },
    fluency,
    naming,
    monitoringRisk,
    cognitiveProfile,
    mood: { phq2, positive: moodPositive },
    safety,
    moodLikelyExplanation,
    worriedWell,
    insightDiscrepancy: insight,
    validity,
    recommendation,
    domains: {
      memory: { recall: totalRecall, max: target.length, recognition, fusionPattern },
      visuospatial: clockDomain,
      processingSpeed: speedDomain,
      executive: executiveDomain,
      coherentProfile,
    },
    fusionSignals: post.signals,
    latencies: sanitizeLatencies(answers.latencies),
    trace,
  };
}
