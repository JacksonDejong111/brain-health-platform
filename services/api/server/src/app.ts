import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import {
  checkEligibility,
  computeConfirmatory,
  computePostTest,
  computePreTest,
  associativeForm,
  explainScreening,
  insightDiscrepancy,
  isAssociativePositive,
  isRecallPositive,
  recallForm,
  scoreAssociativeRecall,
  scoreInstrument,
  scoreMiniCog,
  scoreSerialSevens,
  scoreWordRecall,
  serialClockNormal,
  stage1Outcome,
} from "@dp/scoring";
import { distressMicroCopy, renderResult, routesToClinician } from "@dp/routing";
import { decideTriage } from "@dp/triage";
import {
  ConversationOrchestrator,
  NoopSafetyClassifier,
  type LlmClient,
  type LlmMessage,
  type SafetyClassifier,
} from "@dp/conversation";
import { ACTIVE_VERSION, getAdaptationConfig, getClinicConsentCopy, getCognitiveTasksConfig, getConsentCopy, getFormSafetyConfig, getGovernanceConfig, getInstrumentsConfig, getMonitoringConfig, getPrognosisConfig, getScoringConfig } from "@dp/config";
import type {
  AgeBand,
  AuditStore,
  ChatStore,
  ConsentStore,
  MonitoringStore,
  PersistedAgeBand,
  ProfileStore,
  ReferralStore,
  SafetyFlagStore,
  ScreeningRecord,
  ScreeningStore,
  SpeechStore,
  Target,
  Test,
} from "@dp/contracts";
import type { SpeechAnalyticsClient } from "./speech-client.js";
import { type DbClient, type JobQueue, type PgClinicRepo, type PgDataSubjectRepo, type TxClient, withPrincipal } from "@dp/db";
import { buildIntake, clockTimeForToken, fwtSpecForToken, namingSpecForToken, speedSpecForToken, trailSpecForToken, scoreQuestionnaire, type QuestionnaireAnswers, type QuestionnaireResult } from "./clinic-scoring.js";
import { computeCalibrationStatus } from "./calibration-status.js";
import { audioStoreConfigured, uploadScreeningAudio } from "./audio-store.js";
import {
  chatBodySchema,
  cognitiveBodySchema,
  instrumentScoreBodySchema,
  intakeBodySchema,
  monitoringSessionBodySchema,
  profileBodySchema,
  screeningAnswersBodySchema,
  testResultBodySchema,
  toIntake,
} from "./schemas.js";
import { type PrincipalVerifier, resolveVerifier } from "./auth.js";
import { toFhirBundle, type FhirClient } from "./fhir.js";
import type { Notifier } from "./notify.js";
import { buildScreeningsCsv } from "./clinic-export.js";
import { buildScreeningsXlsx } from "./clinic-xlsx.js";
import { registerStaticClient } from "./static-client.js";
import { seedDev, seedAllClinics } from "./dev-seed.js";
import { InMemoryScreeningStore } from "./store.js";
import { EVALUATE_DECLINE, type EvaluateDeclineJob } from "./worker.js";

export interface BuildAppOptions {
  /** Persistence boundary. Defaults to the in-memory store (fast tests / local dev). */
  store?: ScreeningStore;
  /** Monitoring persistence. When provided together with `queue`, the monitoring ingest route is enabled. */
  monitoringStore?: MonitoringStore;
  /** Job queue for off-request-path detection. Required (with monitoringStore) for the monitoring route. */
  queue?: JobQueue;
  /** Raw DB client for principal-scoped (RLS-enforced) reads. Enables /me/* and /tenant/* routes. */
  db?: DbClient;
  /** LLM client for the conversational triage front door. When provided, enables POST /chat. */
  llm?: LlmClient;
  /** LLM contextual safety arm. Defaults to no-op (deterministic net only); server.ts injects
   *  the real LlmSafetyClassifier in production. (Default no-op keeps route tests deterministic.) */
  safetyClassifier?: SafetyClassifier;
  /** Persists chat transcripts (health data). When provided, /chat stores the conversation. */
  chatStore?: ChatStore;
  /** Consent records. With speechStore + speechAnalytics, enables /me/consent + /me/speech-analysis (§3).
   *  With chatStore alone it also enables the clinician-share consent grant/revoke/list routes. */
  consentStore?: ConsentStore;
  /** Audit log writer (Brief constraint 10). When provided, consent grants/revokes are audited. */
  auditStore?: AuditStore;
  /** Referral acknowledgement writes. With `db`, enables the clinician acknowledge route. */
  referralStore?: ReferralStore;
  /** Persists fired safety flags (Safety-Interrupt §5). With chatStore + llm, /chat loads prior
   *  flags (priorFlags) and persists new ones so a flag reaches the disclosure + handoff. */
  safetyStore?: SafetyFlagStore;
  /** Stable demographic profile (DOB/sex/education) captured once and reused, so the chat doesn't
   *  re-ask. With chatStore, enables GET/POST /me/profile and feeds the conversation. */
  profileStore?: ProfileStore;
  /** Persists passive-speech samples (§3/§4); also supplies the latest speech signal for §2 fusion. */
  speechStore?: SpeechStore;
  /** Analytics client for consent-gated speech analysis (§3). */
  speechAnalytics?: SpeechAnalyticsClient;
  /** Absolute path to the employee PWA to serve at /app. Local dev only. */
  clientDir?: string;
  /** Absolute path to the employer dashboard to serve at /employer. Local dev only. */
  employerClientDir?: string;
  /** Absolute path to the clinician portal to serve at /clinician-app. Local dev only. */
  clinicianClientDir?: string;
  /** Absolute path to the demo hub (landing + evaluation report) to serve at /demo. Local dev only. */
  demoClientDir?: string;
  /** Absolute path to the clinical doctor app to serve at /clinic. Local dev only. */
  clinicClientDir?: string;
  /** Absolute path to the patient questionnaire app to serve at /screen. Local dev only. */
  screenClientDir?: string;
  /** Static dir for the multi-brand demo overlay (served at /brands). */
  brandsClientDir?: string;
  /** Persistence for the clinical product (doctor registers patient -> link -> patient screens). */
  clinicStore?: PgClinicRepo;
  /** GDPR data-subject rights for the employee side: /me/export (access/portability) + /me/erase (erasure). */
  dataSubjectStore?: PgDataSubjectRepo;
  /**
   * Public client config exposed at GET /config so the static PWAs learn where to
   * authenticate. PUBLIC values only — the Supabase URL and the anon (publishable) key,
   * both meant to ship in client code. When unset, /config returns nulls and the clients
   * fall back to the dev-shim header.
   */
  publicConfig?: { supabaseUrl?: string; supabaseAnonKey?: string };
  /**
   * The platform's single fast-track clinician id (the brief's "Delonia" model). The
   * employee's "share with my clinician" consent is directed at THIS id — the server owns
   * it so an employee can't target an arbitrary clinician. Deployment config (per-tenant in
   * a fuller build). When unset, the clinician-share grant route returns 503.
   */
  fastTrackClinicianId?: string;
  /**
   * Request -> Principal verifier. Defaults to `resolveVerifier()`, which uses real
   * Supabase JWT verification when SUPABASE_JWT_SECRET is set, refuses the dev shim in
   * production, and otherwise (non-prod) trusts the x-dp-claims header. Tests inject a
   * verifier directly. This is the confidentiality firewall's auth boundary.
   */
  authVerifier?: PrincipalVerifier;
  /**
   * Abuse protection, off by default so tests (many injects from one IP) aren't throttled;
   * server.ts enables it in real deployments. `rateLimit` turns on a small in-memory limiter
   * (dependency-free, per-instance) — a global per-IP cap plus a tighter cap on the public
   * token routes and the LLM-backed /chat (token-cost abuse). `hsts` adds Strict-Transport-
   * Security (HTTPS deployments only). Other security headers (CSP, frame/sniff/referrer) are
   * always applied.
   */
  rateLimit?: boolean;
  hsts?: boolean;
  /** Enable Fastify's structured (pino) request logging. Off by default so tests stay quiet;
   *  server.ts turns it on in real deployments (observability). */
  logger?: boolean;
  /** Require MFA (token `aal: "aal2"`) for PHI roles. Opt-in (server.ts: REQUIRE_MFA=1). */
  requireMfa?: boolean;
  /**
   * Optional FHIR client for pushing a screening summary to a hospital EHR (constraint: we push a
   * summary back into the record; we never ingest imaging/EEG). When unset, the FHIR EXPORT endpoint
   * still works; only the push endpoint returns 503. server.ts wires an HttpFhirClient when
   * FHIR_BASE_URL is set.
   */
  fhirClient?: FhirClient;
  /**
   * Optional notifier for patient invites + clinician alerts (screening completed, retest due).
   * When unset, no messages are sent. server.ts wires an HttpNotifier when NOTIFY_WEBHOOK_URL is set;
   * the hospital's gateway turns the webhook payload into email/SMS. Payloads carry IDs + a link only.
   */
  notifier?: Notifier;
}

// Consent wording is versioned config (single source of truth; PLACEHOLDER pending legal
// sign-off). Each consent record stores the exact text + its version (audit trail).
const CONSENT_COPY = getConsentCopy();
// Patient-facing GDPR consent copy for the /screen flow (versioned; clinic = controller). PLACEHOLDER.
const CLINIC_CONSENT_COPY = getClinicConsentCopy();

const DEFAULT_TARGET: Target = "dementia";
const DEFAULT_TEST: Test = "mini_cog";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// A patient screening link is a capability URL (a 122-bit token). Cap how long an unused invite
// stays valid so a leaked-but-never-used link can't be redeemed indefinitely. A completed screening
// is already closed (409). PLACEHOLDER window pending clinical/ops sign-off.
const SCREENING_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const screeningTokenExpired = (status: string, createdAt: string): boolean =>
  status !== "completed" && Date.now() - new Date(createdAt).getTime() > SCREENING_TOKEN_TTL_MS;

/** Deterministically derive the age band from a date of birth (the engine, never the LLM). */
function ageBandFromDob(dob: string | Date, now = new Date()): string {
  // Accept a bare "yyyy-mm-dd" string, a full ISO timestamp, OR a Date object — the Postgres `date`
  // column comes back from the driver as a Date, so string-concatenating a time onto it broke parsing
  // and silently fell through to "below-55". new Date(dob) handles all three forms.
  const d = typeof dob === "string" && /^\d{4}-\d{2}-\d{2}$/.test(dob) ? new Date(`${dob}T00:00:00Z`) : new Date(dob);
  if (Number.isNaN(d.getTime())) return "below-55";
  let age = now.getUTCFullYear() - d.getUTCFullYear();
  const m = now.getUTCMonth() - d.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < d.getUTCDate())) age -= 1;
  if (age < 55) return "below-55";
  if (age < 60) return "55-59";
  if (age < 65) return "60-64";
  if (age < 70) return "65-69";
  if (age < 75) return "70-74";
  if (age < 80) return "75-79";
  if (age < 85) return "80-84";
  return "85+";
}

/** Shape a clinic screening for the doctor's list (includes the patient link to re-copy). */
function clinicSummary(row: import("@dp/db").ClinicScreening) {
  const result = (row.result ?? null) as
    | {
        tier?: number;
        zone?: string;
        postTestProb?: number;
        memory?: { pattern?: string };
        fluency?: { band?: string } | null;
        domains?: {
          executive?: { fusionOutcome?: string | null } | null;
          processingSpeed?: { fusionOutcome?: string | null } | null;
          visuospatial?: { fusionOutcome?: string | null } | null;
        } | null;
      }
    | null;
  // Aggregate per-domain "flagged" booleans — the same non-identifying signal class as tier/memoryPattern,
  // so the Reports cognitive-domains chart can summarize them without exposing raw per-domain scores.
  const dom = result?.domains ?? null;
  const domainFlags = result
    ? {
        memory: !!result.memory?.pattern && result.memory.pattern !== "intact",
        executive: dom?.executive?.fusionOutcome === "pos",
        attention: dom?.processingSpeed?.fusionOutcome === "pos",
        language: result.fluency?.band === "below",
        visuo: dom?.visuospatial?.fusionOutcome === "pos",
      }
    : null;
  return {
    id: row.id,
    patientLabel: row.patientLabel,
    patientDob: row.patientDob,
    status: row.status,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
    token: row.token,
    path: `/screen?token=${row.token}`,
    // Includes memoryPattern + per-domain flags (aggregate, like tier) so the Reports charts can summarize.
    result: result
      ? { tier: result.tier, zone: result.zone, postTestProb: result.postTestProb, memoryPattern: result.memory?.pattern ?? null, domainFlags }
      : null,
  };
}

/**
 * Server-computed demographic DISPLAY flags for the clinician detail view (audit M15): the under-55
 * caution and the low-education note. Computing them here keeps the thresholds out of client JS — the
 * 55 floor comes from ageBandFromDob's own band boundary (the single server-side source), the education
 * reference from adaptation config — so a client can't drift from the calibrated value. Display-only
 * decision support; NOT a tier gate.
 */
function demographicFlags(row: import("@dp/db").ClinicScreening) {
  const answers = (row.answers ?? {}) as { educationYears?: unknown };
  const eduRef = getAdaptationConfig().demographics?.education_years_reference;
  const edu = typeof answers.educationYears === "number" ? answers.educationYears : null;
  return {
    ageCaution: row.patientDob ? ageBandFromDob(row.patientDob) === "below-55" : false,
    lowEducation: edu !== null && eduRef !== undefined && edu < eduRef,
  };
}

