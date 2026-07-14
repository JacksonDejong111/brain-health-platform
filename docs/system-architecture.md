# System Architecture — Service Boundaries, Sync/Async Split, Data Flow

> **Scope of this document** (per `CLAUDE.md`): *service boundaries, sync/async split, repo structure, data flow.*
> This is the top-level map that the other four specs hang off. It says **what is built** and how the
> pieces connect. It defers detail to its siblings:
> `intake-scoring-spec.md` (the Bayesian engine internals), `longitudinal-data-model.md` (the Postgres
> schema, RCI/slope decline detection), `intake-questions-and-copy.md` (intake items + safety-reviewed
> result strings), and `phase0-signal-validation.md` (the speech-feature validation prototype).
>
> **Honesty preamble (read before trusting any number here).** There is **no trained model in the live
> decision path**. The engine is a deterministic, config-driven Bayesian calculator whose constants
> (likelihood ratios, cutoffs, reliability coefficients, the k-anonymity floor) are **literature-seeded
> placeholders pending calibration and clinical/legal sign-off**. This document makes **no clinical
> accuracy claim**. It is screening/triage architecture, not a diagnostic device, and it **never ingests
> or analyzes medical imaging or EEG** — those are downstream confirmatory tools the funnel *routes to*.

---

## 1. Scope and the source-of-truth specs

The platform is a multi-tenant **B2B brain-health benefit** with a conversational triage front door
(`CLAUDE.md` "What we're building"). The architecture separates three things that must never be
conflated, and the whole design exists to keep them apart:

1. **A confidentiality firewall** — an employer tenant is *structurally* incapable of reading any
   individual's health data (§7). This is the highest-priority constraint in the system.
2. **A deterministic scoring/triage engine** — pure, config-driven, auditable; it and only it computes
   the risk tier and routing decision (§4.1, §8).
3. **A conversational LLM layer** — natural-language I/O *in front of* the engine, never the decision
   engine itself (§5).

Everything below is grounded in the committed code; file/line citations point at the load-bearing lines.

---

## 2. Repository layout (the map)

A single npm workspace (`package.json` → `workspaces: ["packages/*", "services/api/*"]`) plus a
standalone Python service and static client apps.

| Path | Kind | Responsibility |
|------|------|----------------|
| `packages/config` | TS lib `@dp/config` | **Single source of truth** for all constants and triage rules (§8). Versioned JSON (`*.v0_1.json`) + typed getters (`getScoringConfig`, `getTriageRulesConfig`, `getGovernanceConfig`, `getCognitiveTasksConfig`, `getInstrumentsConfig`, `getSafetyConfig`, …). Nothing else hardcodes a constant. |
| `packages/contracts` | TS lib `@dp/contracts` | Shared types + enums: the `Principal`/`PrincipalRole` contract (`principal.ts`), the `ScreeningStore` port (`store.ts`), triage/safety/referral/monitoring/calibration DTOs. The typed boundary between layers. |
| `packages/db` | TS lib `@dp/db` | Postgres persistence: `DbClient` (real `pg` and embedded PGlite), the repos (`PgScreeningStore`, `PgChatRepo`, `PgConsentRepo`, `PgAuditRepo`, `PgReferralRepo`, `PgSafetyFlagRepo`, `PgProfileRepo`, `PgSpeechRepo`, `PgClinicRepo`, `PgDataSubjectRepo`, `MonitoringRepo`), the migration runner, the **`withPrincipal`** RLS binding (`principal-db.ts`), and the **`JobQueue`** abstraction (`queue.ts`). |
| `packages/eval` | TS lib `@dp/eval` | Off-line evaluation harness (design verification / face validity **only**, never clinical validation). Drives a seeded synthetic cohort through the *real* engine. |
| `services/api/scoring` | TS lib `@dp/scoring` | The deterministic engine: eligibility gates, `computePreTest` / `computePostTest`, two-stage `stage1Outcome` / `computeConfirmatory`, cognitive-task scoring, instrument scoring, and `explainScreening` (the signal trace). Pure, no I/O. |
| `services/api/routing` | TS lib `@dp/routing` | Tier → user-facing **result strings** (verbatim from the copy spec; `strings.en.json`). |
| `services/api/triage` | TS lib `@dp/triage` | `decideTriage()` — tier+gate+mood → a typed `TriageDecision` (action, cheap-encourage / expensive-defer lists, route/monitor). Config-driven, **LLM-free**. |
| `services/api/conversation` | TS lib `@dp/conversation` | The LLM front door (§5): `LlmClient` interface, `AnthropicLlmClient`, `ScriptedLlmClient` (tests), the `Orchestrator`, the `submit_intake` / `ask_user` tools, and the LLM safety classifier arm. |
| `services/api/safety` | TS lib `@dp/safety` | Real-time red-flag detection (§10). Deterministic regex floor + typed flags; sensitivity-first, deliberately **not** sharing calibration with the screening engine. |
| `services/api/adaptive` | TS lib `@dp/adaptive` | Adaptive-difficulty staircase + optional demographic-normative z. |
| `services/api/server` | Fastify app `@dp/api` | The synchronous HTTP API: auth, validation, wiring the pure libs above to persistence and the queue, and serving the static clients. `app.ts` = route surface; `server.ts` = boot/wiring. |
| `services/analytics` | Python / FastAPI | The **asynchronous** side (§4.2): baseline establishment, within-person decline detection, transcript speech analysis, STT. |
| `apps/employee` · `apps/employer-web` · `apps/clinician-web` · `apps/clinic` · `apps/screen` · `apps/demo` | Static PWAs | Dependency-free client surfaces, served same-origin (§10). |
| `db/migrations` · `db/policies` · `db/supabase` | SQL | Schema (`0001`), the **confidentiality firewall** (`0002`), and 23 subsequent migrations (`0003`–`0025`). The Supabase custom-access-token hook lives in `db/supabase/`. |

