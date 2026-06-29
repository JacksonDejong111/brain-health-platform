/**
 * Maps the clinical questionnaire's self-report answers onto the deterministic engine, exactly like
 * the conversational flow does — the LLM is not involved. Produces the risk tier, pre/post-test
 * probability, and the contributing-factor trace that the doctor dashboard presents as the analysis.
 */
import {
  computePostTest,
  explainScreening,
  isRecallPositive,
  scoreWordRecall,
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
  recalledWords?: string[];
  /** Language the patient took the questionnaire in (en/es/fr/de) — selects the recall word set to score against. */
  lang?: string;
}

export interface QuestionnaireResult {
  tier: Tier;
  zone: Zone;
  preTestProb: number;
  postTestProb: number;
  testPositive: boolean;
  recall: { correct: number; total: number };
  mood: { phq2: number; positive: boolean };
  trace: ScreeningTrace;
}

/**
 * Multilingual recall word bank (3 concrete nouns per form, parallel across languages). A larger
 * bank means different patients get different words (less practice/coaching), and the words match
 * the patient's language. PLACEHOLDER clinical content pending clinician + localization review.
 */
type WordForm = { en: string[]; es: string[]; fr: string[]; de: string[] };
const RECALL_BANK: WordForm[] = [
  { en: ["banana", "sunrise", "chair"], es: ["plátano", "amanecer", "silla"], fr: ["banane", "aurore", "chaise"], de: ["Banane", "Sonnenaufgang", "Stuhl"] },
  { en: ["leader", "season", "table"], es: ["líder", "estación", "mesa"], fr: ["chef", "saison", "table"], de: ["Anführer", "Jahreszeit", "Tisch"] },
  { en: ["village", "kitchen", "baby"], es: ["pueblo", "cocina", "bebé"], fr: ["village", "cuisine", "bébé"], de: ["Dorf", "Küche", "Baby"] },
  { en: ["river", "nation", "finger"], es: ["río", "nación", "dedo"], fr: ["rivière", "nation", "doigt"], de: ["Fluss", "Nation", "Finger"] },
  { en: ["captain", "garden", "picture"], es: ["capitán", "jardín", "cuadro"], fr: ["capitaine", "jardin", "image"], de: ["Kapitän", "Garten", "Bild"] },
  { en: ["daughter", "mountain", "sky"], es: ["hija", "montaña", "cielo"], fr: ["fille", "montagne", "ciel"], de: ["Tochter", "Berg", "Himmel"] },
  { en: ["apple", "candle", "window"], es: ["manzana", "vela", "ventana"], fr: ["pomme", "bougie", "fenêtre"], de: ["Apfel", "Kerze", "Fenster"] },
  { en: ["doctor", "bridge", "flower"], es: ["médico", "puente", "flor"], fr: ["médecin", "pont", "fleur"], de: ["Arzt", "Brücke", "Blume"] },
  { en: ["train", "letter", "forest"], es: ["tren", "carta", "bosque"], fr: ["train", "lettre", "forêt"], de: ["Zug", "Brief", "Wald"] },
  { en: ["clock", "market", "island"], es: ["reloj", "mercado", "isla"], fr: ["horloge", "marché", "île"], de: ["Uhr", "Markt", "Insel"] },
];

const LANG_KEYS = ["en", "es", "fr", "de"] as const;
type LangKey = (typeof LANG_KEYS)[number];
const asLang = (l: string | undefined): LangKey => (LANG_KEYS.includes(l as LangKey) ? (l as LangKey) : "en");

/** Stable per-screening form: derived from the (random) token, so GET and scoring agree with no extra storage. */
function formIndexFor(token: string): number {
  let sum = 0;
  for (let i = 0; i < token.length; i++) sum = (sum + token.charCodeAt(i)) % 1_000_000;
  return sum % RECALL_BANK.length;
}

/** The full {en,es,fr,de} word set for a screening — returned to the client so it can show the active language. */
export function recallWordSetForToken(token: string): WordForm {
  return RECALL_BANK[formIndexFor(token)]!;
}

/** The words to score against, in the language the patient used. */
export function recallWordsForToken(token: string, lang: string | undefined): string[] {
  return recallWordSetForToken(token)[asLang(lang)];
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

export function scoreQuestionnaire(
  answers: QuestionnaireAnswers,
  ageBand: AgeBand | null,
  targetWords: string[],
): QuestionnaireResult {
  const intake = buildIntake(answers, ageBand);
  const target = targetWords.map(norm);
  const recalled = (answers.recalledWords ?? [])
    .filter((w): w is string => typeof w === "string")
    .map(norm);
  const recall = scoreWordRecall(target, recalled);
  const testPositive = isRecallPositive(recall.correct);
  const post = computePostTest(intake, testPositive);
  const trace = explainScreening(intake, { testPositive });
  const phq2 = (answers.phq2LittleInterest ?? 0) + (answers.phq2Down ?? 0);
  return {
    tier: post.tier,
    zone: post.zone,
    preTestProb: post.preTestProb,
    postTestProb: post.postTestProb,
    testPositive,
    recall: { correct: recall.correct, total: recall.total },
    mood: { phq2, positive: phq2 >= 3 },
    trace,
  };
}
