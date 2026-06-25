# Dementia screening/monitoring — scoring core

A screening & longitudinal-monitoring **decision-support** tool. It surfaces whether to talk
to a clinician — it does **not** diagnose, and it never asserts a verdict.

This repo currently implements the **synchronous scoring core** (Phase 1, the part with no
external-data dependency): intake risk profile → Bayesian post-test probability → routing tier
→ user-facing result copy. It is built straight from the four design specs and follows the
boundary discipline in `system-architecture` §8 (constants live in `/packages/config` only;
`/services/api/scoring` and `/services/api/routing` read them, neither hardcodes).

## What's built

| Path | Maps to spec | Responsibility |
|------|--------------|----------------|
| `packages/config` | scoring-spec §5, §10; CLAUDE.md §9 | Versioned constants — scoring, detection, governance (k-anonymity floor), and **diagnostic_tiers** (cheap-always-encourage vs expensive-defer; placeholder pending clinical sign-off). **Single source of truth; nothing hardcodes them.** |
| `packages/contracts` | scoring-spec §4 ↔ copy §1-4 | Scoring-code enums + shared types — the contract between question copy and scoring. |
| `services/api/scoring` | scoring-spec §3, §9 | Eligibility gates + the Bayesian pre/post-test update. Pure, in-request, no I/O. |
| `services/api/routing` | copy §5-6, scoring-spec §7 | Tier mapping + localizable result-framing strings (gated on clinician sign-off). |
| `services/api/triage` | CLAUDE.md §2-4, triage flow | `decideTriage()` — the deterministic, config-driven contract the LLM phrases but never alters: tier+gate+mood → action + cheap-encourage/expensive-defer guidance + route/monitor. **No LLM.** |
| `services/api/conversation` | CLAUDE.md §"conversational triage layer" | LLM-as-I/O front door (Anthropic **Sonnet 4.6** behind an `LlmClient` interface). Elicits intake via a `submit_intake` tool, phrases results; the **engine** computes the tier + `TriageDecision`. Exposed as `POST /chat`. The decision is the engine's, never parsed from model text. |
| `services/api/adaptive` | project addition (Brief v3) | Adaptive-difficulty staircase: scales task difficulty to performance, estimates per-session ability from reversals (with an off-day conclusiveness guard), and an **optional** age-band normative-z alongside the within-person baseline. Config-driven; the ability feeds the within-person longitudinal z. |
| `apps/employee` | Brief v2 (front door) | Minimal dependency-free **PWA** chat client over `POST /chat`, served same-origin at `/app`. Renders the engine's decision; decides nothing. |
| `services/api/server` | system-arch §4.1 | Thin Fastify API: `POST /intake`, `POST /sessions/:id/result`, `GET /sessions/:id`. Wires the pure functions above; validates with zod. |
| `db/migrations`, `db/policies` | longitudinal-data-model §3, system-arch §6-7, CLAUDE.md §1 | Postgres schema (participants, sessions, task_results, baselines, decline_events, screening_results, config_versions, consent_records, audit_log, **chat_transcripts** as health data) + multi-tenant **confidentiality firewall** (tenants, 3 app roles, RLS, employer aggregate view). |
| `packages/db` | system-arch §3 | Postgres-backed `ScreeningStore` (`PgScreeningStore`) + migration runner, on **PGlite** (embedded Postgres) for local/test, the same SQL targeting Supabase in production. |
| `services/analytics` | longitudinal-data-model §5-8 | Python/FastAPI async side: within-person decline detection (baseline → z → RCI → slope → confirm → route). |
| `services/analytics/app/phase0` | phase0-signal-validation | Signal-validation harness running on **mock data**: real linguistic extractor + mocked acoustic, leakage-safe subject-level CV, ablation, CIs, confound + ASR-degradation arms, mock-guarded go/no-go. One-line swap to real ADReSS. |
| `@dp/db` MonitoringRepo + JobQueue | longitudinal-data-model §3, system-arch §3-4.2 | Reads baselines/sessions, persists `decline_events`. `JobQueue` (in-memory / pg-boss). The API worker enqueues `evaluate-decline`, calls the analytics service over HTTP, and writes the result. |

```
pre_test_odds  = age_anchor_odds × Π(risk multipliers)   [capped at 8.0]
post_test_odds = pre_test_odds × LR(test result)
route          = tier(post_test_prob)
```

## Run it

```bash
npm install
npm test          # 51 TS tests: scoring §8 examples, API flow, schema migration, Postgres store, monitoring/worker
npm run typecheck

# Boot the API (in-memory store; PHI-unsafe, local dev only):
npm run dev --workspace @dp/api

# Boot with real Postgres-backed persistence (embedded PGlite; migrations applied on boot):
DP_PGLITE_DIR=./.pgdata npm run start --workspace @dp/api
```

### Supabase / hosted Postgres

```bash
# 1. Apply schema + RLS to your database (use the DIRECT connection, port 5432):
DATABASE_URL=postgresql://postgres:[PW]@db.[REF].supabase.co:5432/postgres \
  npm run migrate --workspace @dp/db

# 2. Run the API against it (POOLED connection, port 6543, is fine at runtime):
DATABASE_URL=postgresql://...:6543/postgres npm run start --workspace @dp/api
```