---

## 3. Service boundaries and the sync/async split

The system is split into a **synchronous request tier** and an **asynchronous analytics tier**, connected
by a Postgres-backed job queue. This split is deliberate: anything that can take seconds (feature
extraction) or runs as a periodic batch (decline detection) must not sit on the interactive request path.

```
                        ┌─────────────────────────────────────────────────────────┐
   Employee PWA ───────▶│  Node API  (Fastify, @dp/api)          SYNCHRONOUS TIER   │
   Employer web ───────▶│                                                           │
   Clinician web ──────▶│  auth · zod validation · withPrincipal(RLS) · the         │
   Clinic / Screen ────▶│  DETERMINISTIC ENGINE (@dp/scoring/routing/triage/safety) │
                        │  · conversational orchestrator (@dp/conversation, I/O only)│
                        └───────┬───────────────────────┬───────────────┬──────────┘
                                │ SQL (pg / PGlite)      │ HTTP          │ enqueue
                                ▼                        ▼               ▼
                        ┌───────────────┐        ┌──────────────┐   ┌──────────────────┐
                        │  Postgres     │        │ Analytics    │   │  Job queue        │
                        │  (Supabase)   │◀──────▶│ FastAPI      │   │  pg-boss on the   │
                        │  RLS firewall │  read  │ (Python)     │   │  same Postgres    │
                        │  + pg-boss    │        │ ASYNC TIER   │   │  (§4.2)           │
                        └───────────────┘        └──────────────┘   └──────────────────┘
```

### 3.1 The synchronous tier — Node API (`@dp/api`)

A thin **Fastify** application. Its jobs: verify the caller (§9), validate input with zod, run the
**pure** engine libraries, read/write Postgres **as the caller's role** so the firewall's RLS applies
even through the trusted API (`withPrincipal`, §7.3), and serve the static clients. The route surface
(`app.ts`) includes, among others:

| Route | Role | Purpose |
|-------|------|---------|
| `POST /intake` | employee | Structured intake → gate → pre-test probability (§4.1) |
| `POST /sessions/:id/result` · `POST /sessions/:id/cognitive` | employee (owner) | Two-stage LR update → tier + result copy |
| `GET /sessions/:id/trace` | employee (owner) | The signal trace (`explainScreening`) |
| `POST /chat` | employee | Conversational front door (§5) |
| `GET /me/results` · `GET/POST /me/profile` · `GET /me/export` · `POST /me/erase` | employee | Self-service PHI + GDPR data-subject rights |
| `POST /me/consent/clinician-share` (+ `/revoke`) · `GET /me/consents` | employee | Consent grant/revoke, versioned copy |
| `GET /tenant/metrics` | employer_admin | The **only** employer surface: aggregate, k-anon-suppressed metrics (§7.4) |
| `GET /clinician/referrals` · `POST …/acknowledge` | clinician | Consented referrals only (RLS-scoped) |
| `POST /clinic/screenings` · `GET /clinic/patients` · `GET /clinic/export.*` | clinician / org | Clinical product surface (§10.2) |
| `GET /admin/audit` · `GET /admin/clinicians` · `POST /admin/retention/purge` | org_admin | Backend-only admin over service connection |