/** Full clinic screening for the doctor's detail view (analysis + raw answers). */
function clinicDetail(row: import("@dp/db").ClinicScreening) {
  return { ...clinicSummary(row), result: row.result, answers: row.answers, demographicFlags: demographicFlags(row) };
}

function briefOut(b: import("@dp/db").ScreeningBrief | null) {
  if (!b) return null;
  const r = (b.result ?? null) as { tier?: number; zone?: string; postTestProb?: number; memory?: { pattern?: string }; monitoringRisk?: { stratum?: string } } | null;
  return {
    id: b.id,
    status: b.status,
    createdAt: b.createdAt,
    completedAt: b.completedAt,
    token: b.token,
    path: `/screen?token=${b.token}`,
    // monitoringRisk: the clinician-only prognostic stratum (rule-out screens only) — for the dashboard badge.
    result: r ? { tier: r.tier, zone: r.zone, postTestProb: r.postTestProb, memoryPattern: r.memory?.pattern ?? null, monitoringRisk: r.monitoringRisk?.stratum ?? null } : null,
  };
}

/** Retest cadence: next-due date + status from the latest COMPLETED screening's band + any override. */
function dueInfo(p: import("@dp/db").PatientSummary, now = Date.now()) {
  const cfg = getMonitoringConfig();
  const lc = p.latestCompleted;
  // Default band interval (used when no completed screening yet, just to show the override default).
  const bandOf = (tier: number | undefined) => (tier === 0 ? "low" : tier === 3 ? "elevated" : "some");
  if (!lc || !lc.completedAt) {
    return { nextDue: null, dueStatus: "awaiting_first" as const, intervalDays: p.intervalDays };
  }
  const result = lc.result as { tier?: number; monitoringRisk?: { stratum?: string } } | null;
  const tier = result?.tier;
  const baseInterval = p.intervalDays ?? cfg.intervalDaysByBand[bandOf(tier)];
  // Prognostic monitoring risk (clinician-only) personalizes the cadence for rule-out screens: a higher
  // baseline-risk stratum shortens the re-screen interval. A clinician's manual override always wins.
  const stratum = result?.monitoringRisk?.stratum;
  const factor = p.intervalDays == null && stratum ? getPrognosisConfig().cadence_factor[stratum] ?? 1 : 1;
  const interval = Math.max(cfg.minIntervalDays, Math.round(baseInterval * factor));
  const next = new Date(lc.completedAt);
  next.setDate(next.getDate() + interval);
  // An outstanding re-invite (newer than the last completed) means a screening is already pending.
  const pending = !!(p.latest && p.latest.status === "invited" && p.latest.id !== lc.id);
  const days = Math.ceil((next.getTime() - now) / 86_400_000);
  const dueStatus = pending ? ("pending" as const) : days < 0 ? ("overdue" as const) : days <= cfg.dueSoonWindowDays ? ("due_soon" as const) : ("up_to_date" as const);
  return { nextDue: next.toISOString(), dueStatus, intervalDays: interval, dueInDays: days };
}

/** Shape a patient (latest + latest-completed + retest cadence) for the dashboard list. */
function patientSummary(p: import("@dp/db").PatientSummary) {
  const due = dueInfo(p);
  return {
    id: p.id,
    label: p.label,
    mrn: p.mrn,
    dob: p.dob,
    intervalOverride: p.intervalDays,
    createdAt: p.createdAt,
    screeningCount: p.screeningCount,
    completedCount: p.completedCount,
    latest: briefOut(p.latest),
    latestCompleted: briefOut(p.latestCompleted),
    nextDue: due.nextDue,
    dueStatus: due.dueStatus,
    intervalDays: due.intervalDays,
  };
}

type ClinicResultShape = {
  tier?: number;
  postTestProb?: number;
  memory?: { totalRecall?: number; freeRecall?: number; max?: number; pattern?: string };
  fluency?: { count?: number } | null;
};

/** Patient detail: timeline + per-visit trend metrics + a confirmed-decline flag (placeholder heuristic). */
function patientDetailPayload(patient: import("@dp/db").ClinicPatient, screenings: import("@dp/db").ClinicScreening[]) {
  const briefs = screenings.map((s) => ({ id: s.id, status: s.status, result: s.result, createdAt: s.createdAt, completedAt: s.completedAt, token: s.token }));
  const newest = (a: { completedAt: string | null; createdAt: string }, b: { completedAt: string | null; createdAt: string }) =>
    new Date(b.completedAt ?? b.createdAt).getTime() - new Date(a.completedAt ?? a.createdAt).getTime();
  const latest = [...briefs].sort(newest)[0] ?? null;
  const completedAsc = briefs
    .filter((b) => b.status === "completed" && b.completedAt)
    .sort((a, b) => new Date(a.completedAt!).getTime() - new Date(b.completedAt!).getTime());
  const latestCompleted = completedAsc[completedAsc.length - 1] ?? null;

  const summaryLike: import("@dp/db").PatientSummary = {
    id: patient.id, label: patient.label, mrn: patient.mrn, dob: patient.dob, intervalDays: patient.intervalDays,
    createdAt: patient.createdAt, screeningCount: briefs.length, completedCount: completedAsc.length,
    latest, latestCompleted,
  };
  const due = dueInfo(summaryLike);

  const metric = (b: { id: string; completedAt: string | null; result: unknown }) => {
    const r = (b.result ?? null) as ClinicResultShape | null;
    return {
      id: b.id,
      date: b.completedAt,
      totalRecall: r?.memory?.totalRecall ?? null,
      freeRecall: r?.memory?.freeRecall ?? null,
      recallMax: r?.memory?.max ?? 5,
      fluencyCount: r?.fluency ? r.fluency.count ?? null : null,
      postPct: r?.postTestProb != null ? Math.round(r.postTestProb * 100) : null,
      pattern: r?.memory?.pattern ?? null,
    };
  };
  const trend = completedAsc.map(metric);

  // Confirmed decline: sustained drop vs baseline across the last `confirmConsecutive` visits. PLACEHOLDER.
  const rc = getMonitoringConfig().reliableChange;
  let declineConfirmed = false;
  let declineMetric: "recall" | "risk" | null = null;
  if (trend.length >= rc.confirmConsecutive + 1) {
    const base = trend[0]!;
    const below = (v: (typeof trend)[number]) =>
      (base.totalRecall != null && v.totalRecall != null && base.totalRecall - v.totalRecall >= rc.recallDropPoints) ||
      (base.postPct != null && v.postPct != null && v.postPct - base.postPct >= rc.postProbRisePct);
    declineConfirmed = trend.slice(-rc.confirmConsecutive).every(below);
    if (declineConfirmed) {
      const last = trend[trend.length - 1]!;
      declineMetric = base.totalRecall != null && last.totalRecall != null && base.totalRecall - last.totalRecall >= rc.recallDropPoints ? "recall" : "risk";
    }
  }

  // (D) Confident rule-out: >=2 completed visits, all cleared (tier 0), and no confirmed decline ->
  // stable within-person. The strongest, safest reassurance ("stable over N screenings; keep
  // monitoring remotely, no visit"). Threshold is a PLACEHOLDER pending clinical sign-off.
  const completedTiers = completedAsc.map((b) => ((b.result ?? null) as ClinicResultShape | null)?.tier ?? null);
  const stableRuleOut = completedTiers.length >= 2 && completedTiers.every((t) => t === 0) && !declineConfirmed;

  // Risk spread across screenings — surface the RANGE (not an average, which would hide the pattern).
  // A wide spread across visits flags inconsistent sessions to interpret with caution / re-test.
  const riskPcts = trend.map((v) => v.postPct).filter((v): v is number => v != null);
  const RISK_INCONSISTENT_SPREAD = getMonitoringConfig().inconsistentSpreadPct; // percentage points (config; PLACEHOLDER)
  const riskRange = riskPcts.length >= 2
    ? {
        min: Math.min(...riskPcts),
        max: Math.max(...riskPcts),
        latest: riskPcts[riskPcts.length - 1]!,
        count: riskPcts.length,
        inconsistent: Math.max(...riskPcts) - Math.min(...riskPcts) >= RISK_INCONSISTENT_SPREAD,
      }
    : null;

  return {
    id: patient.id,
    label: patient.label,
    mrn: patient.mrn,
    dob: patient.dob,
    consentWithdrawnAt: patient.consentWithdrawnAt,
    disposition: patient.disposition,
    dispositionNote: patient.dispositionNote,
    dispositionAt: patient.dispositionAt,
    stableRuleOut,
    stableCount: completedTiers.length,
    riskRange,
    intervalOverride: patient.intervalDays,
    intervalDays: due.intervalDays,
    nextDue: due.nextDue,
    dueStatus: due.dueStatus,
    screeningCount: briefs.length,
    completedCount: completedAsc.length,
    decline: { confirmed: declineConfirmed, metric: declineMetric },
    trend,
    screenings: screenings.map((s) => ({ id: s.id, status: s.status, createdAt: s.createdAt, completedAt: s.completedAt, result: s.result, answers: s.answers })),
  };
}

