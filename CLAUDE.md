# Project Brief v2 — Brain-Health Benefit Platform with Conversational Triage

> Supersedes v1. Read this, then read the five specs in `/docs` before writing any code.
> Works as the kickoff prompt and as a persistent `CLAUDE.md`.

## What we're building

A multi-tenant **B2B brain-health benefit platform** sold per-seat to employers, the way on-demand
therapy benefits (Lyra, Spring Health) are sold. Employees opt in voluntarily; the platform helps
people track cognitive wellness over time, and a **conversational triage front door** routes them to
the right next step.

The triage layer's job is **appropriate routing and avoided over-testing** — sparing the low-risk
worried-well from premature, expensive diagnostics (MRI/PET, lumbar puncture, specialist referrals)
while fast-tracking the genuinely concerning to care. The cost savings come from avoiding
*unnecessary escalation*, never from withholding *necessary* evaluation.

It is **not a diagnostic tool** and **not a care-avoidance tool**. It is screening, monitoring, and
triage that always routes decisions to a human clinician.

## Source of truth

Five specs in `/docs` define the underlying system. Read them first; do not reinvent what they cover:

- `system-architecture.md` — service boundaries, sync/async split, repo structure, data flow
- `intake-scoring-spec.md` — Bayesian pre-test probability + likelihood-ratio update + routing tiers
- `longitudinal-data-model.md` — Postgres schema, baseline, RCI/slope decline detection
- `intake-questions-and-copy.md` — intake questions and the safety-reviewed result strings
- `phase0-signal-validation.md` — the speech-feature validation prototype (gated on dataset access)

When this brief and a spec conflict, ask — don't silently pick one.

## Hard constraints (non-negotiable)

1. **The confidentiality firewall is the highest priority in the system.** An employer tenant must be
   *structurally incapable* of accessing any individual employee's health data — chat transcripts,
   intake answers, scores, results, anything. Employers see only aggregate, de-identified engagement
   metrics. Enforce at the **data layer** (Postgres RLS + role separation), not the UI. This is a legal
   requirement (ADA voluntary-wellness confidentiality; EU GDPR special-category data). Write the RLS
   policies and tests *before* building features on the schema.

2. **The triage bot is a router, never a gatekeeper.** It must never deliver a diagnostic verdict and
   must never conclude "you don't need to be seen." Every path either reassures-and-monitors or routes
   toward a human clinician. At decision points, a human is in the loop — the bot hands off, it does
   not adjudicate.

3. **Never discourage cheap, high-value first-line care.** Basic bloodwork, a baseline cognitive
   screen, and a primary-care conversation are exactly what catches the *reversible, treatable* causes
   of cognitive symptoms (B12 deficiency, thyroid problems, depression, medication effects, sleep
   apnea, normal-pressure hydrocephalus). The bot must *encourage* these for anyone with genuine
   signal. Only *expensive, escalatable* diagnostics (MRI/PET, lumbar puncture, full neuropsych
   batteries, specialist referrals) are candidates for responsible deferral in low-risk users — and
   that deferral is "not yet / monitor first," never "don't get evaluated." Encode this cheap-vs-
   expensive distinction in config (see Conventions), not in prose buried in a prompt.

4. **The LLM is conversational scaffolding, not the decision engine.** The bot elicits structured
   intake through natural conversation and explains results in plain language — but the **deterministic,
   config-driven scoring engine** (`intake-scoring-spec.md`) computes the tier, not the LLM. The LLM
   never classifies, never sets the risk tier, never invents medical advice. This separation is what
   makes the system auditable and safe. Treat LLM output as untrusted for any decision.

5. **No diagnostic language, anywhere.** Screening/triage only. Reuse the exact result strings from
   `intake-questions-and-copy.md` — do not write new ones. The bot phrases them conversationally but
   does not change their meaning. Tier 0 must not read as "you're fine"; the top tier must not read as
   a diagnosis or emergency.

6. **Voluntary and wellness-framed.** Reasonably designed to promote health. No coercion, no penalties
   for non-participation, no employer visibility into who participates.

7. **Two-layer product.** (a) A *universal* brain-health layer for everyone who opts in: personal
   baseline + longitudinal tracking + modifiable-risk-factor coaching. (b) A *gated* dementia-screening
   layer that activates only for the higher-prevalence subset (older, family history, genuine concern)
   via the intake gating in `intake-scoring-spec.md`. Do not screen the whole working-age population for
   dementia — base rates make it almost all false positives, and it's legally exposed.

8. **Within-person, not single-snapshot.** The longitudinal model (compare a person to their own
   baseline) is the core for the broad population; it sidesteps the base-rate problem. Never issue
   cross-sectional verdicts to the general population.

9. **All statistical constants and triage rules live in versioned config** (`/packages/config`), never
   hardcoded. Intake multipliers, test LRs, reliability coefficients, slopes, thresholds, and the
   diagnostic cost/value tiers — all placeholders pending calibration and clinical review. Comment as
   such. The calibration loop is first-class.

10. **Health-data governance from day one.** Encryption at rest/in transit, RLS, audit log for every
    consent grant and clinician handoff, consent records as first-class data, GDPR + HIPAA posture.
    Chat transcripts are health data — same protections.