### 3.2 The asynchronous tier — Analytics (FastAPI, Python)

`services/analytics/app/main.py` exposes the within-person monitoring logic that
`longitudinal-data-model.md` specifies:

| Endpoint | Purpose |
|----------|---------|
| `POST /baseline` | Establish per-task baselines from burn-in sessions |
| `POST /evaluate` | Within-person decline detection → optional `decline_event` (method, `composite_z`, `routed_tier`, `confirming_sessions`) |
| `POST /speech/analyze` | Consent-gated passive-speech analysis over a transcript → `LR_speech` (down-weighted, `validated:false`) |
| `POST /transcribe` | Self-hosted STT for cross-browser voice **input** (an input method, never a decision-maker) |

The module docstring is explicit about the current maturity: this logic *is* the async side, but the
FastAPI surface exposes it **synchronously for the API/worker to call today; wrapping it in the pg-boss
queue is a later step** (`main.py:1-8`). The extractor arm is a **placeholder, down-weighted,
`validated:false` prototype** — Phase 0 in `phase0-signal-validation.md` is blocked on dataset access,
so there is no validated speech classifier in the path.

### 3.3 The job queue (`JobQueue`)

`packages/db/src/queue.ts` defines one interface with two implementations, mirroring the `DbClient`
pattern:

- **`InMemoryJobQueue`** — deterministic, dependency-free; `publish` runs the handler on a microtask and
  `drain()` awaits in-flight jobs. Used for tests and the PGlite dev path.
- **`PgBossJobQueue`** — **pg-boss** on the *same* Postgres (no separate broker on a single-VPS
  deployment). `pg-boss` is imported lazily so the package doesn't require a Postgres server unless used.

Boot wiring (`server.ts:248-251`): when a queue and monitoring repo are present, the server starts the
queue and registers the decline worker. The worker is the consumer side of §4.2 — it dequeues
`evaluate-decline`, calls the analytics service over HTTP, and writes the `decline_event`.

> **Deployment caveat** (from the boot notes): pg-boss needs `LISTEN/NOTIFY` + advisory locks, so the
> API must use the **direct or session pooler** connection (port 5432), **not** the transaction pooler
> (`:6543`).

---

## 4. Data flow

### 4.1 Synchronous path: request → engine → decision

This is the core discipline of the whole system: **structured data flows into a deterministic engine,
the engine returns the tier and the routing decision, and only then is copy chosen.** The LLM, if
involved at all, is upstream (eliciting the structured data) and downstream (phrasing the result) — never
in the middle.

```
  intake answers (structured)
        │
        ▼
  ┌───────────────────────────────────────────────────────────────────────┐
  │ 1. auth: verifyPrincipal → employee w/ tenant_id + auth_user_id         │  app.ts:621-626
  │ 2. zod: intakeBodySchema.safeParse                                      │  app.ts:628-631
  │ 3. GATE: checkEligibility(intake)                                       │  @dp/scoring
  │      status ≠ PASS ─▶ return { outcome:"gate", triage: decideTriage(…)} │  app.ts:637-647
  │      (sudden-onset etc. divert immediately, regardless of tier)         │
  │ 4. PRE-TEST: computePreTest(intake) → preTestProb, lowConfidence, mood  │  app.ts:649
  │ 5. persist screening_results (store.create) + audit phi_write           │  app.ts:650-664
  └───────────────────────────────────────────────────────────────────────┘
        │  outcome: "pre_test"  (returns sessionId)
        ▼
  cognitive test outcome (raw answers, engine-scored — NOT LLM-scored)
        │
        ▼
  ┌───────────────────────────────────────────────────────────────────────┐
  │ 6. authSessionOwner: SELECT the row AS the principal → RLS 404 if not   │  app.ts:739-764
  │    theirs (ownership is enforced by RLS, the source of truth)           │
  │ 7. finalizeTestResult(record, testPositive, confirmatoryPositive?)      │  app.ts:688-728
  │    a. fuse consented speech signal if present (§2 fusion, down-weighted)│  app.ts:694-699
  │    b. computePostTest → stage-1 posterior + zone                        │
  │    c. stage1Outcome → rule_out | needs_confirmation | (rule_in)         │
  │       · needs_confirmation ─▶ return + decideTriage(confirm_second_stage)│  app.ts:713-720
  │       · else recordResult(tier 0/1) + scoredPayload                     │  app.ts:722-727
  │    d. confirmatoryPositive present ─▶ computeConfirmatory → tier (rule_in│
  │       is the ONLY route to a clinician)                                 │  app.ts:701-710
  └───────────────────────────────────────────────────────────────────────┘
        │
        ▼
  { outcome:"result", tier, postTestProb, resultStrings (verbatim), triage decision }
```