The server selects persistence by env: `DATABASE_URL` (Supabase) → `DP_PGLITE_DIR` (local
PGlite) → in-memory. `PgScreeningStore` is storage-agnostic — PGlite and the Supabase `pg`
pool both satisfy the same `DbClient` interface, so nothing in the store changes between them.
See `.env.example`. A guarded real-Postgres test runs with `TEST_DATABASE_URL` set.

### Analytics service (Python, `services/analytics`)

The asynchronous side: within-person decline detection (longitudinal-data-model §5-8) —
establish a personal baseline (discard session 1, floor the SD), convert each valid
session to a within-person z, test for a Reliable Change Index breach and an
expected-aging-adjusted slope breach, and fire a `decline_event` only after the breach
persists across consecutive valid sessions. Reads detection constants from the same
`packages/config`. Feature extraction is a documented stub (blocked on DementiaBank data).

```bash
cd services/analytics
python -m venv .venv && ./.venv/Scripts/python -m pip install -e ".[dev,phase0]"
./.venv/Scripts/python -m pytest          # 25 tests (detection + API + phase0 harness)
./.venv/Scripts/python -m uvicorn app.main:app --reload   # POST /baseline, POST /evaluate
```

#### Phase 0 signal-validation harness (`app/phase0`, runs on mock data now)

The whole feature → eval pipeline is built so it runs **today on synthetic data** and
swaps to real ADReSS by changing one line (the `DataSource`). The mock generator plants a
class signal, a per-subject "voice", and an age confound, so the harness's leakage-safe
machinery is exercised end to end: subject-level CV, in-fold scaling, ablation
(acoustic/linguistic/combined), bootstrap CIs, an ASR-degradation arm, and a confound check.
The **linguistic extractor is real** (it runs on the transcripts and is reused by
`features.py`); acoustic features are mocked vectors until audio + the DUA land.

```bash
./.venv/Scripts/python -m app.phase0.report   # prints the ablation table + guards + verdict
```

⚠️ A mock AUC reflects a *planted* signal — it validates the pipeline, **not** real-world
accuracy. `go_no_go(..., is_mock=True)` deliberately refuses to certify the §1 ≥0.80 bar on
mock data; that claim can only be made after re-running on real ADReSS. Swapping is one line:
`MockDataSource()` → `ADReSSDataSource(root=...)`.

### API (system-arch §4.1)

```
POST /intake                 -> runs gates; on PASS returns { sessionId, preTestProb, ... }
                                a failed gate returns { outcome: "gate", status, reason }
POST /sessions/:id/result    -> { testPositive } applies the LR update -> tier + result copy
GET  /sessions/:id           -> current state (pre-test, or the full scored result)

# Monitoring (system-arch §4.2; enabled when a monitoring store + queue are wired):
POST /participants/:id/monitoring-sessions
                             -> persists the session, returns 202, and enqueues an
                                off-request-path `evaluate-decline` job. The worker reads the
                                participant's baselines+sessions, calls the analytics service's
                                /evaluate, and persists any confirmed `decline_event`.
```

The cognitive-test outcome (`testPositive`) is submitted directly here. In the full
architecture that boolean is produced asynchronously by the Python analytics worker after
feature extraction (§4.1 step 6); this layer is the synchronous, sub-second part only.
The handoff is **offered, never sent** — actual delivery is per-event consent-gated (§5).

The worked-example tests (`services/api/scoring/test/worked-examples.test.ts`) are the
executable contract for the math: change a constant or the formula and these numbers must
be re-derived.

## Safety invariants enforced here

- **Gates run first** (`scoring-spec §3`): acute onset → divert; below age floor → block
  (with the §3 informant+functional exception); language/sensory blocks. A positive PHQ-2
  mood screen does **not** block — it flags and routes to care regardless.
- **No verdict, ever** (`scoring-spec §11`): Tier 0 is a monitoring baseline, not "all clear";
  Tier 3 is "see a clinician", not a diagnosis. Result copy `requiresClinicianSignoff` until
  a clinical advisor approves it. A test guards against affirmative disease-naming language.
- **Constants are illustrative cold-start priors**, not calibrated. The Bayesian *structure*
  is durable; the numbers are placeholders to replace with values fit on real outcomes.

## Not yet built (deliberately deferred)

- **Real-data signal validation.** The Phase 0 harness (`app/phase0`) is built and runs on mock
  data; the acoustic extractor from audio and the `ADReSSDataSource` loader are the one-line
  swap-ins, blocked on the DementiaBank/ADReSS DUA. The ≥0.80 go/no-go bar is uncertified until
  it runs on real data. This pipeline is also what will produce the `testPositive` outcome and
  the monitoring `raw_score`s the engines currently receive directly.
- Baseline establishment as a scheduled job (the `/baseline` endpoint exists; the burn-in
  trigger + cadence scheduler do not), the calibration loop (config_versions shadow→active
  promotion), and consent-gated clinician handoff delivery.
- `apps/mobile`, `apps/clinician-web`.
- pg-boss is implemented behind the `JobQueue` interface but only exercised via the in-memory
  queue in tests (it needs a live Postgres server); validate it against Supabase before relying on it.

See `system-architecture` §8-9 for the full target tree and build phasing.