## The conversational triage layer

A conversational skin over the intake-scoring-and-routing engine — not a new decision system. Flow:

```
1. User chats naturally about a memory/thinking concern.
2. LLM elicits the structured intake items + gates (intake-questions-and-copy.md) through
   conversation, and administers / links to the cognitive tasks. (LLM = I/O only.)
3. Structured data → Node API → deterministic Bayesian scoring engine → tier. (Engine decides.)
4. Engine returns tier → LLM presents the matching safety-reviewed result string in plain,
   conversational language, and routes:
      Tier 0  → reassure + baseline + brain-health guidance + enroll in monitoring
                (this is the visit-reduction win: worried-well safely reassured, not sent for a scan)
      Tier 1-2 → "bring this to your primary-care doctor; basic bloodwork is the sensible first step"
                (cheap first-line, NOT expensive imaging)
      Tier 3  → "this warrants prompt clinical evaluation" → fast-track to clinician (Delonia)
5. Gate triggers (sudden onset, etc.) → divert immediately per the spec, regardless of tier.
```

What the bot must never do: set the tier itself, output a diagnosis, tell a user with real signal to
skip first-line workup, or end at "you don't need care." When unsure, it escalates to a human.

Extra care because some users may have cognitive impairment: don't assume comprehension, allow
repetition, keep the bot's role as router-to-a-human rather than the endpoint that interprets a scary
result. The clinician stays in the loop at decision points.

## Stack

- **Multi-tenant**, tenant = employer (top-level boundary above everything in the specs).
- **Conversational layer** — LLM via the Anthropic API (Sonnet-class for latency/cost), sits in front
  of the Node API. Stateless re: decisions; all decisions come from the engine.
- **Node API** — auth, consent, sync intake Bayesian scoring, routing, clinician-handoff orchestration.
- **Python / FastAPI analytics** — async workers for feature extraction and decline detection.
- **Supabase / Postgres** — data, versioned config, RLS, audit.
- **Job queue** — `pg-boss` (Postgres-backed).
- **Three client surfaces, three roles:** employee (React Native / Expo + PWA; the bot is the front
  door here), employer admin (web; aggregate de-identified metrics ONLY), clinician (web; consented
  referrals).

Follow the repo structure in `system-architecture.md`.

## Build phasing — do NOT build everything at once

- **Phase 0** (`/services/analytics/features`): validate speech-feature signal against ADReSS. Blocked
  on DementiaBank access — scaffold structure and extractors, flag that train/eval waits on the
  dataset. Don't fake data to "pass" it.
- **Phase 1**: multi-tenant schema + firewall → deterministic scoring engine → conversational triage
  layer on top of it → employee client → employer aggregate dashboard. The engine and firewall are
  prerequisites for the bot; build them first.
- **Phase 2** (later, do not start now): calibration loop, then any regulated-device path.

Do not build the regulated medical-device path, EHR/FHIR integration, or Phase 2 work yet.

**No medical imaging or EEG analysis** (FDG-PET, MRI/CT, EEG). These require clinical infrastructure we
don't have, fall outside the confidentiality firewall, and are the **downstream confirmatory tools our funnel
routes to** (the "expensive / defer-for-low-risk" tier in `diagnostic_tiers`) — not part of this product. We
recommend and route to them; we never ingest or analyze imaging/EEG.

## Conventions

- `/packages/config` is the single source of truth for constants and triage rules; nothing hardcodes them.
- The deterministic engine, not the LLM, owns every risk/routing decision. Keep them in separate
  modules with a typed contract between them.
- Treat the firewall tests as the most important tests in the codebase.
- Reuse copy from `intake-questions-and-copy.md` verbatim for user-facing result meaning; the bot may
  rephrase tone but not change clinical content.
- Ask before expanding scope, adding dependencies, or making a design choice the specs don't cover.
- Surface anything needing legal/clinical sign-off — new health-data flows, new result wording, the
  diagnostic-tier list, any employer-facing data — rather than deciding it yourself.

---

## Current state vs this brief (session handoff)

Built in prior sessions (Phase 1 core + Phase 0 scaffold), all tested:
- **Confidentiality firewall (constraint 1)** — `db/migrations/0002_multitenant_firewall.sql`:
  `tenants` boundary, `participants.tenant_id` (NOT NULL as of 0003), three app roles with defense in
  depth (employer role has zero privilege on PHI tables + RLS on all of them), employer-only
  `tenant_engagement_metrics` aggregate view (tenant-scoped, k-anonymity floor from
  `/packages/config` via `app.settings`). Firewall tests now also cover **chat_transcripts**.
- **Deterministic scoring engine (constraints 4, 5, 8)** — `services/api/scoring` (gates → Bayesian
  pre/post-test → tier), `services/api/routing` (tier → result strings verbatim from copy spec). Pure,
  config-driven, separate from any future LLM. This is the engine the bot will call but never replace.