Key properties a reviewer should note:

- **The engine, not the caller, decides.** `testPositive` for the cognitive task is computed by
  `@dp/scoring` from raw answers; a prior live-test bug where the LLM *improvised and scored* recall was
  fixed by moving scoring into the engine (`CLAUDE.md` cognitive-task notes).
- **Two-stage sequential screening.** A stage-1 positive routes to a *distinct, more-specific* stage-2
  confirmatory test, **not** straight to a clinician; `rule_in` (clinician) is reachable only when a
  positive stage-2 lifts the fused posterior past the rule-in cutoff. This is a specificity lever, not a
  gatekeeper — `rule_out` reassures-and-monitors, it never says "you don't need care".
- **Ownership is a data-layer check.** `authSessionOwner` runs a `SELECT … AS the principal` and 404s if
  RLS hides the row (`app.ts:754-761`) — it does not trust a caller-supplied session id. (The in-memory
  dev/test store is explicitly not access-controlled, so it enforces auth only; the RLS ownership check
  runs when a real DB is present.)
- **All the constants** in steps 3-7 (multipliers, LRs, cutoffs) come from `@dp/config` and are
  placeholders pending calibration; see `intake-scoring-spec.md` for the math and the exact values.

### 4.2 Asynchronous path: monitoring and decline detection

The universal layer (`CLAUDE.md` constraint 8) compares a person **to their own baseline**, sidestepping
the base-rate problem of cross-sectional screening. This runs off the request path:

```
  repeat monitoring sessions ──▶ enqueue "evaluate-decline" (pg-boss)
                                        │
                                        ▼
                              decline worker (registerDeclineWorker)      server.ts:250
                                        │  HTTP
                                        ▼
                              Analytics /evaluate  (baseline → z → RCI → slope → confirm)
                                        │
                                        ▼
                              decline_event? ──▶ MonitoringRepo persists   (firewalled PHI)
                                        │
                                        ▼
                              routed_tier → surfaced to the consented clinician
```

The detection composite is config-driven (`detection.v0_1.json`): per-task reliability `r` and weights
`w`, with **passive speech down-weighted to `0.5`** and its reliability a placeholder until the
conversational-audio condition is validated. A decline flag requires **≥2 consecutive valid sessions**
(`CONFIRM_CONSECUTIVE`) — a specificity guard against single-session noise. The full baseline/RCI/slope
model is specified in `longitudinal-data-model.md`.

---

## 5. The conversational LLM layer (I/O only, in front of the engine)

`CLAUDE.md` constraint 4: *"The LLM is conversational scaffolding, not the decision engine."* The
architecture enforces this structurally, not by prompt discipline alone.

- **The LLM is isolated behind an interface.** `@dp/conversation` exposes an `LlmClient` port with a real
  `AnthropicLlmClient` (defaults to a Sonnet-class model, `claude-sonnet-4-6` — `anthropic-client.ts:20`)
  and a `ScriptedLlmClient` fake for deterministic tests.
- **The orchestrator computes the decision from the engine, never parses it from model text.** The
  `TurnResult.decision` field is documented as *"The ENGINE's triage decision — authoritative. … The LLM
  phrases this; it never produces it"* (`orchestrator.ts:29-32`). The orchestrator calls
  `computePreTest` / `decideTriage` from `@dp/scoring` + `@dp/triage` directly (`orchestrator.ts:180-219`),
  and the decision is *"computed here from the engine, NOT parsed from model text"* (`orchestrator.ts:53`).
