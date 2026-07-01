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
  explainScreening,
  type ScreeningTrace,
} from "@dp/scoring";
import type { AgeBand, CardiometabolicCode, FusionSignal, Intake, Tier, Zone } from "@dp/contracts";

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
  /** CATEGORY FLUENCY: the animal names the patient produced within the time limit. */
  fluencyAnimals?: string[];
  /** Language the patient took the questionnaire in (en/es/fr/de) — selects the word set to score against. */
  lang?: string;
}

export interface QuestionnaireResult {
  tier: Tier;
  zone: Zone;
  preTestProb: number;
  postTestProb: number;
  testPositive: boolean;
  /** Dubois FWT readout. */
  memory: {
    encoding: number; // immediate cued recall correct (0-5) — was it learned?
    freeRecall: number; // delayed free recall (0-5)
    totalRecall: number; // delayed free + cued recovery (0-5) — drives the tier
    cuedRecovery: number; // words missed freely but recovered by the category cue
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
  mood: { phq2: number; positive: boolean };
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
    } | null;
    /** Cross-domain coherence feature: multiple domains impaired in a consistent way (more specific than any one). */
    coherentProfile: boolean;
  };
  /** The independent signals actually fused into the post-test update (the domain scores feeding the model). */
  fusionSignals: FusionSignal[];
  trace: ScreeningTrace;
}

// ---- Placeholder cutoffs (pending clinical review) ----
/** Delayed total recall (free + cued) at or below this many of 5 is counted as positive. Sensitivity-leaning. */
const TOTAL_RECALL_POSITIVE_AT_MOST = 3;
/** Delayed free recall at or above this is treated as intact memory (no concerning pattern). */
const FREE_RECALL_INTACT_AT_LEAST = 4;
/** Immediate cued recall (encoding) below this many of 5 means the words weren't reliably learned,
 *  so a poor delayed recall is uninterpretable — flag the session low-quality (re-test). PLACEHOLDER. */
const ENCODING_VALID_AT_LEAST = 4;
/** Recognition is "preserved" (rescues the failed recall → retrieval pattern) when the patient
 *  recognizes at least this many of the 5 targets with no more than the allowed false alarms. PLACEHOLDER. */
const RECOGNITION_INTACT_AT_LEAST = 4;
const RECOGNITION_MAX_FALSE_ALARMS = 1;
/** Clock task: fewer captured points than this counts as "not attempted" (missing, not a low score). PLACEHOLDER. */
const CLOCK_MIN_POINTS = 12;
/** Bounding-box ink coverage below this fraction of the canvas = a degenerate drawing (concerning). PLACEHOLDER. */
const CLOCK_MIN_COVERAGE = 0.06;
/** A gap larger than this between consecutive points within one stroke is counted as a hesitation (ms). PLACEHOLDER. */
const CLOCK_HESITATION_GAP_MS = 1500;

/**
 * Animal (category) fluency norms — unique animals named in 60s. PLACEHOLDER table seeded from the
 * normative literature (e.g. Tombaugh et al. 1999): the expected score falls with age and rises with
 * education, around a fixed SD. We report a normative band (within / borderline / below) rather than a
 * flat cutoff — the form clinicians recognize. Norms are language- and culture-specific, so this needs
 * localization + clinical calibration before launch.
 */
const FLUENCY_SD = 5;
const FLUENCY_REFERENCE_EDUCATION = 12; // years of schooling the base means are anchored to
const FLUENCY_BASE_BY_AGE: Record<AgeBand, number> = {
  "55-59": 20,
  "60-64": 19,
  "65-69": 18,
  "70-74": 17,
  "75-79": 16,
  "80-84": 15,
  "85+": 14,
};

function fluencyNorm(ageBand: AgeBand | null, eduYears: number | null, count: number) {
  const base = ageBand ? FLUENCY_BASE_BY_AGE[ageBand] : 20; // unknown/younger -> conservative young reference
  const eduAdj = eduYears == null ? 0 : Math.max(-3, Math.min(4, (eduYears - FLUENCY_REFERENCE_EDUCATION) * 0.4));
  const expectedMean = Math.round((base + eduAdj) * 10) / 10;
  const z = Math.round(((count - expectedMean) / FLUENCY_SD) * 10) / 10;
  const band: "within" | "borderline" | "below" = z >= -1 ? "within" : z >= -1.5 ? "borderline" : "below";
  return { count, expectedMean, sd: FLUENCY_SD, z, band };
}

type WordForm = { en: string[]; es: string[]; fr: string[]; de: string[] };
const LANG_KEYS = ["en", "es", "fr", "de"] as const;
type LangKey = (typeof LANG_KEYS)[number];
const asLang = (l: string | undefined): LangKey => (LANG_KEYS.includes(l as LangKey) ? (l as LangKey) : "en");

/**
 * The five FWT semantic categories (parallel across languages). Each form gives one exemplar word per
 * category, at the matching index. The cue shown for delayed cued recall is the category label.
 * PLACEHOLDER content pending clinician + localization review.
 */
const FWT_CATEGORIES: WordForm = {
  en: ["an animal", "a vehicle", "a fruit", "a tool", "a building"],
  es: ["un animal", "un vehículo", "una fruta", "una herramienta", "un edificio"],
  fr: ["un animal", "un véhicule", "un fruit", "un outil", "un bâtiment"],
  de: ["ein Tier", "ein Fahrzeug", "eine Frucht", "ein Werkzeug", "ein Gebäude"],
};

