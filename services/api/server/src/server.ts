import { buildApp } from "./app.js";
import { InMemoryScreeningStore } from "./store.js";
import { HttpAnalyticsClient } from "./analytics-client.js";
import { registerDeclineWorker } from "./worker.js";
import { fileURLToPath } from "node:url";
import {
  createPgClient,
  createPgliteClient,
  InMemoryJobQueue,
  migrate,
  MonitoringRepo,
  PgAuditRepo,
  PgBossJobQueue,
  PgChatRepo,
  PgClinicRepo,
  PgConsentRepo,
  PgProfileRepo,
  PgDataSubjectRepo,
  PgReferralRepo,
  PgSafetyFlagRepo,
  PgScreeningStore,
  PgSpeechRepo,
  syncAppSettings,
  type DbClient,
  type JobQueue,
} from "@dp/db";
import { HttpSpeechAnalyticsClient } from "./speech-client.js";
import { HttpFhirClient } from "./fhir.js";
import { HttpNotifier } from "./notify.js";
import { getConfigSignoffStatus, getGovernanceConfig } from "@dp/config";
import { AnthropicLlmClient, LlmSafetyClassifier, type LlmClient } from "@dp/conversation";
import type { MonitoringStore, ScreeningStore } from "@dp/contracts";

// Conversational front door. PHI EGRESS GATE (audit H4): /chat sends chat turns (health data, persisted
// as firewalled chat_transcripts) + the LLM safety classifier to the Anthropic API — a GDPR Art. 9
// sub-processor flow that docs/llm-subprocessor.md marks a RELEASE BLOCKER (BAA + Zero-Data-Retention +
// EU routing). So in PRODUCTION we refuse to egress on mere key presence: the operator must ALSO attest
// LLM_SUBPROCESSOR_APPROVED=1 (recorded in the sub-processor register) once the DPA/ZDR terms are in place.
// A key set in prod without the attestation throws on boot — the shipped render.yaml can't silently
// egress PHI to a third party. Outside production the key alone enables it (dev/demo).
if (process.env.ANTHROPIC_API_KEY && process.env.NODE_ENV === "production" && process.env.LLM_SUBPROCESSOR_APPROVED !== "1") {
  throw new Error(
    "ANTHROPIC_API_KEY is set in production but LLM_SUBPROCESSOR_APPROVED is not 1: refusing to egress chat " +
      "PHI to the Anthropic sub-processor without an attested BAA / Zero-Data-Retention / EU-routing approval " +
      "(docs/llm-subprocessor.md). Set LLM_SUBPROCESSOR_APPROVED=1 once the DPA is in place, or unset the key.",
  );
}
const llm: LlmClient | undefined = process.env.ANTHROPIC_API_KEY
  ? new AnthropicLlmClient()
  : undefined;

interface Wiring {
  store: ScreeningStore;
  monitoringStore?: MonitoringStore;
  monitoringRepo?: MonitoringRepo;
  queue?: JobQueue;
  db?: DbClient;
  chatStore?: PgChatRepo;
  consentStore?: PgConsentRepo;
  auditStore?: PgAuditRepo;
  referralStore?: PgReferralRepo;
  safetyStore?: PgSafetyFlagRepo;
  profileStore?: PgProfileRepo;
  speechStore?: PgSpeechRepo;
  clinicStore?: PgClinicRepo;
  dataSubjectStore?: PgDataSubjectRepo;
}

// Static clients live at repo-root/apps/*/public (served for local dev).
const CLIENT_DIR = fileURLToPath(new URL("../../../../apps/employee/public", import.meta.url));
const EMPLOYER_CLIENT_DIR = fileURLToPath(new URL("../../../../apps/employer-web/public", import.meta.url));
const CLINICIAN_CLIENT_DIR = fileURLToPath(new URL("../../../../apps/clinician-web/public", import.meta.url));
const DEMO_CLIENT_DIR = fileURLToPath(new URL("../../../../apps/demo/public", import.meta.url));
const CLINIC_CLIENT_DIR = fileURLToPath(new URL("../../../../apps/clinic/public", import.meta.url));
const SCREEN_CLIENT_DIR = fileURLToPath(new URL("../../../../apps/screen/public", import.meta.url));
const BRANDS_CLIENT_DIR = fileURLToPath(new URL("../../../../apps/brands/public", import.meta.url));
const ANALYTICS_URL = process.env.ANALYTICS_URL ?? "http://localhost:8000";
// Log the resolved analytics URL on boot so a mis-set/absent ANALYTICS_URL is obvious (if this shows
// localhost in production, cross-browser transcription can't reach the analytics service).
// eslint-disable-next-line no-console
console.log(`[dp] ANALYTICS_URL = ${ANALYTICS_URL}${process.env.ANALYTICS_URL ? "" : " (default — env not set!)"}`);

async function syncGovernance(db: DbClient): Promise<void> {
  await syncAppSettings(db, { minAggregateCell: getGovernanceConfig().MIN_AGGREGATE_CELL });
}