- **The LLM elicits and phrases, nothing more.** It gathers structured intake via a `submit_intake` tool
  and constrained answers via an `ask_user` tool (dropdown/date/number controls for users who may have
  cognitive difficulty); it then phrases the engine's result strings without changing their clinical
  meaning (`orchestrator.ts:261-268`).
- **`/chat` attaches the engine's decision authoritatively** (`app.ts:1198-1213`): `decision:
  turn.decision` rides along with the phrased `reply`. Tests assert the decision holds even when the model
  says something false.
- **Safety is evaluated every turn *before* intake** (§10), and a stop-category disclosure returns
  reviewed copy verbatim with **no LLM phrasing and no scoring**.

**PHI egress gate.** `/chat` sends chat turns (health data) to the Anthropic sub-processor. In
**production** this is refused on mere key presence: the operator must additionally attest
`LLM_SUBPROCESSOR_APPROVED=1` (BAA / Zero-Data-Retention / EU-routing in place) or the server throws on
boot (`server.ts:41-47`). Outside production the key alone enables it (dev/demo).

---

## 6. Data model and persistence

The schema is owned by `longitudinal-data-model.md`; this section covers only how the architecture
*binds* to it.

### 6.1 Persistence selection (fail-closed)

`buildWiring()` (`server.ts:92-183`) picks the data layer by environment, in priority order:

| Condition | Store | Queue | Notes |
|-----------|-------|-------|-------|
| `DATABASE_URL` set | Postgres (`pg`) + all repos | `PgBossJobQueue` | Production / Supabase. **Does not auto-migrate** — probes for the `participants` table and throws if absent (`server.ts:126-138`). |
| `DP_PGLITE_DIR` set | Embedded **PGlite** + all repos | `InMemoryJobQueue` | Local dev/test; migrations run on boot. Same SQL as Supabase. |
| neither | `InMemoryScreeningStore` | none | Local dev **only**; PHI-unsafe (volatile, **not** behind RLS). |

**Production fails closed** (`server.ts:99-105`): booting in `NODE_ENV=production` without `DATABASE_URL`
throws, because the PGlite and in-memory fallbacks are PHI-unsafe. A missing/typo'd `DATABASE_URL` halts
the boot rather than silently downgrading the data layer.

### 6.2 PHI vs backend-only tables

Two categories of health-relevant data:

- **PHI under RLS** (§7): `participants`, `screening_results`, `sessions`, `task_results`,
  `session_covariates`, `baselines`, `decline_events`, `consent_records`, `chat_transcripts`,
  `speech_samples`, `safety_flags`, `referral_acknowledgements`, and the clinical tables
  `clinic_screenings` / `patients` (`0014`).
- **Backend-only** (structurally unreachable by any client role): `audit_log` (append-only per `0017`,
  no-truncate per `0021`), `calibration_samples` (`0010`), and the org-membership / clinician-PII tables
  (`organizations`, `clinician_org`, `clinician_profiles`). Their primary protection is that **no app
  role is granted any privilege** on them; as of `0025` RLS is additionally enabled on them with **no
  policy (deny-all)** as a structural backstop, so a future accidental grant still returns nothing. They
  are read/written only over the trusted service connection.

Chat transcripts are treated as health data with the same protections (`CLAUDE.md` constraint 10).

---

## 7. The confidentiality firewall (the load-bearing guarantee)

`CLAUDE.md` constraint 1: an employer must be **structurally incapable** of reading any individual's
health data. This is enforced at the **data layer** (`db/migrations/0002_multitenant_firewall.sql`), not
the UI — a UI bug or a new endpoint cannot leak what the database will not return.

### 7.1 The multi-tenant boundary

`tenant = employer` is the top-level boundary above everything in the specs (`0002:19-46`).
`participants.tenant_id` (NOT NULL as of `0003`) ties every person to their employer tenant. An
employer-admin principal's tenancy is carried in its JWT **`tenant_id` claim** (set server-side in
Supabase `app_metadata` via the custom access-token hook), which the firewall's RLS reads as
`app.jwt_tenant()`. (`0002` originally created a `tenant_members` table for this mapping, but nothing was
ever wired to it and it was dropped in `0024` as dead schema.) Clinicians are **cross-tenant**, identified
by a JWT `clinician_id` and gated by consent — not by tenant membership.

### 7.2 Three app roles + defense in depth

Postgres `NOLOGIN` roles `app_employee`, `app_employer`, `app_clinician` (`0002:98-102`). The firewall is
**two independent layers**:

- **(a) Privilege.** The employer role is granted **nothing** on any PHI table — only the aggregate view
  (`0002:126-127`). *A policy bug cannot leak what there is no SELECT privilege to read.*
- **(b) RLS.** Row-level security on every PHI table scopes rows to the owning participant
  (`app.is_owner`) or a consented clinician (`app.clinician_has_consent`) — `0002:134-185`. The
  predicates are `SECURITY DEFINER` and key off the caller's JWT claims (`request.jwt.claims`).

| Role → Postgres role | PHI privilege | RLS scope |
|---|---|---|
| `employee` → `app_employee` | SELECT own health tables | `app.is_owner(id)` (self only) |
| `clinician` → `app_clinician` | SELECT referral tables + clinic tables | `app.clinician_has_consent(...)` / own `clinician_id` |
| `employer_admin` → `app_employer` | **none** | — (no privilege ⇒ no reachable rows) |
| `org_admin` / `service` → **null** | owner/service connection (bypasses RLS) | backend-only; gated in-handler |

`service` is deliberately **excluded from inbound roles** (`auth.ts:12`): it maps to the RLS-bypassing
owner connection, so it must never be constructable from a caller-supplied claim — accepting it inbound
would be a full RLS-bypass primitive.

### 7.3 Enforcing RLS *through* the trusted API

Even though the API connects with a privileged user, every PHI access runs as the caller's role via
`withPrincipal` (`principal-db.ts:18-34`): it opens a transaction, `set local role`s to the principal's
`app_*` role (from the fixed `APP_ROLE` map, never user input), and sets `request.jwt.claims` from the
verified principal. `service`/`org_admin` principals run with no role switch (owner connection) — the
trusted backend path for writes, jobs, and admin over backend-only tables. (RLS is additionally `FORCE`d
on the PHI tables as of `0023`, but that is a no-op under today's `rolbypassrls` service connection; the
operative guarantee is the invariant that every PHI *read* goes through `withPrincipal` as an `app_*`
role, which the firewall tests assert.)

### 7.4 The only employer-visible surface

`tenant_engagement_metrics` (defined in `0002`, rebuilt in `0022`) — a view with `security_invoker = false`
so it runs as its owner and can aggregate PHI the employer role cannot read directly, exposing **only
counts, never rows**. It is:

- **Tenant-scoped** to the caller's own tenant (`where p.tenant_id = app.jwt_tenant()`), and
- **Small-cell suppressed** for k-anonymity: when the tenant's enrolled count is below
  `app.min_aggregate_cell()` the counts are nulled and the row is flagged `suppressed`. `0022` further
  hardened this so the view **always returns exactly one row** for the caller's tenant even at zero
  enrolled — so a 0-participant tenant and a 1-4-participant tenant are indistinguishable (closing an
  existence-leak that let an employer tell "a few people opted into the benefit" from "nobody did"). The
  floor is **synced from `/packages/config`** (`governance.v0_1.json` `MIN_AGGREGATE_CELL`, seeded default
  `5`) into `app.settings` on boot/migrate — a single source of truth. **The floor is a placeholder
  pending privacy/legal sign-off.**

The firewall tests are treated as the most important tests in the codebase; they assert every non-owner
principal is denied on each PHI table and on `audit_log`.

---

## 8. Configuration as the single source of truth (boundary discipline)

`CLAUDE.md` constraint 9: all statistical constants and triage rules live in versioned config
(`/packages/config`), never hardcoded. The engine libraries **read** them; none hardcodes them.

- Typed getters gate access: `getScoringConfig`, `getTriageRulesConfig`, `getDiagnosticTiersConfig`,
  `getGovernanceConfig`, `getCognitiveTasksConfig`, `getInstrumentsConfig`, `getMonitoringConfig`,
  `getDetectionConfig` (Python side), `getSafetyConfig`, `getCrisisResourcesConfig`, `getConsentCopy`.
- The **cheap-vs-expensive** diagnostic distinction (`CLAUDE.md` constraint 3) is encoded in
  `diagnostic-tiers.v0_1.json`, not buried in a prompt — cheap first-line care (bloodwork, a baseline
  cognitive screen, primary care) is always encouraged; only expensive/escalatable diagnostics (MRI/PET,
  lumbar puncture, full neuropsych batteries, specialist referrals) are candidates for "not yet / monitor
  first" in low-risk users.
- **Every config is marked `PLACEHOLDER pending calibration/clinical/legal review`** in its own metadata.
  A **sign-off gate** (`server.ts:187-197`) warns on any unsigned config on boot and — when
  `CONFIG_ENFORCE_SIGNOFF=1` in production — refuses to boot. Approvals are recorded in the `signoffs`
  config (all placeholder today).
- The **calibration loop is first-class but shadow-only**: `fitCalibration()` turns labeled outcomes into
  candidate LRs, but the output is a shadow candidate that is **never auto-applied** — it always awaits
  sign-off before replacing a placeholder.

---

## 9. Authentication and the request principal

`auth.ts` verifies real Supabase JWTs using only `node:crypto` (no dependency) and is **fail-closed**.
`resolveVerifier` (`auth.ts:316-350`) selects the strategy from the environment, preferring asymmetric
keys:

| Priority | Condition | Verifier |
|----------|-----------|----------|
| 1 | `SUPABASE_JWKS_URI` or `SUPABASE_URL` set | `supabaseJwksVerifier` — fetch JWKS, resolve by `kid`, verify RSA/ECDSA; `JwksKeyStore` handles key rotation (rate-limited refetch) + caching |
| 2 | else `SUPABASE_JWT_SECRET` set | `supabaseJwtVerifier` — HS256 against the legacy project secret |
| 3 | else | **dev shim** (unsigned `x-dp-claims`) **only if** no `DATABASE_URL` **and** not production **and** `DP_ALLOW_DEV_SHIM=1`; otherwise **throws on boot** |

The dev shim is gated on **three independent conditions**, none a single ambient string (`auth.ts:328-340`)
— because the firewall's RLS trusts the claims this produces, a forgeable shim reaching real data would
defeat it entirely. Standard-claim validation (`claimsValid`) requires a numeric `exp`, honors `nbf` and
`aud`, and allows a 60 s clock skew. Both verifiers reject algorithm-confusion attacks (HS256↔asymmetric,
`alg:"none"`).

`principalFromClaims` (`auth.ts:26-49`) maps the **product** role from a custom **`app_role`** claim
(falling back to `role` for the dev shim / non-Supabase issuers), and carries the claims forward as the
string map that becomes Postgres `request.jwt.claims`. The claim hook that injects `app_role` /
`tenant_id` / `clinician_id` from server-controlled `app_metadata` is `db/supabase/custom_access_token_hook.sql`.

`buildApp` resolves the verifier **once** at boot (`app.ts:450`) and optionally wraps it to require an
MFA-verified token (`aal:"aal2"`) for PHI roles when `REQUIRE_MFA=1` (`app.ts:454-461`).

---

## 10. Client surfaces, safety, and the second product line

### 10.1 Client surfaces (dependency-free static PWAs)

All clients are dependency-free static apps served same-origin by the API. Each does real Supabase
email/password login in LIVE mode (server has `SUPABASE_URL` + `SUPABASE_ANON_KEY`) and falls back to its
`x-dp-claims` dev shim in DEV mode. **The product role comes from the token's `app_role` claim, not the
client** — the same login form serves every role, and an employee token simply 401s on `/tenant/metrics`
or `/clinician/referrals`.

| Surface | Path | Role | Reads |
|---------|------|------|-------|
| Employee chat (the front door) | `/app` | employee | `POST /chat`, `/me/*` |
| Employer dashboard | `/employer` | employer_admin | `GET /tenant/metrics` **only** (aggregate) |
| Clinician portal | `/clinician-app` | clinician | `GET /clinician/referrals` (consented only) |
| Clinic (hospital) console | `apps/clinic` | clinician / org_admin | `/clinic/*` |
| Patient screening link | `apps/screen` | token-gated (no login) | one-time questionnaire link |
| Demo hub | `/demo` | — | landing page + eval report (design verification only) |

### 10.2 The safety-interrupt layer

`@dp/safety` runs **every turn before intake**, sensitivity-first, deliberately **not** sharing
calibration with the specificity-first screening engine. A **deterministic regex floor** fires regardless
of the LLM (the most severe category never depends on the model); an optional **LLM contextual arm**
(grounded — a flag whose evidence isn't a verbatim span of the user's message is dropped) catches
paraphrases the floor misses. Stop-categories return reviewed crisis copy verbatim + localized resources;
flags persist to the firewalled `safety_flags` table and surface to the consented clinician. **All copy,
patterns, and resources are release blockers pending clinician + crisis-specialist sign-off.**

### 10.3 The clinical product line (a second tenant type)

Alongside the employer benefit, the codebase implements a **clinical/hospital** product (`org_admin`
role; `organizations` + `clinician_org` + MRN identity; `clinic_screenings` and `patients`): a clinician
registers a patient, the patient completes a token-gated questionnaire with no login, and the
engine-scored result lands on the clinician's dashboard (`0012`, `0013`, `0015`). It runs on the **same
deterministic engine and the same firewall discipline**: migration `0014` brought `clinic_screenings` and
`patients` under RLS (clinician sees only their own rows; employer/employee get zero privilege), replacing
an earlier app-layer-only `where clinician_id = …` guard — exactly the failure mode the firewall exists to
prevent. Reads run as the clinician via `withPrincipal`; writes stay on the trusted service connection
under the SELECT-only grant model used everywhere.

---

## 11. Deployment topology and the environment matrix

A single-VPS-friendly topology: one Node process, one Python process, one Postgres (Supabase in
production, doubling as the pg-boss broker).

| Concern | Env var(s) | Behavior |
|---------|-----------|----------|
| Data layer | `DATABASE_URL` (else `DP_PGLITE_DIR`, else in-memory) | Fail-closed in production (§6.1); use the direct/session pooler (5432), not `:6543` |
| DB TLS | `DATABASE_SSL` (default on), `PGSSL_CA`, `PGSSL_STRICT` | Encrypted by default; chain verification opt-in |
| Auth | `SUPABASE_URL`/`SUPABASE_JWKS_URI`, `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_AUD`, `DP_ALLOW_DEV_SHIM`, `REQUIRE_MFA` | §9 |
| LLM | `ANTHROPIC_API_KEY`, `LLM_SUBPROCESSOR_APPROVED` | `/chat` enabled only when key present; prod egress gated on the attestation (§5) |
| Analytics | `ANALYTICS_URL` | HTTP base for the FastAPI service (logged on boot) |
| Fast-track clinician | `FAST_TRACK_CLINICIAN_ID` | The single configured "Delonia" clinician; the server owns the id |
| Governance / sign-off | `CONFIG_ENFORCE_SIGNOFF` | Refuse boot on unsigned config in prod |
| Hardening | `rateLimit`, `hsts`/`DISABLE_HSTS`, `logger`/`DISABLE_HTTP_LOG` | Per-instance limiter, security headers/CSP, redacted request logging |

**Migrations do not run on the `DATABASE_URL` path.** Run `npm run db:migrate -w @dp/api` before first
boot; it applies `db/migrations`, grants the app roles to the API's DB user (so `withPrincipal`'s
`set role` works), and syncs the k-anon floor into `app.settings`.

---

## 12. What this architecture deliberately is not

For the skeptical reviewer — the honest boundaries:

- **Not a diagnostic device.** Screening/triage only; the router never delivers a verdict and never
  concludes "you don't need to be seen". Result strings are reused verbatim from
  `intake-questions-and-copy.md`.
- **No trained model in the live path.** The engine is a deterministic Bayesian calculator with
  literature-seeded **placeholder** constants; the only classifier (speech) is an explicit
  `validated:false` prototype, down-weighted, not wired into the primary tier decision. The evaluation
  harnesses (`@dp/eval`, `eval_longitudinal.py`) are **design verification / face validity only** — a
  real success rate is structurally impossible without labeled clinical outcomes through the (built but
  shadow-only) calibration loop.
- **No imaging or EEG.** The platform never ingests or analyzes FDG-PET / MRI / CT / EEG. Those are the
  *expensive, defer-for-low-risk* confirmatory tools the funnel routes to — recommended, never processed.
- **Async queue wrapping is partial.** Decline detection logic is complete and worker-wired, but the
  analytics FastAPI surface is still called synchronously in places; full pg-boss wrapping is a later step
  (`main.py:1-8`).
- **Everything statistical is pre-calibration.** Every LR, cutoff, reliability coefficient, and the
  k-anonymity floor is a placeholder pending calibration **and** clinical/legal sign-off. The sign-off and
  calibration gates exist precisely so those placeholders cannot be silently trusted in production.
