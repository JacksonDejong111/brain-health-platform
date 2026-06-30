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
import type { AgeBand, CardiometabolicCode, Intake, Tier, Zone } from "@dp/contracts";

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
  trace: ScreeningTrace;
}

// ---- Placeholder cutoffs (pending clinical review) ----
/** Delayed total recall (free + cued) at or below this many of 5 is counted as positive. Sensitivity-leaning. */
const TOTAL_RECALL_POSITIVE_AT_MOST = 3;
/** Delayed free recall at or above this is treated as intact memory (no concerning pattern). */
const FREE_RECALL_INTACT_AT_LEAST = 4;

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

/** The FWT spec for a screening: the words to encode + their category cues, per language. */
export function fwtSpecForToken(token: string): { words: WordForm; categories: WordForm } {
  return { words: FWT_FORMS[formIndexFor(token)]!, categories: FWT_CATEGORIES };
}

/** Case- and accent-insensitive normalization so "rio" matches "río", "kuche" matches "Küche", etc. */
const norm = (s: string): string =>
  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();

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
  const immediate = arr(answers.immediateCued).map(norm);
  const freeSet = new Set(arr(answers.freeRecall).map(norm).filter((w) => w.length > 0));
  const cued = arr(answers.delayedCued).map(norm);

  // Encoding: immediate cued recall is positional (the answer to category i should be word i).
  let encoding = 0;
  for (let i = 0; i < target.length; i++) if (immediate[i] && immediate[i] === target[i]) encoding++;

  // A word is recalled freely (order-independent) or recovered by its category cue (positional).
  let freeRecall = 0;
  let totalRecall = 0;
  for (let i = 0; i < target.length; i++) {
    const free = freeSet.has(target[i]!);
    const byCue = cued[i] === target[i];
    if (free) freeRecall++;
    if (free || byCue) totalRecall++;
  }
  const cuedRecovery = totalRecall - freeRecall;
  const testPositive = totalRecall <= TOTAL_RECALL_POSITIVE_AT_MOST;
  const pattern: "intact" | "retrieval" | "storage" =
    freeRecall >= FREE_RECALL_INTACT_AT_LEAST ? "intact" : totalRecall >= FREE_RECALL_INTACT_AT_LEAST ? "retrieval" : "storage";

  // ---- Category fluency vs age/education-adjusted norms (supplementary) ----
  let fluency: QuestionnaireResult["fluency"] = null;
  if (Array.isArray(answers.fluencyAnimals)) {
    const unique = new Set(arr(answers.fluencyAnimals).map(norm).filter((w) => w.length > 0));
    const eduYears = typeof answers.educationYears === "number" ? answers.educationYears : null;
    fluency = fluencyNorm(ageBand, eduYears, unique.size);
  }

  const post = computePostTest(intake, testPositive);
  const trace = explainScreening(intake, { testPositive });
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  return {
    tier: post.tier,
    zone: post.zone,
    preTestProb: post.preTestProb,
    postTestProb: post.postTestProb,
    testPositive,
    memory: { encoding, freeRecall, totalRecall, cuedRecovery, max: target.length, pattern },
    fluency,
    mood: { phq2, positive: phq2 >= 3 },
    trace,
  };
}