/**
 * Select persistence + queue by environment, in priority order:
 *   DATABASE_URL set  -> Supabase / hosted Postgres + pg-boss queue.
 *   DP_PGLITE_DIR set -> embedded PGlite (migrations on boot) + in-memory queue.
 *   otherwise          -> in-memory store, no monitoring (local dev; PHI-unsafe).
 */
async function buildWiring(): Promise<Wiring> {
  const url = process.env.DATABASE_URL;

  // Fail closed in production (audit C2): the PGlite and in-memory fallbacks are PHI-unsafe — the
  // in-memory store is volatile AND is not behind the RLS firewall (ownership checks only run when a
  // `db` client is present), and PGlite persists to a redeploy-ephemeral local disk. A missing/typo'd
  // DATABASE_URL must halt the boot, never silently downgrade the data layer.
  if (process.env.NODE_ENV === "production" && !url) {
    throw new Error(
      "@dp/api refusing to start in production without DATABASE_URL: the PGlite and in-memory stores are " +
        "PHI-unsafe (volatile / not RLS-protected). Configure a Postgres DATABASE_URL (direct or session " +
        "pooler, port 5432).",
    );
  }

  if (url) {
    const sslOn = process.env.DATABASE_SSL !== "false";
    const dbCa = process.env.PGSSL_CA;
    const dbStrict = process.env.PGSSL_STRICT === "1";
    const client: DbClient = createPgClient(url, {
      ssl: sslOn,
      // Chain verification is opt-in (Supabase/Railway poolers can't present a publicly-chainable cert).
      // Enforced when a CA is pinned (PGSSL_CA) or PGSSL_STRICT=1; otherwise encrypted-but-unverified.
      verify: dbStrict,
      ca: dbCa,
    });
    if (sslOn && !dbCa && !dbStrict) {
      // eslint-disable-next-line no-console
      console.warn(
        "[@dp/api] DB TLS is ENCRYPTED but the server certificate is NOT verified. This is the working " +
          "posture for the Supabase/Railway pooler. To harden (verify the chain), set PGSSL_CA to the " +
          "host CA cert, or PGSSL_STRICT=1 if the endpoint presents a publicly-trusted certificate.",
      );
    }
    // The DATABASE_URL path does NOT auto-migrate. Fail with a clear message ONLY when the core schema
    // is genuinely absent (audit) — probed by table existence, NOT the schema_migrations tracking table.
    // A tracking-table check false-positives when the DB was migrated before tracking existed (empty
    // tracking table) or on a transient read, which would wrongly block a healthy DB. `to_regclass`
    // returns NULL (no error) when the table is missing.
    const probe = await client.query<{ t: string | null }>(`select to_regclass('public.participants') as t`);
    if (!probe.rows[0]?.t) {
      throw new Error(
        "@dp/api: core schema missing (table `participants` not found). Run `npm run db:migrate -w @dp/api` " +
          "against this DATABASE_URL before starting. If the DB is already migrated, check that DATABASE_URL " +
          "points to the SAME database you migrated.",
      );
    }
    await syncGovernance(client);
    const queue = new PgBossJobQueue(url);
    return {
      store: new PgScreeningStore(client),
      monitoringStore: new MonitoringRepo(client),
      monitoringRepo: new MonitoringRepo(client),
      queue,
      db: client,
      chatStore: new PgChatRepo(client),
      consentStore: new PgConsentRepo(client),
      auditStore: new PgAuditRepo(client),
      referralStore: new PgReferralRepo(client),
      safetyStore: new PgSafetyFlagRepo(client),
      profileStore: new PgProfileRepo(client),
      speechStore: new PgSpeechRepo(client),
      clinicStore: new PgClinicRepo(client),
      dataSubjectStore: new PgDataSubjectRepo(client),
    };
  }

  const dir = process.env.DP_PGLITE_DIR;
  if (dir) {
    const client = createPgliteClient(dir);
    await migrate(client);
    await syncGovernance(client);
    return {
      store: new PgScreeningStore(client),
      monitoringStore: new MonitoringRepo(client),
      monitoringRepo: new MonitoringRepo(client),
      queue: new InMemoryJobQueue(),
      db: client,
      chatStore: new PgChatRepo(client),
      consentStore: new PgConsentRepo(client),
      auditStore: new PgAuditRepo(client),
      referralStore: new PgReferralRepo(client),
      safetyStore: new PgSafetyFlagRepo(client),
      profileStore: new PgProfileRepo(client),
      speechStore: new PgSpeechRepo(client),
      clinicStore: new PgClinicRepo(client),
      dataSubjectStore: new PgDataSubjectRepo(client),
    };
  }

  return { store: new InMemoryScreeningStore() };
}