/** Assemble the full scored payload for a screening record whose test has run. */
function scoredPayload(record: ScreeningRecord) {
  const tier = record.tier!;
  const result = renderResult({
    tier,
    lowConfidence: record.lowConfidence,
    moodFlag: record.moodFlag,
  });
  return {
    sessionId: record.id,
    stage: "post_test" as const,
    tier,
    preTestProb: record.pretestProb,
    postTestProb: record.posttestProb,
    lowConfidence: record.lowConfidence,
    moodFlag: record.moodFlag,
    result,
    // Handoff is OFFERED only — never auto-sent. Actual delivery is per-event,
    // explicit-consent-gated, and out of scope for this layer (system-arch §5).
    handoff: {
      offered: routesToClinician(tier, record.moodFlag),
      note: "Offer only. No summary is sent without the user's explicit, per-event consent.",
    },
    // Client surfaces this only if the user lingers on / reacts to a Tier 2/3 result.
    distressMicroCopy: distressMicroCopy(tier),
    // Deterministic triage decision the (future) conversational layer phrases but never alters.
    triage: decideTriage({ tier, lowConfidence: record.lowConfidence, moodFlag: record.moodFlag }),
    // Signal trace: how each answer moved the probability (the "it tracks your data" view).
    trace: explainScreening(record.intake, {
      testPositive: record.testPositive ?? undefined,
      target: record.target,
    }),
  };
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const store = options.store ?? new InMemoryScreeningStore();
  const { monitoringStore, queue, db, llm, chatStore, consentStore, auditStore, referralStore, safetyStore, profileStore, speechStore, speechAnalytics, clientDir, employerClientDir, clinicianClientDir, demoClientDir, clinicClientDir, screenClientDir, brandsClientDir, clinicStore, dataSubjectStore, fastTrackClinicianId, fhirClient, notifier } =
    options;
  // Resolve the auth boundary once at boot. In production this THROWS unless a real JWT
  // secret is configured — the dev shim must never ship (firewall guarantee).
  const baseVerify: PrincipalVerifier = options.authVerifier ?? resolveVerifier();
  // Optional MFA enforcement: when on, PHI roles must present an MFA-verified token (Supabase sets
  // `aal: "aal2"` after a second factor). Opt-in (server sets it from REQUIRE_MFA) — enabling it
  // requires MFA actually enrolled, or logins are refused. Service role is exempt.
  const MFA_ROLES = new Set(["employee", "employer_admin", "clinician", "org_admin"]);
  const verifyPrincipal: PrincipalVerifier = options.requireMfa
    ? async (request) => {
        const p = await baseVerify(request);
        if (p && MFA_ROLES.has(p.role) && p.claims.aal !== "aal2") return null;
        return p;
      }
    : baseVerify;
  // Redact the screening capability token from anything logged (audit H5): it's a bearer credential
  // that grants read of the patient label + submit of their answers, so it must never land in access logs.
  const redactUrl = (u: string): string =>
    u
      .replace(/\/screening\/[^/?#]+/g, "/screening/[redacted]")
      .replace(/([?&]token=)[^&#]+/gi, "$1[redacted]");
  const app = Fastify({
    logger: options.logger
      ? {
          serializers: {
            req: (req) => ({
              method: req.method,
              url: redactUrl(String(req.url ?? "")),
              hostname: req.hostname,
              remoteAddress: req.ip,
            }),
          },
        }
      : false,
  });

  // Central error handler: log the full error server-side, return a generic body (no stack/detail
  // leak to the client). Preserves explicit 4xx status codes; everything else is a 500.
  app.setErrorHandler((err: Error & { statusCode?: number; code?: string }, request, reply) => {
    request.log.error({ err }, "request_error");
    const code = typeof err.statusCode === "number" && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    reply.code(code).send({ error: code === 500 ? "internal_error" : err.code || "error" });
  });

  // Security headers on every response (defense in depth; clickjacking + MIME-sniff + referrer
  // leakage). CSP is intentionally inline-tolerant: the dependency-free PWAs use inline styles and
  // load same-origin scripts, and must reach Supabase over https for auth. `frame-ancestors 'none'`
  // + `object-src 'none'` + `base-uri 'self'` are the high-value hardening bits.
  const CSP = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "img-src 'self' data:",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self' 'unsafe-inline'",
    "connect-src 'self' https:",
  ].join("; ");
  const hstsEnabled = options.hsts ?? false;
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("X-Frame-Options", "DENY");
    reply.header("Referrer-Policy", "no-referrer");
    reply.header("Cross-Origin-Opener-Policy", "same-origin");
    reply.header("Content-Security-Policy", CSP);
    if (hstsEnabled) reply.header("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    return payload;
  });

  // Basic abuse protection (opt-in; server.ts turns it on). Dependency-free fixed-window limiter,
  // per-instance and in-memory — a first line against brute force / token-cost abuse, NOT a
  // distributed rate limiter. A global per-IP cap, plus a tighter cap on the unauthenticated token
  // routes and the LLM-backed /chat. Off in tests (many injects from 127.0.0.1 would trip it).
  if (options.rateLimit) {
    const windowMs = 60_000;
    const limiter = (max: number) => {
      const hits = new Map<string, { count: number; resetAt: number }>();
      return (key: string, now: number): boolean => {
        const e = hits.get(key);
        if (!e || now >= e.resetAt) {
          hits.set(key, { count: 1, resetAt: now + windowMs });
          if (hits.size > 10_000) for (const [k, v] of hits) if (now >= v.resetAt) hits.delete(k); // bounded
          return true;
        }
        e.count += 1;
        return e.count <= max;
      };
    };
    const globalAllow = limiter(300);
    const strictAllow = limiter(20);
    const STRICT = [/^\/screening\//, /^\/chat$/, /^\/instruments\b/];
    app.addHook("onRequest", async (request, reply) => {
      const ip = request.ip || "unknown";
      const now = Date.now();
      const path = request.url.split("?", 1)[0] ?? request.url;
      if (!globalAllow(ip, now)) return reply.code(429).send({ error: "rate_limited" });
      if (STRICT.some((re) => re.test(path)) && !strictAllow(ip, now)) {
        return reply.code(429).send({ error: "rate_limited" });
      }
    });
  }

  // Health/readiness: checks the DB connection (not just liveness), so an orchestrator can tell a
  // wedged instance from a healthy one.
  app.get("/health", async (_request, reply) => {
    if (db) {
      try {
        await db.query("select 1");
      } catch {
        return reply.code(503).send({ status: "degraded", db: "down" });
      }
    }
    return { status: "ok", db: db ? "ok" : "n/a" };
  });

  /**
   * GET /config — public client bootstrap. Lets the static PWAs discover where to
   * authenticate (Supabase URL + anon key — both public). Returns nulls when Supabase isn't
   * configured, which signals the clients to use the dev-shim header (local dev).
   */
  app.get("/config", async () => ({
    supabaseUrl: options.publicConfig?.supabaseUrl ?? null,
    supabaseAnonKey: options.publicConfig?.supabaseAnonKey ?? null,
  }));

  /**
   * GET /instruments — the canonical, freely-usable instrument CONTENT (AD8, IQCODE, FAQ, PHQ-2,
   * PHQ-9, GPCOG): the real items + instructions, so a client renders the questions a real screen
   * asks. Returns content only — cutoffs/LRs are engine internals and stay server-side.
   */
  app.get("/instruments", async () => {
    const out: Record<string, unknown> = {};
    for (const [key, d] of Object.entries(getInstrumentsConfig().instruments)) {
      // Never expose the self-harm item text (e.g. PHQ-9 item 9) to a client (audit): the safety layer
      // owns suicide-ideation, and the bot must never ask it. It's still scored server-side from the
      // full config; it's just omitted from the renderable content payload.
      const items = typeof d.self_harm_item_index === "number"
        ? d.items.filter((_, i) => i !== d.self_harm_item_index)
        : d.items;
      out[key] = {
        name: d.name,
        domain: d.domain,
        respondent: d.respondent,
        scale: d.scale,
        instruction: d.instruction,
        items,
      };
    }
    return { instruments: out };
  });

  /**
   * POST /instruments/:name/score — deterministic scoring of an instrument from raw item
   * responses (booleans for AD8, numbers otherwise). Stateless calculator; nothing is stored.
   */
  app.post<{ Params: { name: string } }>("/instruments/:name/score", async (request, reply) => {
    const parsed = instrumentScoreBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_responses", issues: parsed.error.issues });
    }
    const responses = parsed.data.responses.map((v) => (typeof v === "boolean" ? (v ? 1 : 0) : v));
    try {
      return reply.code(200).send(scoreInstrument(request.params.name, responses));
    } catch {
      return reply.code(404).send({ error: "unknown_instrument" });
    }
  });

  /**
   * POST /intake — run eligibility gates, then compute the pre-test probability.
   * A failed gate returns a gate outcome and never scores (spec §3, §9).
   */
  app.post("/intake", async (request, reply) => {
    // Intake is a voluntary, authenticated EMPLOYEE action tied to their tenant.
    const principal = await verifyPrincipal(request);
    if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
      return reply
        .code(401)
        .send({ error: "unauthenticated", detail: "intake requires an authenticated employee principal" });
    }

    const parsed = intakeBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_intake", issues: parsed.error.issues });
    }

    const intake = toIntake(parsed.data);
    const target = parsed.data.target ?? DEFAULT_TARGET;
    const test = parsed.data.test ?? DEFAULT_TEST;

    const gate = checkEligibility(intake);
    if (gate.status !== "PASS") {
      return reply.code(200).send({
        outcome: "gate",
        status: gate.status,
        reason: gate.reason,
        message: gate.message,
        // Triage decision for the gate outcome (e.g. sudden onset -> divert_urgent).
        triage: decideTriage({ gate, lowConfidence: false, moodFlag: intake.moodScreenPositive }),
      });
    }

    const preTest = computePreTest(intake, { target });
    const record = await store.create({
      intake,
      target,
      test,
      pretestProb: preTest.preTestProb,
      lowConfidence: preTest.lowConfidence,
      moodFlag: preTest.moodFlag,
      informantPresent: intake.informant !== "inf_none",
      ageBand: (intake.ageBand ?? "below-55") as PersistedAgeBand,
      educationYears: intake.educationYears,
      configVersion: ACTIVE_VERSION,
      tenantId: principal.tenantId,
      authUserId: principal.authUserId,
    });
    await auditStore?.record({ actor: principal.authUserId, action: "phi_write", entity: "screening_results", entityId: record.id, detail: { via: "intake" } });

    return reply.code(201).send({
      outcome: "pre_test",
      sessionId: record.id,
      target,
      test,
      preTestProb: preTest.preTestProb,
      appliedMultiplier: preTest.appliedMultiplier,
      lowConfidence: preTest.lowConfidence,
      moodFlag: preTest.moodFlag,
    });
  });

  /**
   * POST /sessions/:id/result — apply the likelihood-ratio update once the
   * cognitive test outcome is in, then route to a tier + result copy (spec §9,
   * system-arch §4.1 steps 6-8).
   */
  /**
   * The two-stage engine, shared by /result (LLM/manual boolean) and /cognitive (deterministic
   * task scoring). `testPositive` is the stage-1 cognitive outcome; `confirmatoryPositive` (when
   * present) is the distinct stage-2 test — the ONLY route to a clinician (rule_in).
   */
  async function finalizeTestResult(
    record: ScreeningRecord,
    testPositive: boolean,
    confirmatoryPositive?: boolean,
  ) {
    // §2/§3 fusion: if a consented passive-speech signal exists, fuse it (down-weighted).
    const speech = speechStore ? (await speechStore.getLatestSpeechResult(record.participantId)) ?? undefined : undefined;
    const stage1 = computePostTest(record.intake, testPositive, {
      target: record.target,
      test: record.test,
      speech,
    });

    if (confirmatoryPositive !== undefined) {
      const conf = computeConfirmatory(stage1, confirmatoryPositive);
      const updated = await store.recordResult(record.id, {
        testPositive,
        posttestProb: conf.postTestProb,
        tier: conf.tier,
      });
      // Spread first, then override: `stage`/`outcome` here must win over scoredPayload's.
      return { ...scoredPayload(updated!), outcome: "result" as const, stage: "confirmed" as const, confirmed: conf.confirmed };
    }

    const outcome = stage1Outcome(stage1.postTestProb, getScoringConfig());
    if (outcome === "needs_confirmation") {
      return {
        outcome: "needs_confirmation" as const,
        sessionId: record.id,
        stage1PostTestProb: stage1.postTestProb,
        triage: decideTriage({ needsConfirmation: true, lowConfidence: stage1.lowConfidence, moodFlag: stage1.moodFlag }),
      };
    }

    const updated = await store.recordResult(record.id, {
      testPositive,
      posttestProb: stage1.postTestProb,
      tier: outcome === "rule_out" ? 0 : 1,
    });
    return { outcome: "result" as const, ...scoredPayload(updated!) };
  }

  /**
   * A screening session holds PHI (intake answers, scores, trace). Every /sessions/:id/* route
   * must confirm the caller is the authenticated employee who owns it — otherwise anyone who
   * learns a session id could read or overwrite another person's result (confidentiality-firewall
   * bypass). Ownership is enforced by RLS (the source of truth) when a real DB is present: we run
   * a SELECT as the principal's Postgres role and 404 if RLS hides the row. The in-memory store is
   * dev/test-only and explicitly not access-controlled (see store.ts), so it only requires auth.
   * Returns the principal on success, or null AFTER sending 401/404 — callers must return on null.
   */
  async function authSessionOwner(
    request: FastifyRequest,
    reply: FastifyReply,
    id: string,
  ): Promise<NonNullable<Awaited<ReturnType<typeof verifyPrincipal>>> | null> {
    const principal = await verifyPrincipal(request);
    if (!principal || principal.role !== "employee" || !principal.authUserId) {
      reply.code(401).send({ error: "unauthenticated" });
      return null;
    }
    // Non-UUID ids can't exist and would raise a Postgres cast error -> normalize to 404.
    if (db && !UUID_RE.test(id)) {
      reply.code(404).send({ error: "session_not_found" });
      return null;
    }
    if (db) {
      const owns = await withPrincipal(db, principal, (tx) =>
        tx.query(`select 1 from screening_results where id = $1`, [id]).then((r) => r.rows.length > 0),
      );
      if (!owns) {
        reply.code(404).send({ error: "session_not_found" });
        return null;
      }
    }
    return principal;
  }

  app.post<{ Params: { id: string } }>("/sessions/:id/result", async (request, reply) => {
    const principal = await authSessionOwner(request, reply, request.params.id);
    if (!principal) return reply;
    const parsed = testResultBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_result", issues: parsed.error.issues });
    }
    const record = await store.get(request.params.id);
    if (!record) {
      return reply.code(404).send({ error: "session_not_found" });
    }
    const out = await finalizeTestResult(record, parsed.data.testPositive, parsed.data.confirmatoryPositive);
    await auditStore?.record({ actor: principal.authUserId, action: "phi_write", entity: "screening_results", entityId: request.params.id, detail: { via: "result" } });
    return reply.code(200).send(out);
  });

  /**
   * GET /sessions/:id/trace — the signal trace for a session: the age-group baseline, each risk
   * factor's multiplier, the pre-test probability, each fused test signal's LR, and the final
   * probability + zone. The transparent "how your answers were tracked" view (not a diagnosis).
   */
  app.get<{ Params: { id: string } }>("/sessions/:id/trace", async (request, reply) => {
    const principal = await authSessionOwner(request, reply, request.params.id);
    if (!principal) return reply;
    const record = await store.get(request.params.id);
    if (!record) {
      return reply.code(404).send({ error: "session_not_found" });
    }
    await auditStore?.record({ actor: principal.authUserId, action: "phi_read", entity: "screening_results", entityId: request.params.id, detail: { via: "trace" } });
    return reply.code(200).send(
      explainScreening(record.intake, { testPositive: record.testPositive ?? undefined, target: record.target }),
    );
  });

  /**
   * POST /sessions/:id/cognitive — the CONTROLLED cognitive task result. The client submits the
   * person's raw answers; the ENGINE scores recall deterministically (constraint 4) and drives
   * the two-stage result. This removes the LLM from the cognitive determination — the v1-transcript
   * flaw where a 1-of-3 recall was glossed as fine and the result came back falsely reassuring.
   */
  app.post<{ Params: { id: string } }>("/sessions/:id/cognitive", async (request, reply) => {
    const principal = await authSessionOwner(request, reply, request.params.id);
    if (!principal) return reply;
    const parsed = cognitiveBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "invalid_cognitive", issues: parsed.error.issues });
    }
    const record = await store.get(request.params.id);
    if (!record) {
      return reply.code(404).send({ error: "session_not_found" });
    }

    const d = parsed.data;
    const serialScore = d.serial ? scoreSerialSevens(d.serial.responses) : null;

    // Score recall: associative (object-binding) if given, else the Mini-Cog 3-word recall.
    let recall: { correct: number; total: number };
    let testPositive: boolean;
    let miniCog: { recall: number; clockNormal: boolean; total: number; positive: boolean } | null = null;
    if (d.recalledAssociates) {
      recall = scoreAssociativeRecall(associativeForm(d.formIndex), d.recalledAssociates);
      testPositive = isAssociativePositive(recall.correct);
    } else {
      recall = scoreWordRecall(recallForm(d.formIndex), d.recalledWords ?? []);
      if (serialScore) {
        // Mini-Cog composite: recall (0-3) + clock; serial-7s substitutes for the clock component.
        miniCog = scoreMiniCog(recall.correct, serialClockNormal(serialScore.correct));
        testPositive = miniCog.positive;
      } else {
        testPositive = isRecallPositive(recall.correct);
      }
    }

    let confirmatoryPositive: boolean | undefined;
    const confForm = d.confirmatoryFormIndex ?? d.formIndex + 1;
    if (d.confirmatoryRecalledAssociates) {
      confirmatoryPositive = isAssociativePositive(
        scoreAssociativeRecall(associativeForm(confForm), d.confirmatoryRecalledAssociates).correct,
      );
    } else if (d.confirmatoryRecalledWords) {
      confirmatoryPositive = isRecallPositive(scoreWordRecall(recallForm(confForm), d.confirmatoryRecalledWords).correct);
    }

    const payload = await finalizeTestResult(record, testPositive, confirmatoryPositive);
    // Echo the objective scores + the signal trace (the "it tracks your data" view) on EVERY
    // outcome, incl. needs_confirmation where scoredPayload (and its trace) isn't produced.
    const trace = explainScreening(record.intake, { testPositive, confirmatoryPositive, target: record.target });
    await auditStore?.record({ actor: principal.authUserId, action: "phi_write", entity: "screening_results", entityId: request.params.id, detail: { via: "cognitive" } });
    return reply.code(200).send({ ...payload, recall, serialScore, miniCog, trace });
  });

  /** GET /sessions/:id — current state (pre-test, or the full scored result). */
  app.get<{ Params: { id: string } }>("/sessions/:id", async (request, reply) => {
    const principal = await authSessionOwner(request, reply, request.params.id);
    if (!principal) return reply;
    const record = await store.get(request.params.id);
    if (!record) {
      return reply.code(404).send({ error: "session_not_found" });
    }
    await auditStore?.record({ actor: principal.authUserId, action: "phi_read", entity: "screening_results", entityId: request.params.id, detail: { via: "session_get" } });

    if (record.status === "scored") {
      return reply.code(200).send({ outcome: "result", ...scoredPayload(record) });
    }

    return reply.code(200).send({
      outcome: "pre_test",
      sessionId: record.id,
      status: record.status,
      target: record.target,
      test: record.test,
      preTestProb: record.pretestProb,
      lowConfidence: record.lowConfidence,
      moodFlag: record.moodFlag,
    });
  });

  /**
   * POST /participants/:id/monitoring-sessions — ingest a monitoring session and
   * enqueue off-request-path decline detection (system-arch §4.2). Returns
   * immediately with 202; nothing here blocks on the analytics compute.
   */
  if (monitoringStore && queue) {
    app.post<{ Params: { id: string } }>(
      "/participants/:id/monitoring-sessions",
      async (request, reply) => {
        // A monitoring session is health data tied to a person. Only the authenticated employee
        // who owns the participant may add one — otherwise anyone could inject fabricated sessions
        // into someone's baseline and trigger worker jobs. Ownership is enforced by RLS (source of
        // truth) when a real DB is present; the in-memory path is dev/test only.
        const principal = await verifyPrincipal(request);
        if (!principal || principal.role !== "employee" || !principal.authUserId) {
          return reply.code(401).send({ error: "unauthenticated" });
        }
        const participantId = request.params.id;
        if (db && !UUID_RE.test(participantId)) {
          return reply.code(404).send({ error: "participant_not_found" });
        }
        if (db) {
          const owns = await withPrincipal(db, principal, (tx) =>
            tx.query(`select 1 from participants where id = $1`, [participantId]).then((r) => r.rows.length > 0),
          );
          if (!owns) return reply.code(404).send({ error: "participant_not_found" });
        }

        const parsed = monitoringSessionBodySchema.safeParse(request.body);
        if (!parsed.success) {
          return reply.code(400).send({ error: "invalid_session", issues: parsed.error.issues });
        }

        const { sessionId } = await monitoringStore.insertSession(participantId, parsed.data);
        await auditStore?.record({ actor: principal.authUserId, action: "phi_write", entity: "monitoring_sessions", entityId: participantId, detail: { sessionId, via: "monitoring" } });

        // Only valid sessions are worth (re-)evaluating; discarded ones never enter stats (§4).
        if (parsed.data.qualityStatus === "valid") {
          await queue.publish<EvaluateDeclineJob>(EVALUATE_DECLINE, { participantId });
        }

        return reply.code(202).send({ outcome: "accepted", sessionId, status: "processing" });
      },
    );
  }

  // Principal-scoped reads: these run AS the principal's Postgres role with RLS applied,
  // so the confidentiality firewall is enforced through the API too (defense in depth).
  if (db) {
    /**
     * POST /me/session — record a login / session-start in the audit trail. Any authenticated
     * principal; clients call it right after sign-in. Best-effort audit of "who signed in when"
     * (comprehensive login capture would ingest Supabase auth logs; this covers the product side).
     */
    app.post("/me/session", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal) return reply.code(401).send({ error: "unauthenticated" });
      await auditStore?.record({
        actor: principal.clinicianId || principal.authUserId || principal.orgId || "unknown",
        action: "login",
        entity: "session",
        detail: { role: principal.role },
      });
      return reply.code(200).send({ ok: true });
    });

    /** GET /me/results — an employee's own screening results (RLS scopes to their rows). */
    app.get("/me/results", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const rows = await withPrincipal(db, principal, (tx) =>
        tx
          .query(
            `select id, participant_id, target, test, pretest_prob, posttest_prob, routed_tier, status
               from screening_results order by created_at desc`,
          )
          .then((r) => r.rows),
      );
      await auditStore?.record({ actor: principal.authUserId, action: "phi_read", entity: "screening_results", detail: { via: "me_results", count: rows.length } });
      return reply.code(200).send({ results: rows });
    });

    /** GET /tenant/metrics — employer-admin: aggregate, de-identified, tenant-scoped ONLY. */
    app.get("/tenant/metrics", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employer_admin" || !principal.tenantId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const rows = await withPrincipal(db, principal, (tx) =>
        tx.query(`select tenant_id, suppressed, enrolled, active, total_sessions
                    from tenant_engagement_metrics`).then((r) => r.rows),
      );
      return reply.code(200).send({ metrics: rows[0] ?? null });
    });

    /**
     * GET /clinician/referrals — a clinician's consented referrals ONLY. The firewall's
     * RLS (app.clinician_has_consent / consent naming this clinician) scopes every row, so
     * this returns nothing for participants who have not explicitly shared with THIS
     * clinician. The clinician sees consented PHI by design (Brief v2: consented referrals).
     */
    app.get("/clinician/referrals", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const rows = await withPrincipal(db, principal, (tx) =>
        tx
          .query(
            `select
               p.id                as participant_id,
               p.age_band,
               p.monitoring_status,
               sr.target,
               sr.test,
               sr.routed_tier,
               sr.posttest_prob,
               sr.status,
               sr.created_at       as screened_at,
               de.open_declines,
               de.last_decline_at,
               ack.acknowledged_at,
               saf.safety_categories
             from participants p
             left join lateral (
               select target, test, routed_tier, posttest_prob, status, created_at
                 from screening_results s
                where s.participant_id = p.id
                order by created_at desc limit 1
             ) sr on true
             left join lateral (
               select count(*)::int as open_declines, max(detected_at) as last_decline_at
                 from decline_events d
                where d.participant_id = p.id and d.status <> 'acknowledged'
             ) de on true
             left join lateral (
               select acknowledged_at
                 from referral_acknowledgements ra
                where ra.participant_id = p.id and ra.clinician_id = app.jwt_clinician()
                order by acknowledged_at desc limit 1
             ) ack on true
             left join lateral (
               select array_agg(distinct category order by category) as safety_categories
                 from safety_flags sf where sf.participant_id = p.id
             ) saf on true
             order by ack.acknowledged_at asc nulls first,
                      sr.routed_tier desc nulls last, sr.created_at desc nulls last`,
          )
          .then((r) => r.rows),
      );
      await auditStore?.record({
        actor: principal.clinicianId,
        action: "phi_read",
        entity: "clinician_referrals",
        detail: { count: rows.length },
      });
      return reply.code(200).send({ referrals: rows });
    });

    /**
     * POST /clinician/referrals/:participantId/acknowledge — the clinician confirms they've
     * reviewed a consented referral. Closes the handoff loop: records the acknowledgement,
     * marks open decline events acknowledged, and writes a `clinician_delivery` audit event.
     * The clinician must be able to SEE the participant (RLS / consent) first — otherwise 404,
     * so this can't be used to probe for non-consented participants.
     */
    if (referralStore) {
      app.post("/clinician/referrals/:participantId/acknowledge", async (request, reply) => {
        const principal = await verifyPrincipal(request);
        if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
          return reply.code(401).send({ error: "unauthenticated" });
        }
        const participantId = (request.params as { participantId: string }).participantId;
        if (!UUID_RE.test(participantId)) {
          return reply.code(400).send({ error: "invalid_participant_id" });
        }
        const note = typeof (request.body as { note?: unknown } | null)?.note === "string"
          ? (request.body as { note: string }).note
          : undefined;

        // Visibility check UNDER the clinician's RLS — only consented participants are visible.
        const visible = await withPrincipal(db, principal, (tx) =>
          tx.query(`select id from participants where id = $1`, [participantId]).then((r) => r.rows.length > 0),
        );
        if (!visible) {
          return reply.code(404).send({ error: "not_found_or_not_consented" });
        }

        const { acknowledgedDeclines } = await referralStore.acknowledge(
          participantId,
          principal.clinicianId,
          note,
        );
        await auditStore?.record({
          actor: principal.clinicianId,
          action: "clinician_delivery",
          entity: "participants",
          entityId: participantId,
          detail: { acknowledgedDeclines },
        });
        return reply.code(201).send({ ok: true, acknowledgedDeclines });
      });
    }
  }

  /**
   * POST /chat — the conversational triage front door (Brief v2). The LLM elicits intake
   * and phrases results; the deterministic engine owns the decision. Requires an
   * authenticated employee (chat transcripts are health data). Stateless: the client
   * passes back the returned `history`. The human-visible turns + any fired safety flags are persisted
   * to chat_transcripts (health data, firewalled) under the resolved participant, and audited (L1/L22).
   */
  if (llm) {
    // The LLM contextual safety arm (high recall) backstops the deterministic net (server.ts
    // injects the real one; tests default to no-op so the scripted intake queue is exact).
    const orchestrator = new ConversationOrchestrator(llm, options.safetyClassifier ?? NoopSafetyClassifier);
    app.post("/chat", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee") {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const parsed = chatBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_chat", issues: parsed.error.issues });
      }

      const conversationId = parsed.data.conversationId ?? randomUUID();

      // Resolve the participant first (when persistence is available) so we can load any safety
      // flags fired earlier (incl. LLM-detected / cross-session) and feed them in as priorFlags
      // — that's what guarantees a fired flag reaches the disclosure (Safety-Interrupt §5).
      let participantId: string | undefined;
      let priorFlags: Awaited<ReturnType<NonNullable<typeof safetyStore>["listForParticipant"]>> = [];
      if (chatStore && principal.tenantId && principal.authUserId) {
        ({ participantId } = await chatStore.ensureParticipant({
          tenantId: principal.tenantId,
          authUserId: principal.authUserId,
        }));
        if (safetyStore) priorFlags = await safetyStore.listForParticipant(participantId);
      }

      // Known demographics from the profile (DOB -> age band): passed so the chat doesn't re-ask
      // them and the engine uses them. Only when the profile is complete.
      let profile: { ageBand: string; sex?: string | null; educationYears?: number | null } | undefined;
      if (profileStore && participantId) {
        const p = await profileStore.getProfile(participantId);
        if (p.dateOfBirth && p.sex && p.educationYears != null) {
          profile = { ageBand: ageBandFromDob(p.dateOfBirth), sex: p.sex, educationYears: p.educationYears };
        }
      }

      const turn = await orchestrator.runTurn(parsed.data.history as LlmMessage[], parsed.data.message, {
        priorFlags,
        ...(profile ? { profile } : {}),
      });

      // Persist the human-visible turns + any fired safety flags as health data (firewalled).
      if (chatStore && participantId) {
        await chatStore.appendMessages(participantId, conversationId, [
          { role: "user", content: parsed.data.message },
          { role: "assistant", content: turn.reply },
        ]);
        if (safetyStore && turn.safety.flags.length > 0) {
          await safetyStore.record(participantId, turn.safety.flags, conversationId);
          // H2: a fired safety flag must reach a HUMAN regardless of the dementia tier. Previously the
          // flag was clinician-visible only via a patient-clicked clinician-share, which the UI offered
          // ONLY when routeToClinician was true (false for Tier 0/1) — so a reassured user's driving/mood
          // disclosure silently stalled. Record a SERVER-side handoff (clinician_share) to the single
          // configured fast-track clinician so the flag is visible to them via RLS. Firewall-safe (same
          // consent+RLS mechanism; the server owns the clinician id). Guarded against duplicating an active
          // grant; audited as a safety handoff (distinct from a patient-initiated consent_grant).
          if (consentStore && fastTrackClinicianId && !(await consentStore.hasConsent(participantId, "clinician_share"))) {
            await consentStore.recordConsent(participantId, "clinician_share", CONSENT_COPY.texts.clinician_share, fastTrackClinicianId, CONSENT_COPY.version);
            await auditStore?.record({ actor: "system", action: "safety_handoff", entity: "consent_records", entityId: participantId, detail: { scope: "clinician_share", recipient: fastTrackClinicianId, reason: "safety_flag", consentVersion: CONSENT_COPY.version } });
          }
        }
        // Audit the PHI write (chat_transcripts) — id/scope only, no transcript content (L1).
        await auditStore?.record({ actor: principal.authUserId ?? "employee", action: "phi_write", entity: "chat_transcripts", entityId: participantId, detail: { via: "chat" } });
      }

      // Intake complete -> hand off to the CONTROLLED cognitive task (not LLM-improvised). Persist
      // a screening session and return the task spec; the client administers it (transient words,
      // timed serial) and posts raw answers to /sessions/:id/cognitive, where the ENGINE scores it.
      let cognitiveTask: unknown = null;
      if (turn.stage === "pre_test" && turn.intake && principal.tenantId && principal.authUserId) {
        const pre = computePreTest(turn.intake);
        const rec = await store.create({
          intake: turn.intake,
          target: DEFAULT_TARGET,
          test: DEFAULT_TEST,
          pretestProb: pre.preTestProb,
          lowConfidence: pre.lowConfidence,
          moodFlag: pre.moodFlag,
          informantPresent: turn.intake.informant !== "inf_none",
          ageBand: (turn.intake.ageBand ?? "below-55") as PersistedAgeBand,
          educationYears: turn.intake.educationYears,
          configVersion: ACTIVE_VERSION,
          tenantId: principal.tenantId,
          authUserId: principal.authUserId,
        });
        const serial = getCognitiveTasksConfig().serial;
        cognitiveTask = {
          sessionId: rec.id,
          formIndex: 0,
          // Mini-Cog 3-word recall (canonical word lists). Scored as a Mini-Cog composite with the
          // timed serial-7s standing in for the clock component. (associativeForm remains available.)
          words: recallForm(0),
          confirmatoryFormIndex: 1,
          confirmatoryWords: recallForm(1),
          serial: { start: serial.start, step: serial.step, nSteps: serial.n_steps, timeLimitSeconds: serial.time_limit_seconds },
        };
      }

      return reply.code(200).send({
        reply: turn.reply,
        stage: turn.stage,
        // The engine's decision rides along authoritatively (the LLM only phrased `reply`).
        decision: turn.decision,
        preTestProb: turn.preTestProb ?? null,
        // Structured input control for a constrained question (dropdown / date / number), if any.
        inputSpec: turn.inputSpec ?? null,
        // When intake is complete, the controlled cognitive task to administer (transient words + serial).
        cognitiveTask,
        // Safety-Interrupt assessment, recomputed each turn from the transcript so fired flags
        // persist into the disclosure (the v1 fix). Health data behind the firewall.
        safety: turn.safety,
        conversationId,
        history: turn.history,
      });
    });
  }

  /**
   * §3 passive-speech capture (consent-gated). POST /me/consent records the explicit
   * opt-in; POST /me/speech-analysis runs the conversation transcript through the
   * analytics speech pipeline and persists a speech_sample. The resulting signal feeds
   * the §2 fusion on the next /result. Employer can never see any of this (firewall).
   */
  if (chatStore && consentStore && speechStore && speechAnalytics) {
    app.post("/me/consent", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      await consentStore.recordConsent(
        participantId,
        "passive_speech",
        CONSENT_COPY.texts.passive_speech,
        undefined,
        CONSENT_COPY.version,
      );
      await auditStore?.record({
        actor: principal.authUserId,
        action: "consent_grant",
        entity: "consent_records",
        entityId: participantId,
        detail: { scope: "passive_speech", consentVersion: CONSENT_COPY.version },
      });
      return reply.code(201).send({ ok: true, scope: "passive_speech", consentVersion: CONSENT_COPY.version });
    });

    app.post("/me/speech-analysis", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      // Explicit, unrevoked opt-in required — no passive analysis without consent (§3).
      if (!(await consentStore.hasConsent(participantId, "passive_speech"))) {
        return reply.code(403).send({ error: "consent_required", scope: "passive_speech" });
      }

      const transcript = await chatStore.getTranscriptText(participantId);
      const result = await speechAnalytics.analyze(transcript);
      await speechStore.insertSample({
        participantId,
        consented: true,
        qualityStatus: result.qualityStatus,
        features: { speech_positive: result.speechPositive ?? null, lr_speech: result.lrSpeech ?? null },
      });
      return reply.code(200).send({
        qualityStatus: result.qualityStatus,
        speechPositive: result.speechPositive ?? null,
        // Down-weighted, unvalidated signal — surfaced for transparency, not a verdict.
        note: "Passive-speech signal is experimental and down-weighted; it informs, it does not decide.",
      });
    });
  }

  /**
   * Clinician-share consent (the per-event handoff the scored result only OFFERS). The
   * employee EXPLICITLY chooses to share with the platform's single fast-track clinician
   * (the brief's "Delonia" model); the SERVER owns that id (`fastTrackClinicianId`) so an
   * employee can't target an arbitrary clinician. This creates the `clinician_share` consent
   * the firewall's RLS keys clinician access off. Granting/revoking are audited (constraint
   * 10). The employer can never see any of this.
   */
  if (chatStore && consentStore) {
    app.post("/me/consent/clinician-share", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!fastTrackClinicianId) {
        return reply.code(503).send({ error: "no_clinician_configured" });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      await consentStore.recordConsent(
        participantId,
        "clinician_share",
        CONSENT_COPY.texts.clinician_share,
        fastTrackClinicianId,
        CONSENT_COPY.version,
      );
      await auditStore?.record({
        actor: principal.authUserId,
        action: "consent_grant",
        entity: "consent_records",
        entityId: participantId,
        detail: { scope: "clinician_share", recipient: fastTrackClinicianId, consentVersion: CONSENT_COPY.version },
      });
      return reply.code(201).send({
        ok: true,
        scope: "clinician_share",
        recipient: fastTrackClinicianId,
        consentText: CONSENT_COPY.texts.clinician_share,
        consentVersion: CONSENT_COPY.version,
      });
    });

    app.post("/me/consent/clinician-share/revoke", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      // Revoke the employee's clinician_share consent(s) regardless of which id was configured.
      const revoked = await consentStore.revokeConsent(participantId, "clinician_share");
      if (revoked > 0) {
        await auditStore?.record({
          actor: principal.authUserId,
          action: "consent_revoke",
          entity: "consent_records",
          entityId: participantId,
          detail: { scope: "clinician_share", revoked },
        });
      }
      return reply.code(200).send({ ok: true, scope: "clinician_share", revoked });
    });

    /** GET /me/consents — the employee's own consent records (what they've shared, and with whom). */
    app.get("/me/consents", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      const consents = await consentStore.listConsents(participantId);
      await auditStore?.record({ actor: principal.authUserId, action: "phi_read", entity: "consent_records", entityId: participantId, detail: { via: "me_consents" } });
      return reply.code(200).send({ consents });
    });
  }

  // DEV-ONLY: populate demo data so the portals show content. Registered ONLY against an ephemeral dev
  // DB (no DATABASE_URL) AND when not production — so a misconfigured/absent NODE_ENV on a real hosted
  // DB can never expose this unauthenticated, RLS-bypassing write (audit M3, mirrors auth.ts fail-closed).
  if (db && !process.env.DATABASE_URL && process.env.NODE_ENV !== "production") {
    app.post("/dev/seed", async () => {
      const portals = await seedDev(db);
      // Also seed the clinic dashboard rosters (separate store) so the branded /brands/clinic skins and
      // the Reports page have content — one INDEPENDENT roster per brand + the unbranded app. Spread the
      // portals result at the top level (back-compat) and add the clinic seed summary under `clinic`.
      const clinic = clinicStore ? await seedAllClinics(clinicStore, db) : { skipped: "no clinicStore" };
      return { ...portals, clinic };
    });
  }

  /**
   * One-time demographic profile (DOB/sex/education). Captured once and reused so the chat skips
   * re-asking these stable facts. Employee-owned health data (firewalled). The DOB stays the
   * source of truth; the age band is derived deterministically by the engine, never stored as truth.
   */
  if (chatStore && profileStore) {
    app.get("/me/profile", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      const p = await profileStore.getProfile(participantId);
      const complete = !!(p.dateOfBirth && p.sex && p.educationYears != null);
      await auditStore?.record({ actor: principal.authUserId, action: "phi_read", entity: "participant_profiles", entityId: participantId, detail: { via: "me_profile" } });
      return reply.code(200).send({ ...p, complete });
    });

    app.post("/me/profile", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const parsed = profileBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "invalid_profile", issues: parsed.error.issues });
      }
      const { participantId } = await chatStore.ensureParticipant({
        tenantId: principal.tenantId,
        authUserId: principal.authUserId,
      });
      await profileStore.setProfile(participantId, {
        dateOfBirth: parsed.data.dateOfBirth,
        sex: parsed.data.sex,
        educationYears: parsed.data.educationYears,
      });
      await auditStore?.record({ actor: principal.authUserId, action: "phi_write", entity: "participant_profiles", entityId: participantId, detail: { via: "me_profile" } });
      return reply.code(200).send({ ok: true });
    });
  }

  // --- Employee GDPR data-subject rights (audit H8): access/portability + erasure over ALL participant
  // PHI (screenings, sessions, baselines, decline events, consents, chat transcripts, speech samples,
  // safety flags, acknowledgements). Scoped to the caller's own participant, resolved from the verified
  // principal — never a client-supplied id. Erasure cascades from the participants row. ---
  if (dataSubjectStore) {
    app.get("/me/export", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const participantId = await dataSubjectStore.resolveParticipant(principal.tenantId, principal.authUserId);
      if (!participantId) return reply.code(200).send({ participantId: null, data: {} });
      const data = await dataSubjectStore.exportForParticipant(participantId);
      await auditStore?.record({ actor: principal.authUserId, action: "data_export", entity: "participants", entityId: participantId, detail: { via: "dsar_self_export" } });
      return reply.code(200).send({ participantId, data });
    });

    app.post("/me/erase", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "employee" || !principal.tenantId || !principal.authUserId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const participantId = await dataSubjectStore.resolveParticipant(principal.tenantId, principal.authUserId);
      if (!participantId) return reply.code(200).send({ erased: false });
      const erased = await dataSubjectStore.eraseParticipant(participantId);
      // Audit receipt (append-only, NOT erased) — records THAT an erasure happened, no PHI content.
      await auditStore?.record({ actor: principal.authUserId, action: "data_erasure", entity: "participants", entityId: participantId, detail: { via: "dsar_self_erase" } });
      return reply.code(200).send({ erased });
    });
  }

  // --- Clinical product: doctor registers a patient -> secure link -> patient screens before the visit ---
  if (clinicStore) {
    // Clinic READS run AS the clinician so RLS (migration 0015) enforces org scoping at the DATA
    // layer (a clinician sees rows they created OR rows in an org they belong to). When no db is
    // wired (dev/in-memory), the repo falls back to its own connection. Writes stay on the trusted
    // service connection and scope explicitly by the caller's organization.
    const readAsClinician = <T,>(
      principal: NonNullable<Awaited<ReturnType<typeof verifyPrincipal>>>,
      run: (exec: TxClient) => Promise<T>,
    ): Promise<T> =>
      // Production: run AS the clinician so RLS scopes the read. Dev/in-memory (no db): pass the repo's
      // own connection explicitly — the read methods no longer default to it (audit: no silent bypass).
      db ? withPrincipal(db, principal, (tx) => run(tx)) : run(clinicStore.devExec);

    // Optionally deliver a screening link to a patient contact via the configured notifier (email/SMS
    // gateway behind a webhook). The contact is transient — passed for delivery, never stored by us.
    const maybeDeliverInvite = (deliverTo: unknown, path: string, row: { id: string; patientId: string }) => {
      const to = typeof deliverTo === "string" && deliverTo.trim() ? deliverTo.trim() : null;
      if (!notifier || !to) return;
      notifier.notify({
        kind: "invite", to, subject: "Your screening link",
        body: "Your clinic has invited you to complete a short screening. Open your secure link to begin.",
        meta: { path, token: path.split("token=")[1], screeningId: row.id, patientId: row.patientId },
      }).catch(() => {});
    };

    // Clinician creates a screening invite, gets a one-time patient link.
    app.post("/clinic/screenings", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const body = (request.body ?? {}) as { patientLabel?: unknown; patientDob?: unknown; mrn?: unknown; deliverTo?: unknown };
      const patientLabel = typeof body.patientLabel === "string" ? body.patientLabel.trim() : "";
      if (!patientLabel) return reply.code(400).send({ error: "patient_label_required" });
      const patientDob = typeof body.patientDob === "string" && body.patientDob ? body.patientDob : null;
      const mrn = typeof body.mrn === "string" && body.mrn.trim() ? body.mrn.trim() : null;
      // Resolve the clinician's organization (lazily provisioning a personal one on first use), so
      // the patient is registered under an org and MRN uniqueness / patient-matching apply.
      const orgId = await clinicStore.ensureClinicianOrgId(principal.clinicianId);
      const token = randomUUID().replace(/-/g, "");
      const row = await clinicStore.create({ clinicianId: principal.clinicianId, orgId, patientLabel, patientDob, mrn, token });
      await auditStore?.record({ actor: principal.clinicianId, action: "screening_create", entity: "clinic_screenings", entityId: row.id });
      const path = `/screen?token=${row.token}`;
      maybeDeliverInvite(body.deliverTo, path, row);
      return reply.code(201).send({ id: row.id, patientId: row.patientId, token: row.token, path });
    });

    // Patients (own only), each with their latest screening + counts — the dashboard list.
    app.get("/clinic/patients", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const patients = await readAsClinician(principal, (exec) => clinicStore.listPatients(exec));
      const exporting = (request.query as { export?: string } | undefined)?.export === "1";
      await auditStore?.record({
        actor: principal.clinicianId,
        action: exporting ? "phi_export" : "phi_read",
        entity: "patients",
        detail: { count: patients.length },
      });
      return reply.code(200).send({ patients: patients.map(patientSummary) });
    });

    // One patient's timeline + trend metrics + confirmed-decline flag (the patient detail page).
    app.get<{ Params: { id: string } }>("/clinic/patients/:id", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const detail = await readAsClinician(principal, (exec) => clinicStore.getPatientDetail(request.params.id, exec));
      if (!detail) return reply.code(404).send({ error: "not_found" });
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_read", entity: "patients", entityId: request.params.id });
      return reply.code(200).send(patientDetailPayload(detail.patient, detail.screenings));
    });

    // GDPR right to withdraw consent (Art. 7(3)) — the clinician records the patient's withdrawal.
    app.post<{ Params: { id: string } }>("/clinic/patients/:id/consent/withdraw", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const ok = await clinicStore.withdrawConsent(request.params.id, orgId);
      if (!ok) return reply.code(404).send({ error: "not_found" }); // not in org, or already withdrawn
      await auditStore?.record({ actor: principal.clinicianId, action: "consent_withdraw", entity: "patients", entityId: request.params.id });
      return reply.code(200).send({ ok: true });
    });

    // Backfill the clinician-only COGNITIVE PROFILE onto existing completed screenings (org-scoped). New
    // engine outputs (like the profile) are computed at scoring time and stored in result, so screenings
    // taken BEFORE the feature shipped don't have it. This recomputes the profile from the stored answers
    // and patches ONLY result.cognitiveProfile (jsonb_set) — ADDITIVE: tier/zone and any clinician-entered
    // informant/workup are left untouched. Idempotent; safe to re-run. Writes go on the trusted service
    // connection (as all clinic writes do), scoped to the caller's org in SQL.
    app.post("/clinic/screenings/rescore", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(200).send({ rescored: 0, withProfile: 0 });
      const rows = await clinicStore.listCompletedForRescore(orgId);
      let rescored = 0;
      let withProfile = 0;
      for (const row of rows) {
        if (!row.answers) continue;
        const band = row.patientDob ? ageBandFromDob(row.patientDob) : "below-55";
        const ageBand = band === "below-55" ? null : (band as AgeBand);
        let profile: unknown = null;
        try {
          profile = scoreQuestionnaire(row.answers as QuestionnaireAnswers, ageBand, row.token).cognitiveProfile ?? null;
        } catch {
          continue; // a single malformed stored answer set must not abort the whole batch
        }
        const ok = await clinicStore.backfillCognitiveProfile(row.id, orgId, profile);
        if (ok) {
          rescored++;
          if (profile) withProfile++;
        }
      }
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_write", entity: "clinic_screenings", detail: { via: "profile_backfill", rescored, withProfile } });
      return reply.code(200).send({ rescored, withProfile });
    });

    // Record the clinician's disposition (the labeled outcome: reassured/kept out vs invited in).
    // Feeds the visit-reduction metric + the calibration loop.
    app.post<{ Params: { id: string }; Body: { disposition?: unknown; note?: unknown } }>("/clinic/patients/:id/disposition", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const b = request.body ?? {};
      const disposition = b.disposition === "reassured" || b.disposition === "invited" ? b.disposition : null;
      if (!disposition) return reply.code(400).send({ error: "invalid_disposition" });
      const note = typeof b.note === "string" && b.note.trim() ? b.note.trim() : null;
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const ok = await clinicStore.setDisposition(request.params.id, orgId, principal.clinicianId, disposition, note);
      if (!ok) return reply.code(404).send({ error: "not_found" });
      await auditStore?.record({ actor: principal.clinicianId, action: "disposition", entity: "patients", entityId: request.params.id, detail: { disposition } });
      return reply.code(200).send({ ok: true });
    });

    // Clinician records the INFORMANT AD8 (an informant-interview instrument, not a patient self-item).
    // The ENGINE scores it (constraint 4); it persists on the latest screening as SUPPLEMENTARY informant
    // data and is NOT fused into the tier (informant concern already sits in the pre-test prior).
    app.post<{ Params: { id: string }; Body: { responses?: unknown } }>("/clinic/patients/:id/ad8", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const raw = (request.body ?? {}).responses;
      const itemCount = getInstrumentsConfig().instruments.ad8?.items?.length ?? 8;
      if (!Array.isArray(raw) || raw.length !== itemCount || !raw.every((v) => typeof v === "boolean")) {
        return reply.code(400).send({ error: "invalid_ad8_responses" });
      }
      const ad8 = scoreInstrument("ad8", (raw as boolean[]).map((b) => (b ? 1 : 0)));
      // Persist the raw ticked responses too, so re-opening the form restores the selections (the score
      // alone can't reconstruct which items were checked).
      const record = { ...ad8, responses: raw as boolean[], recordedAt: new Date().toISOString(), by: principal.clinicianId };
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });

      // Self-vs-informant awareness discrepancy (brief v3): now that an informant signal exists, contrast
      // it with the patient's own concern. The ENGINE computes it (constraint 4); it is SURFACED to the
      // clinician and flips the worried-well informant flag, but is NOT fused into the tier (informant
      // concern already sits in the prior; the discrepancy LR is a placeholder pending sign-off). The AD8
      // maps to the 3-level informant code by its cutoff (>=2 positive = clear concern). Best-effort: if
      // the prior screening can't be read, still persist the AD8.
      let extra: Record<string, unknown> | undefined;
      const prior = await clinicStore.getLatestCompletedScreeningPayload(request.params.id, orgId);
      const priorResult = (prior?.result ?? null) as QuestionnaireResult | null;
      if (priorResult) {
        const selfScd = priorResult.insightDiscrepancy?.self ?? buildIntake((prior?.answers ?? {}) as QuestionnaireAnswers, null).scd;
        const informant = ad8.score >= 2 ? "inf_concern" : ad8.score >= 1 ? "inf_low" : "inf_none";
        const discrepancy = insightDiscrepancy(selfScd, informant);
        const ww = priorResult.worriedWell;
        const informantConcern = informant === "inf_concern";
        const worriedWell = {
          concernHigh: !!ww?.concernHigh,
          objectiveNormal: !!ww?.objectiveNormal,
          informantConcern,
          isPattern: !!ww?.concernHigh && !!ww?.objectiveNormal && !informantConcern,
        };
        extra = { insightDiscrepancy: discrepancy, worriedWell };
      }
      const ok = await clinicStore.recordInformantAd8(request.params.id, orgId, record, extra);
      if (!ok) return reply.code(409).send({ error: "no_completed_screening" });
      // Audit detail must never carry health data (audit.ts contract) — the AD8 score/positivity live on
      // the (erasable) screening result; the immutable audit only records THAT an AD8 was recorded (M7).
      await auditStore?.record({ actor: principal.clinicianId, action: "informant_ad8", entity: "clinic_screenings", entityId: request.params.id, detail: { instrument: "ad8" } });
      return reply.code(200).send({ ok: true, ad8: record });
    });

    // Clinician records the CLINICAL WORKUP: reversible-cause bloods (3-state), an imaging REPORT reference
    // (never ingested/analyzed — the brief's hard line), and a coarse outcome. Persisted on the latest
    // screening as supplementary context, NOT used by the engine. The outcome is the clinician's own
    // determination (not a tool verdict) and is the labeled OUTCOME the calibration loop can consume.
    app.post<{ Params: { id: string }; Body: Record<string, unknown> }>("/clinic/patients/:id/workup", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) return reply.code(401).send({ error: "unauthenticated" });
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const b = (request.body && typeof request.body === "object" ? request.body : {}) as Record<string, unknown>;
      const bIn = (b.bloods && typeof b.bloods === "object" ? b.bloods : {}) as Record<string, unknown>;
      const bloods: Record<string, string> = {};
      for (const k of ["b12", "folate", "tsh", "glucose", "sodium", "calcium"]) {
        bloods[k] = bIn[k] === "normal" || bIn[k] === "abnormal" ? (bIn[k] as string) : "";
      }
      const iIn = (b.imaging && typeof b.imaging === "object" ? b.imaging : {}) as Record<string, unknown>;
      const imaging = {
        type: iIn.type === "MRI" || iIn.type === "CT" || iIn.type === "PET" ? (iIn.type as string) : "",
        date: typeof iIn.date === "string" ? iIn.date.slice(0, 20) : "",
        note: typeof iIn.note === "string" ? iIn.note.slice(0, 500) : "",
      };
      const outcome = ["no_impairment", "mci", "dementia", "reversible", "pending"].includes(b.outcome as string) ? (b.outcome as string) : "";
      const workup = { bloods, imaging, outcome, recordedAt: new Date().toISOString(), by: principal.clinicianId };
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const ok = await clinicStore.recordWorkup(request.params.id, orgId, workup);
      if (!ok) return reply.code(409).send({ error: "no_completed_screening" });
      // The diagnosis-like outcome is health data — it lives on the (erasable) screening result, NOT in
      // the immutable/un-erasable audit log (audit.ts contract; GDPR Art. 17). Record only the action (M7).
      await auditStore?.record({ actor: principal.clinicianId, action: "clinical_workup", entity: "clinic_screenings", entityId: request.params.id });
      return reply.code(200).send({ ok: true, workup });
    });

    // Read-only CALIBRATION STATUS (the in-app "watch it firm up" view). DERIVE-ON-READ from the current
    // workup outcomes — automatically up to date after every save, no CLI. Returns aggregate,
    // de-identified stats ONLY (counts + fitted LRs + warnings), so it's safe for any authenticated
    // clinician even though the pool is platform-wide; below the display floor only the running count
    // shows. This NEVER applies anything to the live engine — it's a candidate for review (constraint 9).
    app.get("/clinic/calibration", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) return reply.code(401).send({ error: "unauthenticated" });
      return reply.code(200).send(await computeCalibrationStatus(clinicStore));
    });

    // Org self-management (firewall-safe: name + membership + AGGREGATE counts — no PHI). Scoped to the
    // caller's own org, resolved from their clinician_id. NOTE: adding/removing MEMBERS grants/revokes
    // access to all org patients (PHI), so it needs an org-admin role model + migration — deliberately
    // NOT exposed here; this surface is read-overview + rename only.
    app.get("/clinic/org", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const org = await clinicStore.getOrgOverview(orgId);
      if (!org) return reply.code(404).send({ error: "not_found" });
      return reply.code(200).send(org);
    });

    app.put<{ Body: { name?: unknown } }>("/clinic/org", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const name = typeof (request.body ?? {}).name === "string" ? (request.body as { name: string }).name.trim() : "";
      if (!name || name.length > 120) return reply.code(400).send({ error: "invalid_name" });
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const ok = await clinicStore.renameOrg(orgId, name);
      if (!ok) return reply.code(404).send({ error: "not_found" });
      await auditStore?.record({ actor: principal.clinicianId, action: "org_rename", entity: "organizations", entityId: orgId, detail: { name } });
      return reply.code(200).send({ ok: true, name });
    });

    // GDPR subject-access / portability (Art. 15/20): everything held about one patient, as JSON.
    app.get<{ Params: { id: string } }>("/clinic/patients/:id/export", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const detail = await readAsClinician(principal, (exec) => clinicStore.getPatientDetail(request.params.id, exec));
      if (!detail) return reply.code(404).send({ error: "not_found" });
      // Processing records (audit) for this patient + their screenings — disclosable under Art. 15.
      const entityIds = [detail.patient.id, ...detail.screenings.map((s) => s.id)];
      const processing = auditStore ? await auditStore.list({ entityIds, limit: 1000 }) : [];
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_export", entity: "patients", entityId: request.params.id, detail: { format: "dsar" } });
      return reply.code(200).send({
        exportedAt: new Date().toISOString(),
        patient: detail.patient,
        screenings: detail.screenings,
        processingRecords: processing,
      });
    });

    // FHIR export: the patient + their completed screenings as a FHIR R4 Bundle (Patient +
    // DiagnosticReport + Observations). Lets a hospital ingest the screening summary into the EHR.
    app.get<{ Params: { id: string } }>("/clinic/patients/:id/fhir", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const detail = await readAsClinician(principal, (exec) => clinicStore.getPatientDetail(request.params.id, exec));
      if (!detail) return reply.code(404).send({ error: "not_found" });
      const bundle = toFhirBundle(detail.patient, detail.screenings);
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_export", entity: "patients", entityId: request.params.id, detail: { format: "fhir" } });
      return reply.code(200).header("content-type", "application/fhir+json").send(bundle);
    });

    // FHIR push: send the same bundle to the configured hospital FHIR server. Returns 503 when no
    // FHIR endpoint is wired (the live SMART-on-FHIR launch is deferred; export above still works).
    app.post<{ Params: { id: string } }>("/clinic/patients/:id/fhir/push", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      if (!fhirClient) {
        return reply.code(503).send({ error: "fhir_not_configured", detail: "No EHR/FHIR endpoint is configured. Set FHIR_BASE_URL to enable push." });
      }
      const detail = await readAsClinician(principal, (exec) => clinicStore.getPatientDetail(request.params.id, exec));
      if (!detail) return reply.code(404).send({ error: "not_found" });
      const bundle = toFhirBundle(detail.patient, detail.screenings);
      const result = await fhirClient.pushBundle(bundle);
      await auditStore?.record({
        actor: principal.clinicianId, action: "phi_export", entity: "patients", entityId: request.params.id,
        detail: { format: "fhir", pushed: result.ok, status: result.status },
      });
      return reply.code(result.ok ? 200 : 502).send({ ok: result.ok, status: result.status, detail: result.detail });
    });

    // Re-invite: mint a new screening link for an existing patient (joins their timeline).
    app.post<{ Params: { id: string } }>("/clinic/patients/:id/screen", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const token = randomUUID().replace(/-/g, "");
      const row = await clinicStore.createScreeningForPatient(request.params.id, orgId, principal.clinicianId, token);
      if (!row) return reply.code(404).send({ error: "not_found" });
      await auditStore?.record({ actor: principal.clinicianId, action: "screening_create", entity: "clinic_screenings", entityId: row.id, detail: { reinvite: true } });
      const path = `/screen?token=${row.token}`;
      maybeDeliverInvite((request.body as { deliverTo?: unknown } | undefined)?.deliverTo, path, row);
      return reply.code(201).send({ id: row.id, patientId: row.patientId, token: row.token, path });
    });

    // Set/clear a patient's retest-cadence override (interval in days, or null for the band default).
    app.post<{ Params: { id: string }; Body: { intervalDays?: unknown } }>("/clinic/patients/:id/interval", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const raw = (request.body ?? {}).intervalDays;
      const intervalDays = raw === null ? null : typeof raw === "number" && raw > 0 ? Math.round(raw) : undefined;
      if (intervalDays === undefined) return reply.code(400).send({ error: "invalid_interval" });
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      if (!orgId) return reply.code(404).send({ error: "not_found" });
      const ok = await clinicStore.setPatientInterval(request.params.id, orgId, intervalDays);
      if (!ok) return reply.code(404).send({ error: "not_found" });
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_write", entity: "patients", entityId: request.params.id, detail: { intervalDays } });
      return reply.code(200).send({ ok: true });
    });

    // Delete patients (cascades their screenings), scoped to the clinician.
    app.post<{ Body: { ids?: unknown } }>("/clinic/patients/delete", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const raw = (request.body ?? {}).ids;
      const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && UUID_RE.test(x)) : [];
      if (!ids.length) return reply.code(400).send({ error: "no_ids" });
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      const deleted = orgId ? await clinicStore.deletePatientsByIdsForOrg(ids, orgId) : 0;
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_delete", entity: "patients", detail: { requested: ids.length, deleted } });
      // GDPR erasure receipt: an explicit, auditable record of the deletion (who/what/how many).
      if (deleted > 0) {
        await auditStore?.record({ actor: principal.clinicianId, action: "data_erasure", entity: "patients", detail: { patientIds: ids, deleted, orgId } });
      }
      return reply.code(200).send({ deleted });
    });

    // Clinician's screenings (own only).
    // Comprehensive data export: one row per screening, all test data + dynamically-flattened answers
    // (stays in sync as the questionnaire changes). Clinician/RLS-scoped; audited as a PHI export.
    app.get("/clinic/export.csv", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const rows = await readAsClinician(principal, (exec) => clinicStore.listExportRows(exec));
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_export", entity: "clinic_screenings", detail: { format: "csv", rows: rows.length } });
      return reply
        .code(200)
        .header("content-type", "text/csv; charset=utf-8")
        .header("content-disposition", 'attachment; filename="dementia-screenings.csv"')
        .send(buildScreeningsCsv(rows));
    });

    // Same org-scoped export as the CSV, but a pre-organized .xlsx workbook (Summary KPIs + breakdown
    // tables + full Data sheet). Built in-process (no dependency, no analytics round-trip) so the download
    // never depends on another service. PHI — audited + org-scoped exactly like the CSV.
    app.get("/clinic/export.xlsx", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const rows = await readAsClinician(principal, (exec) => clinicStore.listExportRows(exec));
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_export", entity: "clinic_screenings", detail: { format: "xlsx", rows: rows.length } });
      return reply
        .code(200)
        .header("content-type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        .header("content-disposition", 'attachment; filename="dementia-screenings.xlsx"')
        .send(buildScreeningsXlsx(rows, new Date().toISOString().slice(0, 16).replace("T", " ")));
    });

    app.get("/clinic/screenings", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const rows = await readAsClinician(principal, (exec) => clinicStore.listScreenings(exec));
      const exporting = (request.query as { export?: string } | undefined)?.export === "1";
      await auditStore?.record({
        actor: principal.clinicianId,
        action: exporting ? "phi_export" : "phi_read",
        entity: "clinic_screenings",
        detail: { count: rows.length },
      });
      return reply.code(200).send({ screenings: rows.map(clinicSummary) });
    });

    // Delete screenings (bulk), scoped to the clinician — rows owned by others are ignored.
    app.post<{ Body: { ids?: unknown } }>("/clinic/screenings/delete", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const raw = (request.body ?? {}).ids;
      const ids = Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string" && UUID_RE.test(x)) : [];
      if (!ids.length) return reply.code(400).send({ error: "no_ids" });
      const orgId = await clinicStore.getClinicianOrgId(principal.clinicianId);
      const deleted = orgId ? await clinicStore.deleteScreeningsByIdsForOrg(ids, orgId) : 0;
      await auditStore?.record({
        actor: principal.clinicianId,
        action: "phi_delete",
        entity: "clinic_screenings",
        detail: { requested: ids.length, deleted },
      });
      return reply.code(200).send({ deleted });
    });

    // Clinician's full view of one screening (incl. the analysis).
    app.get<{ Params: { id: string } }>("/clinic/screenings/:id", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "not_found" });
      const row = await readAsClinician(principal, (exec) => clinicStore.getScreeningById(request.params.id, exec));
      if (!row) return reply.code(404).send({ error: "not_found" });
      await auditStore?.record({ actor: principal.clinicianId, action: "phi_read", entity: "clinic_screenings", entityId: row.id });
      return reply.code(200).send(clinicDetail(row));
    });

    // Clinician's own profile (display name / credentials / license) — server-side, keyed by token.
    app.get("/me/clinician-profile", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      return reply.code(200).send({ profile: await clinicStore.getClinicianProfile(principal.clinicianId) });
    });

    app.post<{ Body: { displayName?: unknown; credentials?: unknown; licenseNo?: unknown } }>("/me/clinician-profile", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "clinician" || !principal.clinicianId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const b = request.body ?? {};
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
      await clinicStore.setClinicianProfile(principal.clinicianId, {
        displayName: str(b.displayName), credentials: str(b.credentials), licenseNo: str(b.licenseNo),
      });
      await auditStore?.record({ actor: principal.clinicianId, action: "profile_update", entity: "clinician_profiles" });
      return reply.code(200).send({ ok: true });
    });

    // --- Organization admin (org_admin role, scoped by the org_id claim) -----------------------
    // Backend-only tables (audit_log, clinician_org) via the service connection; gated in-handler.

    // Compliance review: the org's audit trail (scoped to the org's clinicians' actions).
    app.get("/admin/audit", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "org_admin" || !principal.orgId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      if (!auditStore) return reply.code(501).send({ error: "audit_unavailable" });
      const orgClinicians = await clinicStore.listOrgClinicianIds(principal.orgId);
      const q = request.query as { action?: string; entity?: string; since?: string; limit?: string };
      const rows = await auditStore.list({
        actors: orgClinicians.length ? orgClinicians : ["__none__"],
        action: q.action,
        entity: q.entity,
        since: q.since,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      // Reviewing the audit log is itself an audited action.
      await auditStore.record({ actor: principal.clinicianId || principal.orgId, action: "audit_read", entity: "audit_log", detail: { count: rows.length } });
      return reply.code(200).send({ audit: rows });
    });

    // Organization membership management (provisioning): list / add / remove clinicians in the org.
    app.get("/admin/clinicians", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "org_admin" || !principal.orgId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      return reply.code(200).send({ clinicians: await clinicStore.listOrgClinicianIds(principal.orgId) });
    });

    app.post<{ Body: { clinicianId?: unknown } }>("/admin/clinicians", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "org_admin" || !principal.orgId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const raw = (request.body ?? {}).clinicianId;
      const cid = typeof raw === "string" ? raw.trim() : "";
      if (!cid) return reply.code(400).send({ error: "clinician_id_required" });
      await clinicStore.addClinicianToOrg(cid, principal.orgId);
      await auditStore?.record({ actor: principal.orgId, action: "org_member_add", entity: "clinician_org", detail: { clinicianId: cid, orgId: principal.orgId } });
      return reply.code(201).send({ ok: true });
    });

    app.post<{ Body: { clinicianId?: unknown } }>("/admin/clinicians/remove", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "org_admin" || !principal.orgId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const raw = (request.body ?? {}).clinicianId;
      const cid = typeof raw === "string" ? raw.trim() : "";
      if (!cid) return reply.code(400).send({ error: "clinician_id_required" });
      const removed = await clinicStore.removeClinicianFromOrg(cid, principal.orgId);
      await auditStore?.record({ actor: principal.orgId, action: "org_member_remove", entity: "clinician_org", detail: { clinicianId: cid, orgId: principal.orgId, removed } });
      return reply.code(200).send({ removed });
    });

    // Retest-due reminders: digest of patients overdue for re-screening -> notifier (care-team alert,
    // IDs only). Trigger on a schedule (a cron hitting this route, or a pg-boss job) — see docs.
    app.post("/admin/retest-reminders", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "org_admin" || !principal.orgId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      // Fallback interval when a patient has no override (per-band due is shown in the dashboard).
      const def = getMonitoringConfig().intervalDaysByBand.some;
      const due = await clinicStore.listDuePatientsForOrg(principal.orgId, def);
      if (due.length && notifier) {
        notifier.notify({
          kind: "retest_due", subject: "Patients due for re-screening",
          body: `${due.length} patient(s) are due for re-screening.`,
          meta: { orgId: principal.orgId, count: due.length, patientIds: due.map((d) => d.id) },
        }).catch(() => {});
      }
      await auditStore?.record({ actor: principal.orgId, action: "retest_reminder", entity: "patients", detail: { due: due.length } });
      return reply.code(200).send({ due: due.length });
    });

    // Data-retention purge: delete completed screenings older than the configured retention period,
    // scoped to the admin's org. org_admin-triggered here; a scheduled job (pg-boss) can call the
    // same path. Audit is append-only and NOT purged.
    app.post("/admin/retention/purge", async (request, reply) => {
      const principal = await verifyPrincipal(request);
      if (!principal || principal.role !== "org_admin" || !principal.orgId) {
        return reply.code(401).send({ error: "unauthenticated" });
      }
      const gov = getGovernanceConfig();
      const days = gov.CLINIC_RETENTION_DAYS;
      const before = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
      const purged = await clinicStore.purgeOldScreenings(principal.orgId, before);
      await auditStore?.record({ actor: principal.orgId, action: "retention_purge", entity: "clinic_screenings", detail: { retentionDays: days, before, purged } });
      // Also age out employee chat-transcript CONTENT (storage limitation, audit H8) — not org-scoped
      // (the employee side has no org), so this is a system-wide purge run alongside the clinic one.
      let chatPurged = 0;
      if (dataSubjectStore) {
        chatPurged = await dataSubjectStore.purgeOldChatTranscripts(gov.CHAT_TRANSCRIPT_RETENTION_DAYS);
        await auditStore?.record({ actor: principal.orgId, action: "retention_purge", entity: "chat_transcripts", detail: { retentionDays: gov.CHAT_TRANSCRIPT_RETENTION_DAYS, purged: chatPurged } });
      }
      return reply.code(200).send({ purged, retentionDays: days, before, chatTranscriptsPurged: chatPurged });
    });

    // Patient-side (public, token-gated): load the questionnaire. (Distinct prefix from the
    // /screen static app so the param route and the static wildcard don't collide.)
    app.get<{ Params: { token: string } }>("/screening/:token", async (request, reply) => {
      const row = await clinicStore.getByToken(request.params.token);
      if (!row) return reply.code(404).send({ error: "not_found" });
      if (screeningTokenExpired(row.status, row.createdAt)) return reply.code(410).send({ error: "token_expired" });
      // Once completed, the capability token must NOT keep serving the patient label (audit H5 — a
      // completed token returned the identifying label indefinitely). The client only needs `status`
      // to show its "already completed" screen, so return the minimum.
      if (row.status === "completed") return reply.code(200).send({ status: "completed" });
      // Dubois Five-Word Test spec: the 5 words to encode + their category cues, as full {en,es,fr,de}
      // sets for this screening's form; the client shows the active language. `words[i]` belongs to
      // `categories[i]`.
      const fwt = fwtSpecForToken(row.token);
      const fs = getFormSafetyConfig();
      return reply.code(200).send({
        // patientLabel is deliberately NOT returned to the token holder (audit L11): it's a
        // clinician-entered identifier, and a leaked capability URL should not disclose who the
        // screening is for. The patient-facing client never displayed it.
        status: row.status,
        words: fwt.words,
        categories: fwt.categories,
        // Recognition-trial options (the 5 targets + 5 matched distractors, shuffled per language) for the
        // memory recognition step (brief v3 multi-domain assessment).
        recognitionOptions: fwt.recognitionOptions,
        // Processing-speed task: the symbol->digit legend (shuffled per screening). The client renders it +
        // presents symbols; the ENGINE scores answers against this key server-side.
        speed: speedSpecForToken(row.token),
        // Trail Making Test (executive / set-shifting): seeded target positions for TMT-A + TMT-B.
        trail: trailSpecForToken(row.token),
        // Clock-drawing target time (varies per screening; the ENGINE re-derives the same value at scoring).
        clock: clockTimeForToken(row.token),
        // Naming (confrontation/responsive, anomia): per-language ordered prompts (answers stripped). Empty
        // for languages not yet localized -> the client skips the step. Supplementary, NOT fused.
        naming: namingSpecForToken(row.token),
        // Which rule-based safety items the form may render live (self-harm gated off until sign-off).
        safetyItems: { acuteOnset: fs.acute_onset_item_enabled, driving: fs.driving_item_enabled, selfHarm: fs.self_harm_item_enabled },
        // GDPR consent copy the patient must accept before the questionnaire (versioned; clinic = controller).
        consent: CLINIC_CONSENT_COPY,
      });
    });

    // Patient-side (public, token-gated): submit answers -> deterministic engine -> store result.
    // A conservative body limit + strict schema (audit): this is a public route, so oversized/malformed
    // input is rejected up front rather than reaching the scorer.
    app.post<{ Params: { token: string } }>("/screening/:token", { bodyLimit: 512 * 1024 }, async (request, reply) => {
      const row = await clinicStore.getByToken(request.params.token);
      if (!row) return reply.code(404).send({ error: "not_found" });
      if (row.status === "completed") return reply.code(409).send({ error: "already_completed" });
      if (screeningTokenExpired(row.status, row.createdAt)) return reply.code(410).send({ error: "token_expired" });
      const parsedBody = screeningAnswersBodySchema.safeParse(request.body ?? {});
      if (!parsedBody.success) {
        return reply.code(400).send({ error: "invalid_answers", issues: parsedBody.error.issues });
      }
      const body = parsedBody.data;
      // GDPR: explicit consent to process health data is required before we accept/score answers.
      if (!body.consent || body.consent.accepted !== true) {
        return reply.code(400).send({ error: "consent_required" });
      }
      // Snapshot the exact wording the patient saw, in the language they saw it (audit L12): storing only
      // the version pointer meant the actual consented text was reconstructable only as long as that
      // version string was never edited in place. Persist the verbatim language block alongside it.
      const consentLang = typeof body.lang === "string" && CLINIC_CONSENT_COPY.byLang[body.lang] ? body.lang : "en";
      const consentRecord = {
        accepted: true,
        secondaryUse: body.consent.secondaryUse === true,
        // Explicit opt-in for recording the spoken tasks (biometric voice; PLACEHOLDER consent pending legal).
        audioRecording: body.consent.audioRecording === true,
        // Store the exact copy version the patient saw; ignore any client-sent version if it doesn't match.
        version: CLINIC_CONSENT_COPY.version,
        lang: consentLang,
        copy: CLINIC_CONSENT_COPY.byLang[consentLang] ?? CLINIC_CONSENT_COPY.byLang.en,
      };
      const answers = body as QuestionnaireAnswers;
      const band = row.patientDob ? ageBandFromDob(row.patientDob) : "below-55";
      const ageBand = band === "below-55" ? null : (band as AgeBand);
      // Score the FWT against the same form + language the patient was shown (the scorer derives the
      // target words from the token).
      const result = scoreQuestionnaire(answers, ageBand, row.token);
      await clinicStore.complete(request.params.token, answers, result, consentRecord);
      await auditStore?.record({ actor: "patient", action: "phi_write", entity: "clinic_screenings", entityId: row.id, detail: { via: "questionnaire", secondaryUse: consentRecord.secondaryUse } });
      // Alert the care team that a screening completed (best-effort; IDs only, no PHI content).
      if (notifier) {
        notifier.notify({
          kind: "screening_complete", subject: "Screening completed",
          body: "A patient has completed their screening. Open the dashboard to review.",
          meta: { screeningId: row.id, patientId: row.patientId, clinicianId: row.clinicianId, orgId: row.orgId },
        }).catch(() => {});
      }
      // Return the graded safety response (reviewed copy + localized crisis resources) for the top fired
      // category so the patient can be routed to help immediately; null when no A-D safety flag fired.
      return reply.code(200).send({ ok: true, safety: result.safety.response });
    });

    // Stage-1 preview (two-stage "short core for most"): score the stage-1 core (stage-2 tasks absent)
    // WITHOUT completing or persisting, and return whether the fuller battery is needed. A clear rule-out
    // clears (the patient stops here); anything else -> stage 2. The final POST /screening/:token still
    // completes with whatever was administered, so the single-shot path (and its tests) is unaffected.
    app.post<{ Params: { token: string } }>("/screening/:token/stage1", { bodyLimit: 512 * 1024 }, async (request, reply) => {
      const row = await clinicStore.getByToken(request.params.token);
      if (!row) return reply.code(404).send({ error: "not_found" });
      if (row.status === "completed") return reply.code(409).send({ error: "already_completed" });
      if (screeningTokenExpired(row.status, row.createdAt)) return reply.code(410).send({ error: "token_expired" });
      const parsedBody = screeningAnswersBodySchema.safeParse(request.body ?? {});
      if (!parsedBody.success) return reply.code(400).send({ error: "invalid_answers", issues: parsedBody.error.issues });
      const body = parsedBody.data;
      if (!body.consent || body.consent.accepted !== true) return reply.code(400).send({ error: "consent_required" });
      const answers = body as QuestionnaireAnswers;
      const band = row.patientDob ? ageBandFromDob(row.patientDob) : "below-55";
      const ageBand = band === "below-55" ? null : (band as AgeBand);
      // Nothing is stored — this only decides the branch. needsMore = not a clear rule-out.
      const result = scoreQuestionnaire(answers, ageBand, row.token);
      return reply.code(200).send({ needsMore: result.zone !== "rule_out" });
    });

    // Persist the patient's consent (incl. the audioRecording biometric opt-in) as soon as they accept
    // it, BEFORE any spoken task, so the audio routes can enforce audio-storage consent at the DATA LAYER
    // (audit H1) rather than trusting client JS. The capability token is the auth (as for the other
    // /screening routes); a completed/expired token is rejected. The authoritative consent record
    // (version + copy) overwrites this at submit.
    app.post<{ Params: { token: string } }>("/screening/:token/consent", { bodyLimit: 16 * 1024 }, async (request, reply) => {
      const row = await clinicStore.getByToken(request.params.token);
      if (!row) return reply.code(404).send({ error: "not_found" });
      if (row.status === "completed") return reply.code(409).send({ error: "already_completed" });
      if (screeningTokenExpired(row.status, row.createdAt)) return reply.code(410).send({ error: "token_expired" });
      const b = (request.body ?? {}) as { consent?: { accepted?: boolean; secondaryUse?: boolean; audioRecording?: boolean } };
      if (!b.consent || b.consent.accepted !== true) return reply.code(400).send({ error: "consent_required" });
      const consentRecord = { accepted: true, secondaryUse: b.consent.secondaryUse === true, audioRecording: b.consent.audioRecording === true };
      await clinicStore.recordScreeningConsent(request.params.token, consentRecord);
      await auditStore?.record({ actor: "patient", action: "consent_grant", entity: "clinic_screenings", entityId: row.id, detail: { via: "pre_task", audioRecording: consentRecord.audioRecording } });
      return reply.code(200).send({ ok: true, audioRecording: consentRecord.audioRecording });
    });

    // Consented screening AUDIO (Priority 1): raw audio of the patient's speech during a spoken task,
    // uploaded best-effort to PRIVATE Supabase Storage for FUTURE analysis (nothing analyzes it now).
    // The audioRecording opt-in is enforced SERVER-side here (audit H1) against the consent persisted by
    // /screening/:token/consent — client JS gating alone is not trusted. No-op 200 when storage isn't
    // provisioned. Fastify parses only JSON/urlencoded by default -> buffer-parse audio/*.
    app.addContentTypeParser(/^audio\//, { parseAs: "buffer", bodyLimit: 8 * 1024 * 1024 }, (_req, body, done) => done(null, body));
    app.post<{ Params: { token: string }; Querystring: { task?: string } }>(
      "/screening/:token/audio",
      { bodyLimit: 8 * 1024 * 1024 },
      async (request, reply) => {
        const row = await clinicStore.getByToken(request.params.token);
        if (!row) return reply.code(404).send({ error: "not_found" });
        if (row.status === "completed") return reply.code(409).send({ error: "already_completed" });
        if (screeningTokenExpired(row.status, row.createdAt)) return reply.code(410).send({ error: "token_expired" });
        const buf = request.body as Buffer | undefined;
        if (!Buffer.isBuffer(buf) || buf.length === 0) return reply.code(400).send({ error: "no_audio" });
        // H1: store biometric voice ONLY with the SERVER-held audioRecording opt-in (persisted before the
        // spoken tasks by /screening/:token/consent) — never on client JS gating or a replayed request.
        if ((row.consent as { audioRecording?: boolean } | null)?.audioRecording !== true) {
          return reply.code(403).send({ error: "audio_consent_required" });
        }
        const cfg = {
          url: process.env.SUPABASE_URL,
          serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
          bucket: process.env.SCREENING_AUDIO_BUCKET,
        };
        if (!audioStoreConfigured(cfg)) return reply.code(200).send({ ok: true, stored: false }); // not provisioned yet
        try {
          const contentType = String(request.headers["content-type"] || "audio/webm");
          const path = await uploadScreeningAudio(cfg, row.token, String(request.query.task || ""), contentType, buf, Date.now());
          await auditStore?.record({ actor: "patient", action: "phi_write", entity: "screening_audio", entityId: row.id, detail: { task: String(request.query.task || "").slice(0, 24), stored: !!path } });
          return reply.code(200).send({ ok: true, stored: !!path });
        } catch {
          return reply.code(200).send({ ok: true, stored: false }); // best-effort; audio never blocks the screening
        }
      },
    );

    // Cross-browser voice INPUT (Priority 1): transcribe a recorded clip via the SELF-HOSTED Whisper in
    // the analytics service, for browsers whose Web Speech API doesn't work (Edge/Firefox). The transcript
    // feeds the SAME deterministic scorer as typed text — STT is an input method, never a decision-maker.
    // Best-effort: returns { text:"" } (never errors) if analytics isn't reachable, so the client falls
    // back to typing. Optionally ALSO stores the clip (?store=1) when the audio-storage opt-in was given.
    app.post<{ Params: { token: string }; Querystring: { task?: string; lang?: string; store?: string } }>(
      "/screening/:token/transcribe",
      { bodyLimit: 8 * 1024 * 1024 },
      async (request, reply) => {
        const row = await clinicStore.getByToken(request.params.token);
        if (!row) return reply.code(404).send({ error: "not_found" });
        if (row.status === "completed") return reply.code(409).send({ error: "already_completed" });
        if (screeningTokenExpired(row.status, row.createdAt)) return reply.code(410).send({ error: "token_expired" });
        const buf = request.body as Buffer | undefined;
        if (!Buffer.isBuffer(buf) || buf.length === 0) return reply.code(400).send({ error: "no_audio" });
        const contentType = String(request.headers["content-type"] || "audio/webm");
        // Optionally KEEP the clip (?store=1) — but only with the SERVER-held audioRecording opt-in (H1);
        // transcription itself is an ephemeral input method and is never gated on storage consent.
        const audioConsented = (row.consent as { audioRecording?: boolean } | null)?.audioRecording === true;
        if (String(request.query.store) === "1" && audioConsented) {
          const cfg = { url: process.env.SUPABASE_URL, serviceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY, bucket: process.env.SCREENING_AUDIO_BUCKET };
          if (audioStoreConfigured(cfg)) {
            try { await uploadScreeningAudio(cfg, row.token, String(request.query.task || ""), contentType, buf, Date.now()); } catch { /* best-effort */ }
          }
        }
        // `available:false` tells the client transcription isn't reachable (analytics not deployed / down),
        // so it can cleanly switch that browser to typing instead of recording into a void. `reason` is a
        // diagnostic (visible in the browser Network tab + logged) — it's the fetch/HTTP error, not sensitive.
        if (!speechAnalytics) return reply.code(200).send({ text: "", available: false, reason: "analytics_not_configured" });
        try {
          const text = await speechAnalytics.transcribe(buf, contentType, String(request.query.lang || "en"));
          return reply.code(200).send({ text, available: true });
        } catch (err) {
          const reason = String((err as Error)?.message || err).slice(0, 200);
          request.log.warn({ reason }, "screening /transcribe: analytics unreachable");
          return reply.code(200).send({ text: "", available: false, reason }); // unreachable -> client falls back to typing
        }
      },
    );
  }

  if (clientDir) registerStaticClient(app, clientDir, "/app");
  if (employerClientDir) registerStaticClient(app, employerClientDir, "/employer");
  if (clinicianClientDir) registerStaticClient(app, clinicianClientDir, "/clinician-app");
  if (clinicClientDir) registerStaticClient(app, clinicClientDir, "/clinic");
  if (screenClientDir) registerStaticClient(app, screenClientDir, "/screen");
  // The demo hub + old benefit-platform surfaces stay served but dormant (not maintained).
  if (demoClientDir) registerStaticClient(app, demoClientDir, "/demo");
  // Multi-brand demo overlay (Dedalus · Getronics · Läberit). /brands serves the overlay script,
  // landing page and logos; /brands/clinic + /brands/screen serve the BASE app HTML with the brand
  // overlay injected, so the originals stay untouched and always in sync. Brand comes from ?brand=<id>.
  if (brandsClientDir) {
    registerStaticClient(app, brandsClientDir, "/brands");
    const brandInject = async (reply: import("fastify").FastifyReply, dir: string, appName: string) => {
      try {
        const html = await readFile(resolve(dir, "index.html"), "utf8");
        const tag = `<script>window.__BRAND_APP__=${JSON.stringify(appName)}</script><script src="/brands/brand.js"></script>`;
        const out = html.includes("</head>") ? html.replace("</head>", tag + "</head>") : tag + html;
        return reply.header("content-type", "text/html; charset=utf-8").send(out);
      } catch {
        return reply.code(404).send({ error: "not_found" });
      }
    };
    if (clinicClientDir) app.get("/brands/clinic", (_req, reply) => brandInject(reply, clinicClientDir, "clinic"));
    if (screenClientDir) app.get("/brands/screen", (_req, reply) => brandInject(reply, screenClientDir, "screen"));
  }

  // The product is the clinical workspace — the site root lands there.
  if (clinicClientDir) app.get("/", (_req, reply) => reply.redirect("/clinic"));

  return app;
}