- **Runtime principal/role mapping** — `@dp/db.withPrincipal` + `services/api/server/auth.ts` map a
  verified JWT to an app role per request, so RLS is enforced through the API too. `auth.ts`
  **verifies real Supabase JWTs** using only `node:crypto` (no dependency), supporting BOTH signing modes:
  - **Asymmetric (current Supabase default)** — `supabaseJwksVerifier`: fetches the project JWKS, resolves
    the key by `kid`, verifies RSA/ECDSA (`verifyAsymmetricJwt`), and `JwksKeyStore` handles **key rotation**
    (refetch on unknown kid, rate-limited) + caching. Async.
  - **Legacy HS256 (project JWT secret)** — `supabaseJwtVerifier` / `verifyHs256Jwt`. Sync.
  - `resolveVerifier` is **fail-closed** and prefers asymmetric: JWKS when `SUPABASE_JWKS_URI`/`SUPABASE_URL`
    is set, else HS256 when `SUPABASE_JWT_SECRET` is set, else **throws on boot in production**, else (non-prod)
    the unsigned `x-dp-claims` dev shim (warned once). `buildApp` resolves once and `await`s the (possibly
    async) verifier; accepts an `authVerifier` injection for tests. Covered by `test/auth.test.ts` (22 tests:
    forged-secret, tampered-payload, expired, aud-mismatch, **alg-confusion both directions** — HS256→JWKS and
    asymmetric→HS256, **key rotation**, JWKS caching, shim-not-honoured, prod-refusal). Env vars:
    `SUPABASE_URL` or `SUPABASE_JWKS_URI`, `SUPABASE_JWT_SECRET`, `SUPABASE_JWT_AUD` (default `authenticated`).
- **Persistence + monitoring + async detection** — `@dp/db` repos + `pg-boss` queue abstraction;
  `services/analytics` decline detection; Phase 0 harness quarantined as a mock pipeline self-test.
- **Config (constraint 9)** — scoring, detection, governance, `diagnostic_tiers`, and **`triage_rules`**
  configs, all marked as placeholders pending calibration/clinical review.
- **Deterministic triage contract (constraints 2-4)** — `services/api/triage` `decideTriage()` composes
  tier+gate+mood → a typed `TriageDecision` (action, cheap-encourage / expensive-defer lists, route/monitor,
  result strings verbatim). Config-driven, LLM-free; the API attaches it to gate + scored responses.
- **Conversational triage front door (constraints 2-5)** — `services/api/conversation`: the LLM is I/O only
  behind an `LlmClient` interface (real `AnthropicLlmClient` on **Sonnet 4.6** per the brief; `ScriptedLlmClient`
  fake for tests). It elicits structured intake via a `submit_intake` tool and phrases results; the
  deterministic engine computes the tier and the `TriageDecision`. The returned decision is the engine's,
  not parsed from model text — tested to hold even when the model says something false. Exposed as `POST /chat`
  (enabled when `ANTHROPIC_API_KEY` is set).
- **Structured inputs** (`ask_user` tool, `ask-user-tool.ts`): for constrained questions (age/education →
  number, dates → date, yes-no/multiple-choice/sex → select) the LLM calls `ask_user`; the orchestrator returns
  `turn.inputSpec` and the employee PWA renders a dropdown / date / number control instead of free text (better
  for users with cognitive difficulty). Open questions stay plain text.
- **Plain-language style**: the system prompt mandates short sentences, minimal jargon, and **no dashes**; the
  PWA also strips em/en dashes from displayed copy as a guaranteed cosmetic backstop.