// Clinical/legal sign-off gate: warn on any unsigned config; refuse to boot in production when
// CONFIG_ENFORCE_SIGNOFF=1. Approvals are recorded in @dp/config/signoffs (all placeholder today).
{
  const signoff = getConfigSignoffStatus();
  if (!signoff.allSigned) {
    const msg = `CONFIG SIGN-OFF: ${signoff.unsigned.length} clinical/legal config(s) not signed off: ${signoff.unsigned.join(", ")}`;
    if (process.env.CONFIG_ENFORCE_SIGNOFF === "1" && process.env.NODE_ENV === "production") {
      throw new Error(`${msg} — refusing to boot (CONFIG_ENFORCE_SIGNOFF=1). Record approvals in signoffs config.`);
    }
    // eslint-disable-next-line no-console
    console.warn(`⚠ ${msg} (placeholder; set CONFIG_ENFORCE_SIGNOFF=1 to enforce in production).`);
  }
}

const wiring = await buildWiring();
const app = buildApp({
  store: wiring.store,
  monitoringStore: wiring.monitoringStore,
  queue: wiring.queue,
  db: wiring.db,
  llm,
  // The LLM contextual safety arm (high recall), backed by the same Anthropic client.
  safetyClassifier: llm ? new LlmSafetyClassifier(llm) : undefined,
  chatStore: wiring.chatStore,
  consentStore: wiring.consentStore,
  auditStore: wiring.auditStore,
  referralStore: wiring.referralStore,
  safetyStore: wiring.safetyStore,
  profileStore: wiring.profileStore,
  speechStore: wiring.speechStore,
  clinicStore: wiring.clinicStore,
  dataSubjectStore: wiring.dataSubjectStore,
  speechAnalytics: new HttpSpeechAnalyticsClient(ANALYTICS_URL),
  clientDir: CLIENT_DIR,
  employerClientDir: EMPLOYER_CLIENT_DIR,
  clinicianClientDir: CLINICIAN_CLIENT_DIR,
  demoClientDir: DEMO_CLIENT_DIR,
  clinicClientDir: CLINIC_CLIENT_DIR,
  screenClientDir: SCREEN_CLIENT_DIR,
  brandsClientDir: BRANDS_CLIENT_DIR,
  // The platform's single fast-track clinician (brief's "Delonia" model). Deployment config.
  fastTrackClinicianId: process.env.FAST_TRACK_CLINICIAN_ID,
  // Public bootstrap for the static clients (both values are client-safe).
  publicConfig: {
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY,
  },
  // Abuse protection on for real deployments; HSTS when we're actually behind HTTPS (opt out with
  // DISABLE_HSTS=1 for a plain-http local run).
  rateLimit: true,
  hsts: process.env.DISABLE_HSTS !== "1",
  // Structured request logging (observability). Opt out with DISABLE_HTTP_LOG=1.
  logger: process.env.DISABLE_HTTP_LOG !== "1",
  // Require MFA-verified tokens for PHI roles when REQUIRE_MFA=1 (needs MFA enrolled in Supabase).
  requireMfa: process.env.REQUIRE_MFA === "1",
  // EHR push: enabled when a hospital FHIR endpoint is configured (FHIR_BASE_URL, optional FHIR_TOKEN).
  // Without it, the FHIR export endpoint still works; push returns 503.
  fhirClient: process.env.FHIR_BASE_URL ? new HttpFhirClient(process.env.FHIR_BASE_URL, process.env.FHIR_TOKEN) : undefined,
  // Notifications: patient invites + clinician alerts delivered to a hospital gateway via webhook.
  // Without NOTIFY_WEBHOOK_URL, no messages are sent (copy-link invites still work).
  notifier: process.env.NOTIFY_WEBHOOK_URL ? new HttpNotifier(process.env.NOTIFY_WEBHOOK_URL, process.env.NOTIFY_TOKEN) : undefined,
});

// Start the queue + register the decline worker (consumer side of §4.2).
if (wiring.queue && wiring.monitoringRepo) {
  await wiring.queue.start();
  await registerDeclineWorker(wiring.queue, wiring.monitoringRepo, new HttpAnalyticsClient(ANALYTICS_URL));
}

// DEMO convenience: when DP_DEMO_SEED=1 (and not production), populate demo data on boot so the
// portals show content without a manual POST /dev/seed. Dev-only; never against a hosted DB. The
// !DATABASE_URL guard (audit M3) means an accidental DP_DEMO_SEED on a real Postgres can't seed
// fabricated PHI-shaped rows — the demo runs on the ephemeral PGlite store only.
if (process.env.DP_DEMO_SEED === "1" && wiring.db && !process.env.DATABASE_URL && process.env.NODE_ENV !== "production") {
  try {
    const { seedDev, seedClinicDemo } = await import("./dev-seed.js");
    await seedDev(wiring.db);
    // Also seed the clinic dashboard roster (a different store — the branded /brands/clinic skins read
    // it), so the demo dashboards + Reports page are fully populated, not empty.
    if (wiring.clinicStore) await seedClinicDemo(wiring.clinicStore, wiring.db);
    // eslint-disable-next-line no-console
    console.log("@dp/api demo seed applied");
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn("@dp/api demo seed skipped:", (err as Error).message);
  }
}

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";

try {
  const address = await app.listen({ port, host });
  // eslint-disable-next-line no-console
  console.log(`@dp/api listening on ${address}`);
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