/** Word forms — words[i] belongs to FWT_CATEGORIES[i]. A bank means different patients get different words. */
const FWT_FORMS: WordForm[] = [
  { en: ["elephant", "truck", "banana", "hammer", "castle"], es: ["elefante", "camión", "plátano", "martillo", "castillo"], fr: ["éléphant", "camion", "banane", "marteau", "château"], de: ["Elefant", "Lastwagen", "Banane", "Hammer", "Schloss"] },
  { en: ["horse", "train", "cherry", "shovel", "church"], es: ["caballo", "tren", "cereza", "pala", "iglesia"], fr: ["cheval", "train", "cerise", "pelle", "église"], de: ["Pferd", "Zug", "Kirsche", "Schaufel", "Kirche"] },
  { en: ["rabbit", "bicycle", "lemon", "wrench", "tower"], es: ["conejo", "bicicleta", "limón", "llave", "torre"], fr: ["lapin", "vélo", "citron", "clé", "tour"], de: ["Kaninchen", "Fahrrad", "Zitrone", "Schraubenschlüssel", "Turm"] },
  { en: ["tiger", "airplane", "grape", "drill", "bridge"], es: ["tigre", "avión", "uva", "taladro", "puente"], fr: ["tigre", "avion", "raisin", "perceuse", "pont"], de: ["Tiger", "Flugzeug", "Traube", "Bohrer", "Brücke"] },
];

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

/** Case- and accent-insensitive normalization so "rio" matches "río", "kuche" matches "Küche", etc. */
const norm = (s: string): string =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

/** Levenshtein edit distance (small single-word inputs). */
function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let cur = new Array<number>(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(cur[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n]!;
}

/**
 * Tolerant word match for the recall task: exact (after norm), or within a small edit distance so a
 * remembered-but-MISSPELLED word isn't scored as a memory failure (typos are common on phones / for
 * older patients, and would otherwise inflate false positives). Short words (<=3 letters) require an
 * exact match — fuzzy matching 2-3 letter words is unsafe (e.g. "ox" vs "ax"). Tolerance is a
 * PLACEHOLDER pending clinical sign-off.
 */
function fuzzyMatch(a: string, b: string): boolean {
  if (a === b) return true;
  const len = Math.max(a.length, b.length);
  if (len <= 3) return false;
  const tol = len >= 8 ? 2 : 1;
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
    acuteOnset: false,
    lowLanguageFluency: false,
    sensoryBlock: false,
    moodScreenPositive: phq2 >= 3,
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

  // ---- Clock-drawing task (brief v3) ----
  const clockDomain = answers.clock ? scoreClock(answers.clock) : null;
  const clockOutcome = clockDomain?.fusionOutcome ?? undefined;

  // ---- Cross-domain coherence feature: memory impaired AND clock degenerate = a consistent profile. ----
  const coherentProfile = testPositive && clockOutcome === "pos";

  // ---- Category fluency vs age/education-adjusted norms (supplementary) ----
  let fluency: QuestionnaireResult["fluency"] = null;
  if (Array.isArray(answers.fluencyAnimals)) {
    const unique = new Set(arr(answers.fluencyAnimals).map(norm).filter((w) => w.length > 0));
    const eduYears = typeof answers.educationYears === "number" ? answers.educationYears : null;
    fluency = fluencyNorm(ageBand, eduYears, unique.size);
  }

  const fusionOptions = {
    ...(fusionPattern ? { memoryPattern: fusionPattern } : {}),
    ...(clockOutcome ? { clock: clockOutcome } : {}),
    ...(coherentProfile ? { coherentProfile: true } : {}),
  };
  const post = computePostTest(intake, testPositive, fusionOptions);
  const trace = explainScreening(intake, { testPositive, ...fusionOptions });
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  const moodPositive = phq2 >= 3;

  // (A) Mood-likely explanation: objective screen normal + high self-concern + positive mood screen.
  const objectiveNormal = post.zone === "rule_out" && !testPositive;
  const concernHigh = answers.memoryConcern === "mild" || answers.memoryConcern === "definite";
  const moodLikelyExplanation = objectiveNormal && concernHigh && moodPositive;

  // (B) Worried-well discordance: high concern, normal objective, no informant concern (self-screen).
  const informantConcern = false; // self-screen has no informant; future informant input flips this
  const worriedWell = { concernHigh, objectiveNormal, informantConcern, isPattern: concernHigh && objectiveNormal && !informantConcern };

  // (C) Session validity: uninterpretable if encoding was poor or a sensory confound is present.
  const validityFlags: string[] = [];
  if (encoding < ENCODING_VALID_AT_LEAST) validityFlags.push("encoding_incomplete");
  if (intake.hearing === "hearing_untreated") validityFlags.push("untreated_hearing");
  // Quality reflects whether the MEMORY result is interpretable (encoding + sensory), which drives retest.
  const quality: "ok" | "low" = validityFlags.length ? "low" : "ok";
  // A clock that was offered but not attempted is missing supplementary data — note it, but it does NOT
  // make the (still-interpretable) memory result low-quality.
  if (clockDomain && !clockDomain.attempted) validityFlags.push("clock_not_attempted");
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
    memory: { encoding, freeRecall, totalRecall, cuedRecovery, max: target.length, pattern },
    fluency,
    mood: { phq2, positive: moodPositive },
    moodLikelyExplanation,
    worriedWell,
    validity,
    recommendation,
    domains: {
      memory: { recall: totalRecall, max: target.length, recognition, fusionPattern },
      visuospatial: clockDomain,
      coherentProfile,
    },
    fusionSignals: post.signals,
    trace,
  };
}