- **One-time demographic profile** (UX: shorten the Q&A): stable facts (date of birth, sex, years of
  education) are captured ONCE and reused — `participants.date_of_birth`/`sex` (migration 0011),
  `ProfileStore`/`PgProfileRepo`, `GET`/`POST /me/profile`. The employee PWA shows a small profile form on
  first run when incomplete (silently skipped where the endpoint isn't available, e.g. in-memory mode). `/chat`
  loads it, derives the age band deterministically (`ageBandFromDob`, NOT the LLM), and passes it to the
  orchestrator, which appends an "already on file, do not re-ask" preamble to the prompt AND merges the
  demographics into the submitted intake (profile is authoritative). The symptom/concern questions stay
  conversational (they're the signal + the language sample); only the stable demographics moved out. No name
  collected (decided: stay anonymous).
- **Fixed (live-test bug)**: the result card rendered `encourage`/`deferForNow` as `[object Object]` — it now
  renders each procedure's `.label`.

### Cognitive task — deterministic scoring (live-test findings; partial — UI still to build)
A live test exposed that the LLM was *improvising and scoring* the thinking task: a 1-of-3 word recall was
glossed as fine and the result came back falsely reassuring (Brief constraint-4 violation). Fixes so far:
- **Deterministic scoring** in `@dp/scoring` (`scoreWordRecall`, `isRecallPositive`, `recallForm`) + config
  `cognitive-tasks.v0_1.json` (parallel word-recall forms, sensitive cutoff `positive_if_recalled_at_most:1`,
  serial-7s spec). The ENGINE scores recall now, not the LLM. Tested incl. the exact v1 case ("fruit table
  panty" → 1/3 → positive). **Placeholder content/cutoffs pending clinical review.**
- **Prompt fixes**: the bot must NOT ask suicide/self-harm or any risk-assessment questions (Safety-Interrupt
  §6 — it asks mood only in general terms; the safety layer handles disclosures), and must NOT judge/score/
  praise thinking-task answers (it relays raw answers; the engine scores).

**Controlled cognitive task — BUILT.** Replaces the LLM-improvised/scored task:
- **Engine-scored endpoint** `POST /sessions/:id/cognitive`: client submits RAW answers, the engine scores
  recall (`scoreWordRecall`/`isRecallPositive`) + serial (`scoreSerialSevens`) and drives the two-stage result
  via the shared `finalizeTestResult` helper (also used by `/result`). The LLM no longer decides `testPositive`.
- **Handoff**: when intake completes, the orchestrator returns `intake` on the `pre_test` turn; `/chat` persists
  a screening session and returns a `cognitiveTask` spec (words + serial). The employee PWA launches a
  controlled widget: shows the 3 words **transiently then hides them**, runs **timed serial-7s** (typed), then
  free recall — and posts raw answers to the endpoint. Confirmatory stage = a second form, same flow.
- Tested over the REST flow: 1/3 recall on a high-risk profile → `needs_confirmation` (escalates, not Tier 0);
  positive confirmatory → Tier 3; 3/3 → Tier 0; serial scored. Cutoffs/word-lists are PLACEHOLDERS pending review.

STILL TO BUILD / flagged: **voice** for the serial task (kept typed-but-timed for now, per decision —
Web Speech API is the documented next step + feeds §3 speech); the cognitive `test` content still defaults to a
generic mini_cog word-recall (no clock-draw in text); serial is scored but **not yet folded into the tier**
(combining cutoffs uncalibrated) — it's captured + returned as supplementary.

NOT built (correctly deferred): the conversational/LLM triage layer (constraints 2-4 wording, the bot
flow), clients, calibration loop, device path. The brief's Phase-1 order is firewall+engine FIRST
(done), bot on top LATER.

NEEDS SIGN-OFF before relying on it (per Conventions):
- `diagnostic_tiers` cheap-vs-expensive list — encoded from the brief's own examples as a PLACEHOLDER;
  requires clinical review.
- `auth.ts` verifies both asymmetric (JWKS) and HS256 Supabase JWTs. **Auth wiring DONE:** `principalFromClaims`
  reads the product role from a custom **`app_role`** claim (falling back to `role` for the dev shim), so a real
  Supabase Auth token (`role:"authenticated"` + `app_role`/`tenant_id`/`clinician_id`) authenticates. The hook
  that injects those claims is `db/supabase/custom_access_token_hook.sql` (Supabase-only; reads server-controlled
  `app_metadata`; enable in Dashboard → Authentication → Hooks). Tested (app_role wins over role, dev-shim
  fallback, raw-Supabase-token rejected without the hook, realistic token through JWKS).

### Supabase / hosted-Postgres deployment (migration runner built)
- **`npm run db:migrate -w @dp/api`** (`services/api/server/src/migrate-cli.ts`) applies all `db/migrations`
  against `DATABASE_URL`, then `grant app_employee, app_employer, app_clinician to current_user` (so
  `withPrincipal`'s `set role` works — the step everyone misses), then syncs the k-anon floor into
  `app.settings`. Idempotent. Run it BEFORE first boot — the `DATABASE_URL` boot path does NOT auto-migrate
  (only the PGlite dev path does). Smoke-tested end-to-end on PGlite.
- **Connection caveat:** use the DIRECT or SESSION-pooler connection (port 5432), NOT the transaction pooler
  (`:6543`) — pg-boss needs `LISTEN/NOTIFY` + advisory locks, and DDL needs multi-statement. `DATABASE_SSL`
  defaults on. `db/policies/rls.sql` is a no-op (firewall lives in migration 0002).

### Chat transcripts + employee client (built)
- A person is **one participant**: chat (`PgChatRepo.ensureParticipant`) and intake (`PgScreeningStore.create`)
  both upsert by `auth_user_id` (migration 0005 unique index). `POST /chat` persists turns to
  `chat_transcripts` (health data, firewall-protected) under that participant.
- **All three client PWAs do real Supabase login** (dependency-free; each has its own `auth.js`):
  employee chat (`/app`), employer dashboard (`/employer`), clinician portal (`/clinician-app`). Each
  fetches `GET /config` (public Supabase URL + anon key) and, in LIVE mode, does email/password sign-in
  against the Supabase Auth REST API (no supabase-js), stores + refreshes the access token, and sends it as
  `Authorization: Bearer` via an `api()` helper that returns to the login screen on 401/expiry. In DEV mode
  (server has no `SUPABASE_URL`/`SUPABASE_ANON_KEY`) each falls back to its `x-dp-claims` dev shim so local
  dev still works. The product role for each surface comes from the token's `app_role` claim (set in
  app_metadata via the hook), NOT the client — so the same login form serves every role; an employee token
  simply 401s on `/tenant/metrics` or `/clinician/referrals`. Server needs env `SUPABASE_URL` +
  `SUPABASE_ANON_KEY`. (`auth.js` is duplicated per app — they're independent static apps; keep the three in
  sync if you change the flow.)

### Spec Amendments v3 (built — deterministic core; all numbers placeholders pending calibration/sign-off)
- **§1 two-cutoff three-zone routing** (`routeZone`/`zoneToTier`): RULE_OUT_CUT / RULE_IN_CUT in config;
  `PostTestResult` carries `zone` (primary) + `tier` (derived, for result strings).
- **§2 independent-signal fusion** (`computePostTest` fuses cognitive × optional informant × optional speech,
  capped by FUSION_MULTIPLIER_CAP). OFF by default (cognitive only) — back-compatible.
- **§4 speech as a longitudinal stream**: `speech_samples` table (migration 0006, firewalled) + `speech`
  added to detection composite weights (down-weighted 0.5).
- **§5 disclosure-design review metadata** + provisional zone→string mapping in the strings file.
- **§6 specificity-first calibration note** + missed-case-rate requirement in config.

OPEN DECISIONS for sign-off (surfaced, NOT silently decided):
1. **Informant double-count** — informant concern is already in the pre-test prior (`inf_concern`), so §2's
   `lr_informant` would double-count it; it's OFF by default. Resolve before enabling.
2. **Zone→disclosure-string mapping** — provisional rule_out→Tier0, monitor→Tier1, rule_in→Tier3. §5 makes
   this a clinician + lived-experience review gate; whether upper-monitor routes to a clinician is open.
3. **Calibration** — both cutoffs + all fusion/speech LRs are placeholders; re-derive on real outcomes
   (specificity-first; report missed-case rate).

### §3 passive-speech capture (TRANSCRIPT path built) + employer dashboard
- **§3 consent-gated speech capture**: Python `app/speech.py` runs the Phase 0 LINGUISTIC extractor over
  the conversation transcript → a placeholder, down-weighted classifier → `LR_speech` (`POST /speech/analyze`,
  consent-gated). Node `POST /me/consent` records the `passive_speech` opt-in; `POST /me/speech-analysis`
  (consent-gated, 403 otherwise) analyzes the persisted transcript and writes a `speech_samples` row. The
  latest consented signal **fuses into `/result`** (§2) — tested: a positive speech signal lifts a
  cognitive-negative case from rule_out (Tier 0) into monitor (Tier 1).
- **Employer dashboard** (`apps/employer-web`, dependency-free, served at `/employer`): reads ONLY
  `/tenant/metrics`; renders aggregates or a k-anonymity suppression message. Firewall guarantee is at the
  DB layer, not the UI.

### Clinician portal (third client surface — built)
- **`GET /clinician/referrals`** (clinician role, requires `clinician_id` claim): returns the clinician's
  **consented referrals ONLY**. Scoping is the firewall's RLS (`app.clinician_has_consent` / a
  `consent_records` row with `scope='clinician_share'`, unrevoked, whose `recipient` = the JWT's
  `clinician_id`) — nothing is visible without an explicit, unrevoked consent naming *that* clinician.
  Returns each consented participant's latest screening (tier/post-test prob/status) + open decline-signal
  count. Tested over PGlite: visible only after consent, recipient-scoped (clinician B sees nothing),
  disappears on revoke, non-clinician roles 401, missing `clinician_id` 401.
- **Clinician web client** (`apps/clinician-web`, dependency-free, served at `/clinician-app`): renders the
  referral list with ROUTING-prompt labels (tier→"reassure & monitor"/"primary-care first-line"/"prompt
  clinical evaluation"), never diagnostic language. Reads only `/clinician/referrals`.
- **Acknowledge / handoff loop**: `POST /clinician/referrals/:participantId/acknowledge` — clinician confirms
  they've reviewed a CONSENTED referral (visibility re-checked under RLS first → 404 otherwise, no probing).
  Records it in `referral_acknowledgements` (migration 0007, firewalled: clinician sees only acks for
  participants consented to them; employee sees own; employer none), marks open `decline_events` acknowledged,
  and writes a `clinician_delivery` audit event. The portal query LEFT JOINs the latest ack → shows
  acknowledged state; the web client shows an "Acknowledge" button → "Acknowledged <date>".
### Consent-grant flow + audit log (built)
- **Single-clinician model** (decided with user): the platform has ONE configured fast-track clinician
  (the brief's "Delonia"). The SERVER owns that id (`buildApp({fastTrackClinicianId})`, from env
  `FAST_TRACK_CLINICIAN_ID`) so an employee can't target an arbitrary clinician.
- **Clinician-share consent** (the per-event handoff the scored result only *offers*): `POST
  /me/consent/clinician-share` (no body — grants to the configured clinician; 503 if none configured)
  records a `clinician_share` consent; `POST /me/consent/clinician-share/revoke` revokes it; `GET
  /me/consents` lists the employee's own consents. Tested **end-to-end against the clinician portal**: a
  grant makes the participant visible to that clinician (and ONLY them), revoke hides them again.
- **Versioned consent wording** — consent copy lives in `/packages/config` (`consent-copy.v0_1.json`,
  `getConsentCopy()`), a **PLACEHOLDER pending legal sign-off**. Each consent record stores the exact text
  **and its version** (`consent_records.consent_version`, migration 0008); `/me/consents` and the grant
  response return `consentVersion`. Bump the version when wording changes — never edit a shipped version in
  place — so a person's record always reflects what they actually agreed to.
- **Employee PWA affordance** — when a decision routes to a clinician, the chat client OFFERS a
  "Share with the care team" / "Withdraw sharing" control (reflects `/me/consents` on render).
- **Audit log (constraint 10)** — `AuditStore` / `PgAuditRepo` writes `audit_log` via the trusted service
  connection. Every consent grant/revoke is audited (`consent_grant`/`consent_revoke`), including the
  passive_speech grant. `audit_log` has **no app-role grant** → structurally backend-only; the firewall
  tests now assert every principal (employee/employer/clinician) is denied SELECT on it.

### Accuracy-maximization additions (built; placeholders pending calibration + clinical/licensing review)
Informed by the online-screening literature (e.g. the DRA: AUC ~0.75 from fusing risk factors + memory test +
informant report). Accuracy comes from STACKING independent signals + two-stage + within-person change, all
calibrated on labeled outcomes — not from one better test.
- **Real, freely-usable instruments (canonical wording)** — PoC stage: ask the questions a real screen asks,
  scored to published cutoffs, LRs LITERATURE-SEEDED placeholders (approx pooled sens/spec in each config
  `_evidence`). `instruments.v0_1.json` holds AD8, IQCODE, FAQ, PHQ-2, PHQ-9, GPCOG (real items + instructions);
  `@dp/scoring` has a generic `scoreInstrument` + named wrappers (`scoreAD8`/`scoreFAQ`/`scoreIQCODE`/`scorePHQ2`/
  `scorePHQ9`/`scoreGPCOG`) returning score + positive + lr (+ PHQ-9 severity + self-harm flag). Exposed via
  **`GET /instruments`** (content only — cutoffs/LRs stay server-side) and **`POST /instruments/:name/score`**
  (stateless calculator). **NOT auto-fused** (informant/functional overlap the prior; mood is a gate) — one-line
  change once resolved. PHQ-9 item 9 (self-harm) is scored but **never bot-asked** (safety layer owns it).
  Licensing/sign-off still required before production.
- **Live cognitive task = Mini-Cog** (canonical 6 word lists in `cognitive-tasks.word_recall`): 3-word recall +
  `scoreMiniCog` composite (recall 0-3 + clock; the timed serial-7s substitutes for the clock component, flagged —
  no drawing UI). `/sessions/:id/cognitive` computes the Mini-Cog composite when `recalledWords` + `serial` are
  given. The **associative object-binding** paradigm (`scoreAssociativeRecall`/`associativeForm` +
  `associative_recall` config; `recalledAssociates`) remains in the engine + tested as a more-AD-specific
  alternative, just not the live default.
- **Signal trace** (`explainScreening`/`explainMultiplier` in `@dp/scoring`): a plain, non-diagnostic account of
  HOW each answer moved the likelihood — age-group baseline → each risk-factor multiplier → pre-test % → each
  fused test-signal LR → post-test % + zone. Rides along on scored results, every `/cognitive` outcome, and
  **`GET /sessions/:id/trace`**; the employee PWA renders it as a "How we read your answers" panel. This is the
  "proof it tracks the person's data" surface.
- **Calibration dataset (the loop, first-class)**: `CalibrationSample`/`CalibrationStore` + `calibration_samples`
  (migration 0010, backend-only like audit_log) + `PgCalibrationRepo` (load) + `fitCalibration()` (the fitter):
  labeled per-signal outcome → reference dx, fitted to empirical prior + per-signal LRs (Haldane-Anscombe
  corrected), output a SHADOW candidate pending sign-off — never auto-applied. Warns on enriched prevalence
  (don't use as deployment prior), sparse cells, small N. This is what turns every placeholder into a measured
  number; feed it NACC/ADNI/OASIS (mapped) or the platform's own prospective consented outcomes.

**Acoustic arm + classifier — now testable prototypes (no data needed).** The dataset-blocked pieces were
turned into transparent, down-weighted, `validated:false` prototypes that run + test today:
- **Swappable classifier** (`services/analytics/app/classifier.py`): `SpeechClassifier` Protocol +
  `PlaceholderSpeechClassifier`. A trained model drops in via the protocol with NO change to `analyze_speech`
  or the fusion plumbing; the model's own `validated` flag is honoured.
- **Acoustic arm**: `analyze_speech(..., acoustic_features=...)` folds pre-extracted acoustic features into the
  SAME single speech signal (one modality → one §2 LR). The **audio → features** step (openSMILE/parselmouth/
  librosa + VAD) remains the documented swap-in (`phase0.acoustic.extract_acoustic_from_audio`, deferred until
  audio capture + conversational-condition validation). `POST /speech/analyze` accepts optional
  `acoustic_features`. Tested: acoustic folds in + raises the impaired index, healthy acoustics don't, a
  validated classifier can be injected. NOT wired into the Node `/result` fusion yet (no audio source there).

STILL deferred (genuinely needs data/hardware): training+validating the classifier on ADReSS/conversational
data; audio capture itself; full §4 within-person speech baseline/RCI wiring (schema + detection weight exist;
`speech_z` is persisted-ready).

### Specificity-maximization additions (built; placeholders pending calibration/clinical review)
Core principle: at low prevalence, specificity is engineered by STACKING independent levers, not from any single test.
- **Two-stage sequential screening** (`stage1Outcome` + `computeConfirmatory`): stage 1 is sensitive (clears
  most via RULE_OUT_CUT, high NPV); a stage-1 positive (> STAGE1_RULE_IN_CUT) routes to a DISTINCT, more-specific
  stage-2 confirmatory test, NOT a clinician. `rule_in` (clinician) is reachable ONLY when a positive stage-2
  lifts the fused prob past RULE_IN_CUT. Wired in both `/result` (`needs_confirmation` → re-POST with
  `confirmatoryPositive`) and the chat orchestrator. New triage action `confirm_second_stage`.
- **Eye-tracking fusion** (`computePostTest({eyeTracking})`): optional, instruction-free, literacy-independent
  §2 fusion signal, down-weighted (`lr_eye_tracking`) until validated on our hardware. (Camera capture deferred.)
- **Dual-task loading**: `adaptation.dual_task` config (load level/factor) for the client task renderer.
- **Demographics as features**: `sex` added (optional) to intake; `@dp/adaptive.demographicNormativeZ` normalizes
  the cross-sectional comparison for age/sex/education to cut confound-driven false positives. Within-person stays
  demographic-free (it's the person's own baseline).
- **Reinforced (kept strict)**: heavy informant weighting in the prior (`inf_concern`, modeled once); informant
  concern + positive stages = the agreement that reaches rule_in; ≥2 consecutive valid sessions before a decline
  flag (`CONFIRM_CONSECUTIVE`); specificity-first cutoff calibration (report missed-case rate); within-person
  longitudinal change as the safety net for cross-sectionally missed cases.

OPEN/DEFERRED: eye-tracking hardware capture + validated conversational classifier; confirmatory-test
administration UX; demographic-norm + all cutoff/LR calibration on real outcomes.

### Safety-Interrupt Layer (built — deterministic core; ALL copy/patterns/resources are RELEASE BLOCKERS pending clinician + crisis-specialist review)
Real-time red-flag detection that interrupts the scripted intake on a disclosure with immediate safety
implications. **SENSITIVITY-first — the deliberate INVERSE of the specificity-first screening engine; it
must NOT share calibration.** Fixes the v1 failure (a driving disclosure that the bot acknowledged then
buried). New package **`@dp/safety`** (`services/api/safety`) + config `safety-interrupt.v0_1.json` +
`crisis-resources.v0_1.json`.
- **Categories** (descending urgency): A `self_harm` (overrides all; stop), B `acute_neuro` (stop;
  generalizes the sudden-onset gate to spontaneous disclosure), C `operating_safety` (driving/machinery —
  pause+address+continue; the v1 miss), D `mood_distress` (sub-crisis; continue, never bury). Plus
  LOWER-TIER **record-only** categories (spec §2) `dependent_care` (e.g. forgetting to collect a child) and
  `substance_medication` (medication/substance confusion): `record_only:true` in config — detected + persisted
  to `safety_flags` and surfaced on the clinician portal, but they NEVER interrupt and NEVER show the user a
  card (`assessSafety` filters record-only out of the user-facing response; they still ride in `flags` to
  persist). Keeps the interrupting set tight (A-D).
- **Belt-and-suspenders detection (both arms built).** (a) **Deterministic net = the floor**
  (`detectSafety`/`detectSafetyOverTranscript`, config regex patterns, high recall) — fires REGARDLESS of the
  LLM, so category A never depends on the model. (b) **LLM contextual arm** (`LlmSafetyClassifier` + the
  `flag_safety` tool, high-recall but **grounded**) catches paraphrased cases the patterns miss; the orchestrator
  unions its flags via `mergeFlags` and re-assesses. It's consulted ONLY when the deterministic floor hasn't
  already stopped (cheaper + the floor stays guaranteed); it fails open to "no flags" so a classifier error can't
  break the chat. `buildApp` defaults the classifier to no-op (deterministic only) so route tests stay exact;
  `server.ts` injects the real one. **Anti-false-positive (from live testing):** the prompt is category-precise
  — memory/forgetfulness/family-history/everyday-task difficulty are the NORMAL subject, NOT flags — and the
  model must quote the user's verbatim words as `evidence`; a flag whose evidence isn't a span of the user's
  message is DROPPED (kills hallucinated/defensive flags, e.g. a self-harm flag on "yes all of those things").
- **Orchestrator integration**: safety is evaluated EVERY turn BEFORE the intake, recomputed over the whole
  transcript and unioned with persisted `priorFlags`. A stop-category (A/B) returns `stage:"safety"` with the
  reviewed copy verbatim (no LLM, no scoring, no interrogation/methods/diagnosis) + localized resources. C/D
  attach flags but continue. **Persistence**: deterministic flags recompute from the transcript; LLM/cross-session
  flags are stored (below) and fed back as `priorFlags` — so a fired flag reaches the disclosure every turn (v1 fix).
- **Persistence + handoff (built)**: `safety_flags` table (migration 0009, firewalled: employee own /
  clinician consented / employer none / service writes; deduped one row per participant+category).
  `SafetyFlagStore`/`PgSafetyFlagRepo`. `/chat` loads `priorFlags` for the participant and persists newly-fired
  flags (health data). The **clinician portal surfaces them per referral** (`safety_categories` on
  `/clinician/referrals`, rendered as badges). Firewall test asserts employer is denied `safety_flags` and the
  consented clinician sees them. `auto_notify_third_parties: false` (no duty-to-warn/EAP auto-notify in v1).
- **Resources** (`crisis-resources.v0_1.json`): localized/versioned by region (US 988 / ES 024 / EU 112 —
  ES/EU PLACEHOLDERS to verify); crisis lines for A/mood, emergency for B.

SAFETY OPEN/DEFERRED (surfaced, not silently decided): (1) **all copy + patterns + resources need clinician +
crisis-specialist sign-off** before launch (the one true release blocker); (2) §9 adjacent decision:
short-circuit the intake once a HARD gate fails (e.g. age floor) instead of finishing every question — flagged,
not built; (3) "resume intake only if safe + explicit" is simplified to "once a stop-flag fires, stay in safety
mode"; (4) the LLM classifier shares the conversation's Anthropic client (one extra call per non-stopped turn) —
fine for now, revisit if latency/cost matters.

### Proof-of-concept demo: evaluation harness + unified demo hub (built — DESIGN VERIFICATION + FACE VALIDITY ONLY, never clinical validation)
Verifies the system's legitimacy without faking accuracy. There is NO trained model in the live path (the engine
is a deterministic Bayesian calculator with literature-seeded placeholder LRs), so a real success rate is
structurally impossible without labeled clinical outcomes — these harnesses prove the machinery instead.
- **`@dp/eval`** (`packages/eval`, run `npm run eval -w @dp/eval` or `npm run eval`): generates a SEEDED synthetic
  cohort (`cohort.ts`, deterministic `Prng`) and runs every virtual person through the REAL two-stage engine
  (`computePostTest` → `stage1Outcome` → `computeConfirmatory` — no logic re-implemented). Emits
  `apps/demo/public/report.json` + console summary. Anti-circularity is the whole point: the generative model can
  VIOLATE the engine's assumptions (true LRs ≠ assumed; latent-severity correlation that breaks the §2 independence
  assumption; reference-standard label noise). Sections: cross-sectional operating characteristics (confusion
  matrix, sens/spec/PPV/NPV at base rate, Mann-Whitney AUC, triage funnel, visit-reduction, **missed-case rate**),
  **robustness sweep** (engine fixed, reality varied), and **calibration recovery** (real `fitCalibration()`
  recovers the cohort's TRUE per-signal LRs, proving placeholders→measured works). Latest run (N=20k, prev 3.5%):
  AUC 0.961, clinician route spec 99.6%/sens 67.1%/PPV 86.7%, cleared 88.3%; label-noise scenario collapses AUC to
  0.62; fitter recovers cognitive LR+ 6.88 vs true 6.83 vs placeholder 6.56. Invariants tested
  (`packages/eval/test`). Wired into root tsconfig + `tsconfig.base.json` paths.
- **Longitudinal decline eval** (`services/analytics/eval_longitudinal.py`, run `npm run eval:longitudinal` or
  `python services/analytics/eval_longitudinal.py`): drives synthetic monitoring histories through the REAL
  `app.detection` engine. Reports detection rate / false-alarm rate / latency and the CONFIRM_CONSECUTIVE
  counterfactual. Latest: 99.1% detection, false alarms 64.7% (confirm=1) → 17.8% (confirm=2). Writes
  `apps/demo/public/longitudinal.json`. Optional — the report page degrades gracefully if Python isn't run.
- **Demo hub** (`apps/demo/public`, served at `/demo`; `GET /` redirects there): a one-URL landing page linking the
  three role surfaces + a rendered evaluation report (`report.html`/`report.js`, fetches the two JSON files,
  Clinical theme). New `buildApp({demoClientDir})` + `registerStaticClient(.., "/demo")`. Server reads
  `DEMO_CLIENT_DIR`; `DP_DEMO_SEED=1` auto-seeds on boot (dev-only).
- **One-command launch**: `npm run demo` → `scripts/demo.ps1` (Windows): npm install → cross-sectional eval →
  Python longitudinal eval (non-fatal if Python absent) → boot API+clients+hub on PGlite (`DP_PGLITE_DIR` outside
  OneDrive, per the known WASM-corruption issue) auto-seeded. Open http://localhost:3000/.
- **Disclaimer is baked in** (report JSON `meta.disclaimer` + the report page): face validity / design verification,
  NOT clinical accuracy. A real success rate needs labeled outcomes (NACC/ADNI/OASIS or prospective consented)
  through the now-demonstrably-wired calibration loop.
