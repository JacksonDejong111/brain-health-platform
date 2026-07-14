# Longitudinal Data Model — Baseline, RCI / Slope Decline Detection

> **Source-of-truth spec (one of five).** Scope: the Postgres schema for longitudinal
> monitoring, personal-baseline establishment (burn-in), and the within-person decline
> detector (within-person *z* → Reliable Change Index → slope-vs-expected-aging → a
> confirmation rule → routing). It does **not** cover the cross-sectional intake maths
> (see `intake-scoring-spec.md`), the intake questions or result copy
> (`intake-questions-and-copy.md`), the service boundaries and sync/async split
> (`system-architecture.md`), or the speech-feature prototype (`phase0-signal-validation.md`).
> Where those connect, they are named, not restated.

> **Honesty banner (read before trusting any number).** Every statistical constant in
> this document — the test–retest reliabilities `r`, the expected aging slopes, the
> practice-effect curve, the composite weights, the SD floor, the critical *z*, and the
> `composite_z → tier` thresholds — is a **literature-informed placeholder pending
> calibration and clinical sign-off.** There is **no trained model** anywhere in this
> path; the detector is a set of transparent, auditable statistical tests over a person's
> own history. The *structure* (z vs own baseline → RCI/slope → confirm → route) is meant
> to be durable; the numbers are not. This is decision-support that **recommends clinical
> evaluation and never asserts a cause or a diagnosis**, and it **never ingests or analyzes
> medical imaging or EEG** — those are downstream confirmatory tools the platform routes
> *to*, not signals it computes.

---

## 1. Why within-person (the base-rate argument)

A single low score on any cognitive task, read cross-sectionally against a population
norm, is a poor screen at the prevalences this product operates at. Most people who score
"low" on one administration are not declining — they slept badly, they were distracted,
they are simply on the low-but-stable end of normal, or the task mismeasured them once.
At low base rates, cross-sectional flags are dominated by false positives; that is the
core reason `CLAUDE.md` constraint 8 forbids issuing cross-sectional verdicts to the
general population.

The longitudinal model sidesteps this by asking a different question: **"is this person
changing relative to their *own* established baseline?"** A person is their own control,
so stable inter-individual differences (education, native language, baseline processing
speed, test-taking style) cancel out — they are already in the baseline mean. What is left
is *change*, which is the thing we actually care about. This is why the within-person
detector, not any single-snapshot score, is the core signal for the broad opted-in
population.

The module header states this directly: it answers *"is this person declining from their
OWN baseline?", which sidesteps the base-rate problem that a single low score suffers
from* (`services/analytics/app/detection.py:1-10`).

Two design consequences follow and recur throughout this spec:

1. **Confirmation over reaction.** A decline is flagged only when a reliable change
   *persists across consecutive valid sessions* — never on one bad day (§8).
2. **Nothing is guessed.** Where a task or an age band lacks a calibrated constant, the
   affected arm is **skipped**, not run on a fabricated coefficient (§7, §8, §10).

---

## 2. Where this sits in the system (data flow)

Longitudinal monitoring is the **asynchronous** half of the platform
(`system-architecture.md` §3–4.2). Ingest is a fast write on the request path; the
statistics run off it on a worker.

```
employee client
   │  POST /participants/:id/monitoring-sessions      (one administration sitting)
   ▼
Node API  ──► MonitoringRepo.insertSession()  ──► Postgres: sessions + task_results
   │            audit: phi_write
   │  if quality_status == 'valid':
   └──► pg-boss queue: publish EVALUATE_DECLINE { participantId }   ─┐  (202 Accepted; nothing blocks)
                                                                     │
   ┌─────────────────────────────────────────────────────────────── ┘
   ▼
decline worker (registerDeclineWorker)
   reads: age_band, baselines, valid monitoring sessions
   calls: Python analytics  POST /evaluate   (RCI + slope + confirmation)
   if a decline is confirmed:
      MonitoringRepo.createDeclineEvent()  ──► Postgres: decline_events (status 'open')
                                                          │
   consented clinician portal  ◄── open decline count + last_decline_at (RLS-scoped) ┘
```

Key files: ingest route `services/api/server/src/app.ts:888-926`; the worker
`services/api/server/src/worker.ts`; the Node→Python client
`services/api/server/src/analytics-client.ts`; the analytics surface
`services/analytics/app/main.py` (`POST /baseline`, `POST /evaluate`); the pure detector
`services/analytics/app/detection.py`; persistence `packages/db/src/monitoring-repo.ts`.

Notable properties, each a deliberate safety choice:

- **Only valid sessions trigger evaluation.** The ingest route enqueues
  `EVALUATE_DECLINE` *only* when `qualityStatus === 'valid'`
  (`app.ts:920-922`); discarded sessions never re-run the detector and never enter the
  statistics.
- **The worker no-ops before a baseline exists.** If `baselines.length === 0` the
  participant is still in burn-in and the worker returns without calling analytics
  (`worker.ts:32-33`).
- **Ownership is enforced, not assumed.** The ingest route is employee-role-only and
  verifies the caller owns the participant under RLS before inserting — *"otherwise anyone
  could inject fabricated sessions into someone's baseline and trigger worker jobs"*
  (`app.ts:892-909`).

---

## 3. Schema (`db/migrations/0001_init.sql`, hardened by later migrations)

Tables marked `[§3]` in the migration are the longitudinal core. All hold health data and
sit behind the confidentiality firewall (§4). Types are Postgres/Supabase (also runs on
PGlite in tests).

### 3.1 `participants` — the monitored individual

The person, linked to their Part-1 intake risk profile.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `auth_user_id` | uuid | Supabase `auth.users` id; **the RLS ownership key** |
| `age_band` | text NOT NULL | e.g. `'75-79'`; selects the expected-aging-slope norm (§7.3) |
| `education_years` | int | confound control for task cutoffs |
| `target` | text | `'mci'` \| `'dementia'` (default `'mci'`) |
| `intake_pretest_prob` | numeric | carried from Part-1 intake (see `intake-scoring-spec.md`) |
| `monitoring_status` | text | `baseline` \| `active` \| `paused` \| `routed` |
| `informant_present` | boolean | |
| `tenant_id` | uuid → `tenants(id)` | added in `0002`; the employer boundary. **NOT NULL** as of `0003` |
| `date_of_birth`, `sex` | date / text (added `0011`) | one-time demographic profile; age band is derived deterministically, never by the LLM |

`monitoring_status` is the participant-level lifecycle: `baseline` during burn-in →
`active` once a baseline is established → `routed` when a decline_event hands off →
`paused` on request. (This is the coarse state; the fine state lives per-session.)

### 3.2 `sessions` — one administration sitting

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `participant_id` | uuid → participants | |
| `started_at` / `completed_at` | timestamptz | `started_at` is the slope x-axis origin |
| `sequence_index` | int NOT NULL | `1,2,3…` per participant |
| `phase` | text NOT NULL | `'burnin'` \| `'monitoring'` |
| `quality_status` | text | `pending` \| `valid` \| `discarded` |
| `quality_reason` | text | why discarded, if so |
| `device` | text | phone \| tablet \| web |
| `is_baseline_input` | boolean | set true at insert iff `phase='burnin' AND sequence_index<>1` |

`is_baseline_input` is a persisted marker of "did this feed the baseline"; the repo sets it
at write time (`monitoring-repo.ts:49-51`, comment: *"Session 1 is the practice ramp and
never feeds the baseline"*). Note the persisted marker is set before quality is known, so
it encodes only the session-1 drop rule; the detector **re-derives** that same session-1
rule *and* additionally requires validity when it computes the baseline (§5).

### 3.3 `task_results` — raw + scored result for one task in a session

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `session_id` | uuid → sessions | |
| `task` | text NOT NULL | e.g. `'delayed_recall'`, `'clock_draw'`, `'speech'` |
| `form_id` | uuid → `test_forms` | which rotating parallel form was administered (§6) |
| `raw_score` | numeric NOT NULL | |
| `max_score` | numeric NOT NULL | |
| `response_time_ms` | int | |
| `features` | jsonb | stroke dynamics / acoustic-linguistic features, etc. |
| `within_person_z` | numeric | schema slot for the per-task *z* (§7.1); note the current `insertSession` writes only `task/raw_score/max_score`, and the detector computes *z* in-memory — this column is not yet populated by the write path |

### 3.4 `test_forms` — rotating parallel forms (practice-effect mitigation)

`(task, form_key, payload)` unique on `(task, form_key)`. *"Each session draws stimuli from
a form the participant has seen least recently"* (`0001_init.sql:47-57`). This is the
first-line defense against practice effects (§6); the residual-practice adjustment is the
second.

### 3.5 `session_covariates` — per-session confounds

`session_id` PK → sessions, with `sleep_quality` (1–5), `time_of_day`, `self_rated_mood`
(1–5), `interrupted`, `acute_illness`, `careless_flag` (derived: implausibly fast /
patterned responding). These are *"confounds that move scores without cognition changing"*
(`0001_init.sql:92-103`). They are captured for calibration and future covariate
adjustment; the current detector does not yet regress them out (an open item — §11).

### 3.6 `baselines` — the established personal baseline, per participant per task

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `participant_id` | uuid → participants | |
| `task` | text | |
| `baseline_mean` | numeric | this person's own mean |
| `baseline_sd` | numeric | this person's own variability |
| `n_sessions` | int | how many valid sessions fed it |
| `established_at` | timestamptz | |
| — | unique `(participant_id, task)` | one baseline per person per task |

### 3.7 `decline_events` — a confirmed detection and its routing

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `participant_id` | uuid → participants | |
| `detected_at` | timestamptz | |
| `method` | text | `'rci'` \| `'slope'` \| `'both'` |
| `composite_z` | numeric | magnitude at detection (the worst raw composite across the confirming streak) |
| `confirming_sessions` | uuid[] | the consecutive valid sessions that breached |
| `routed_tier` | int | maps to the Part-1 routing tiers |
| `status` | text | `open` \| `acknowledged` \| `clinician_notified` |

### 3.8 `speech_samples` — the down-weighted longitudinal speech stream (`0006`)

The chatbot dialogue is itself a language sample. With explicit consent it is captured and
run through the Phase 0 extractors to yield both an intake fusion `LR_speech`
(`intake-scoring-spec.md` §2) **and** a within-person `speech_z` (this document, §7).
Columns: `participant_id`, optional `session_id`, `conversation_id` (links to
`chat_transcripts`), `captured_at`, `consented` (default false — *no passive analysis
without explicit opt-in*), `features` jsonb, `speech_z` numeric, `quality_status`. Speech
is treated as one additional within-person task stream on the same baseline/RCI/slope
logic, but **down-weighted and unvalidated** (§7.4, §10).

### 3.9 Adjacent tables (defined here, owned elsewhere)

`screening_results` is the synchronous Part-1 intake outcome and the seed of the
calibration dataset (owned by `intake-scoring-spec.md`); it is *distinct* from monitoring
`sessions`. `config_versions`, `consent_records`, and `audit_log` are cross-cutting
(`system-architecture.md` §6–7). They appear in `0001_init.sql` for completeness but are
not the subject of this spec.

---

## 4. The confidentiality firewall over longitudinal data

`CLAUDE.md` constraint 1 is the highest priority in the system, and it is enforced **at the
data layer** for every table above — not in the UI. Two layers of defense in depth, both in
`0002_multitenant_firewall.sql`:

**(a) Privilege.** The `app_employer` role is granted **nothing** on any PHI table
(`0002:126-127` — the absence of a grant *is* the exclusion). An employer principal cannot
reach `sessions`, `task_results`, `baselines`, `decline_events`, `speech_samples`, or any
raw longitudinal row at all; a policy bug cannot leak what there is no SELECT privilege to
read. Employers see only the tenant-scoped, small-cell-suppressed
`tenant_engagement_metrics` aggregate view (counts, never rows).

**(b) Row-level security.** RLS is enabled on every PHI table (`0002:107-114`). Migration
`0023_force_rls_on_phi.sql` additionally `FORCE`s RLS on those tables — but that migration's
own header (`0023:6-13`) is explicit that on **today's** deployed connection this is a
**documented no-op**: the API connects with a `bypassrls` role that ignores RLS (including
`FORCE`) entirely. So the live guarantee does **not** rest on `FORCE`; it rests on the
privilege exclusion in (a) plus the invariant that every *principal-scoped* read goes
through `withPrincipal` (`set role app_*`, and the `app_*` roles have no `bypassrls`). The
`FORCE` becomes an active backstop only if the app is later moved onto a least-privilege
writer role. The policies themselves (`0002:133-185`):

| Table | Employee (`app_employee`) | Clinician (`app_clinician`) | Employer |
|---|---|---|---|
| `participants` | own row (`app.is_owner(id)`) | consented only (`app.clinician_has_consent`) | — no grant |
| `screening_results` | own | consented | — |
| `decline_events` | own | **consented** | — |
| `sessions` | own | — (not granted) | — |
| `task_results` | own (via parent session) | — | — |
| `session_covariates` | own (via parent session) | — | — |
| `baselines` | own | — | — |
| `speech_samples` | own (`0006`) | — (raw features never shared) | — |

The clinically important nuance: a consented clinician sees the **structured routed signal**
(`decline_events`, `screening_results`, `participants`) but **not** the raw session history,
per-task scores, personal baselines, or speech features. The referral carries the
conclusion, not the underlying PHI stream. Consent is per-recipient and revocable: a
`decline_event` becomes visible to a clinician only when a `consent_records` row with
`scope='clinician_share'`, unrevoked, names *that* clinician (`app.clinician_has_consent`,
`0002:82-92`).

The `@dp/db` trusted service/owner connection bypasses RLS by design (that is the analytics
worker's write path); every *principal-scoped* read goes through `withPrincipal` (`set role
app_*`), which the firewall tests assert. Backend-only tables that are protected merely by
the absence of a grant additionally get RLS-enabled as a backstop
(`0025_rls_backstop_backend_only_tables.sql`).

---

## 5. Baseline establishment (burn-in)

`establish_baselines(burnin_sessions, config)` (`detection.py:56-88`) computes one baseline
per task from the burn-in sessions. Two filters, then a floored dispersion estimate:

1. **Drop session 1.** The very first sitting (`sequence_index == 1`) carries the largest
   practice-effect distortion and is discarded from the baseline. This is the persisted
   `is_baseline_input=false` rule, re-derived here.
2. **Valid only.** Non-`valid` sessions never enter the baseline.
3. Per task over the usable sessions:
   - `baseline_mean = mean(raw_score)`
   - `baseline_sd  = max(sample_sd(raw_score), SD_FLOOR)`
   - `n_sessions   = count`

The **`SD_FLOOR = 1.0`** matters: with only a couple of burn-in points a person can look
spuriously consistent (tiny observed SD), which would make a trivial later dip look
"reliable". The floor stops that (`detection.py:64,85`; sample SD returns 0 for n<2 and is
then floored). `establish_baselines` is exposed as `POST /baseline`
(`main.py`) and persisted via `MonitoringRepo.upsertBaseline`
(unique on `(participant_id, task)`, `monitoring-repo.ts:65-76`).

**Burn-in sizing.** `BURNIN_N = 3` (usable sessions after dropping #1) and
`BURNIN_WINDOW_DAYS = 21` are config constants. `BURNIN_N` is consumed by the
practice-effect adjustment (§6, it marks how much practice the baseline already absorbed).
`BURNIN_WINDOW_DAYS` and `cadence_days = 30` are **declared but not enforced by the detector
today** — they describe the intended "collect the burn-in sessions within ~3 weeks, then
retest ~monthly" schedule for the scheduler/client layer; `detection.py` reads neither. They
are documented here so the cadence is auditable, not so the numbers are trusted (all
placeholders).

---

## 6. Practice-effect adjustment

Repeated testing inflates scores even without any cognitive change; unmodelled, a
plateauing practice gain could mask a real decline, or its early steep rise could be
mistaken for improvement. Two mechanisms address it:

1. **Rotating parallel forms** (`test_forms`, §3.4) — administer different-but-equivalent
   stimuli each session so item-specific learning is minimized. This is the primary lever.
2. **Residual-practice subtraction** — model the *expected* residual gain still present at
   a monitoring session (beyond what the baseline already absorbed) and subtract it before
   testing the slope for decline.

`residual_practice(sequence_index, config)` (`detection.py:132-149`) models a **decaying
gain** (largest between sessions 1→2), as a cumulative curve

```
cumulative(k) = Σ_{i=2..k}  gain · decay^(i-2)          (0 for k < 2)
residual      = max( cumulative(sequence_index) − cumulative(BURNIN_N), 0 )
```

with `PRACTICE_CURVE = { gain_1_to_2: 0.5, decay: 0.6 }` and `BURNIN_N = 3`. Subtracting
`cumulative(BURNIN_N)` removes the portion of the practice effect already baked into the
baseline, so a merely *plateauing* practice curve is not read as change. The code carries
an explicit **calibration TODO**: *"replace this closed form with a curve fit on real
retest data"* (`detection.py:139`). The residual is subtracted from the composite that
feeds the **slope** arm only (§7.3); it does not alter the per-task RCI test (§7.2).

---

## 7. Within-person statistics

All three tests are pure functions of a person's baselines and their session scores.

### 7.1 Within-person *z* and the composite

```
within_person_z(raw, baseline) = (raw − baseline.mean) / baseline.sd      # negative = below own baseline
```
(`detection.py:103-105`). Per session, each task with a baseline gets a *z*; these combine
into a weighted composite:

```
composite_z = Σ w_task · z_task  /  Σ w_task
```
(`detection.py:108-115`), with weights `w = { clock_draw: 1.0, delayed_recall: 1.0,
speech: 0.5 }`. A task with no configured weight defaults to `1.0`. Speech is deliberately
down-weighted (§7.4).

### 7.2 Reliable Change Index (catches step changes)

The RCI asks whether a *single* observed drop is larger than measurement noise would
produce, using the task's **test–retest reliability** `r`:

```
se_diff = baseline.sd · √(2 · (1 − r_task))
reliable_drop  ⇔  (baseline.mean − current_score) > Z_CRIT · se_diff
```
(`detection.py:121-126`) with `Z_CRIT = 1.645` (one-sided ~95%). Intuition: the less
reliable the task, the wider the band a drop must clear. Worked example with the placeholder
constants — `delayed_recall`, `r = 0.78`: `se_diff = sd·√(2·0.22) = 0.663·sd`, so a drop
must exceed `1.645·0.663·sd ≈ 1.09` baseline SDs to count as reliable. For `clock_draw`
(`r = 0.80`): the threshold is ≈`1.04` baseline SDs. If `se_diff == 0` the function returns
`False` (never divides by zero).

A session's RCI arm "fires" when at least `MIN_TASKS_BREACHED = 1` task shows a reliable
drop. The `r` values `{ clock_draw: 0.8, delayed_recall: 0.78, speech: 0.7 }` are
**placeholders**.

### 7.3 Slope vs expected aging (catches gradual drift)

The RCI catches a step; slow drift needs a trend test. `slope_breach`
(`detection.py:172-188`) fits OLS of the (practice-adjusted) composite *z* over
`elapsed_days` and flags when the fitted slope is significantly **more negative than the
expected aging slope** — everyone declines a little with age; we want *faster than
expected*:

```
require ≥ MIN_SLOPE_SESSIONS points          # MIN_SLOPE_SESSIONS = 5
fit (slope, se_slope) via OLS
breach  ⇔  (slope − expected_aging_slope) / se_slope  <  − Z_CRIT
```

`expected_aging_slope` is a **per-age-band clinical reference**:
`{ "65-69": −0.01, "75-79": −0.02, "85+": −0.04 }` (composite-z units per day; placeholders).
Degenerate fits (`se ∈ {0, ∞}`, or fewer than 5 points) return `False`.

### 7.4 Speech as an additional, down-weighted stream

Passive conversational speech is folded in as *just another task stream* on the identical
baseline/RCI/slope logic — but conservatively, because the Phase 0 extractors were
validated on examiner-collected ADReSS audio, **not messy conversation**
(`detection.v0_1.json` `_v3_note`). Hence weight `0.5` (half of a validated task) and a
lower reliability `r = 0.7`, both explicitly provisional until the conversational-audio
condition is validated (`phase0-signal-validation.md`). Its within-person value is
persisted as `speech_samples.speech_z`.

---

## 8. Confirmation and evaluation walk

`evaluate(age_band, baselines, monitoring_sessions, config)` (`detection.py:201-270`) is the
orchestrator. It walks the participant's **valid** monitoring sessions in `sequence_index`
order and applies the CONFIRM_CONSECUTIVE rule:

1. Take only `quality_status == 'valid'` sessions, sorted by `sequence_index`. Discarded
   sessions never enter the statistics **and never break the consecutive chain** — they are
   simply absent.
2. For each session compute per-task *z*, count reliable drops (RCI, §7.2), form the raw
   `composite_z` (`cz`), and append `(elapsed_days, cz − residual_practice)` to the slope
   series (§7.3).
3. `rci  = (n_breached ≥ MIN_TASKS_BREACHED)`; `slope = slope_breach(series, …)`.
4. If either fires, push `(session_id, method, cz)` onto a **streak**. A **valid non-breach
   resets the streak to empty** (`detection.py:267-268`) — the safety net against
   one-off bad days.
5. When the streak reaches `CONFIRM_CONSECUTIVE = 2`, emit a `DeclineEvent`:
   - `method`: `'both'` if both arms appear across the streak, else the single method;
   - `composite_z = min(cz over the streak)` — the **worst** (most negative) raw composite;
   - `routed_tier = route_from_decline(worst_z)` (§9);
   - `confirming_sessions = the streak's session ids`.

Precisely: the **slope test** operates on the *practice-adjusted* composite series, while the
**streak record and the persisted `decline_event.composite_z` use the raw composite `cz`**;
the RCI test uses raw current scores per task. This separation is intentional — practice
adjustment belongs to the trend estimate, not to the reported magnitude. `CONFIRM_CONSECUTIVE`
is the single most consequential lever for false-alarm control; see §10 for its effect in
the face-validity harness.

`evaluate` returns `None` (no event) if the streak never reaches the confirmation length,
which is the overwhelmingly common case for stable people.

### Skip-on-unconfigured — the detector never guesses a clinical coefficient

This is a hard rule (audit findings M16/M18), enforced inside `evaluate`:

- **Missing task reliability `r`.** A task that has a baseline but **no** `r` entry is
  **not scored for RCI** (`r_map.get(task)` → `None` → skip; `detection.py:242-243`). It
  still feeds the composite and the slope — it just cannot trip the reliable-change count on
  a fabricated 0.8.
- **Missing expected aging slope for a band.** If the participant's `age_band` is absent
  from `expected_aging_slope`, `expected_slope` is `None` and the **entire slope arm is
  skipped** for that person; the RCI arm still runs (`detection.py:220-222, 251-252`). The
  bands `55-59 / 60-64 / 70-74 / 80-84` are intentionally absent pending calibration; a value
  must not be pasted in without clinical sign-off (`detection.v0_1.json:4`). A concrete
  consequence: the longitudinal eval harness runs age band `70-74`, which has no slope norm,
  so it exercises the **RCI-only** path.

The principle: an unconfigured arm is **off**, not approximated.

---

## 9. From `decline_event` to clinician routing

`route_from_decline(worst_z, config)` (`detection.py:194-198`) maps the worst confirmed
composite to a Part-1 routing tier via `decline_tier_thresholds` (first band whose
`z_at_most` the value satisfies):

| `composite_z ≤` | routed tier |
|---|---|
| −2.0 | 3 |
| −1.5 | 2 |
| (else, sentinel `1e9`) | 1 |

`decline_tier_thresholds` is flagged in config as **not present in the original source
doc** — it is a documented placeholder mapping composite-z magnitude to a routing tier,
pending clinical sign-off (`detection.v0_1.json:4,18-22`).

**Lifecycle & handoff.** A new `decline_event` is written with `status='open'`
(`monitoring-repo.ts:134-149`). Routing to a human is **consent-gated and never automatic
against PHI**: the event becomes visible to a clinician only under the `clinician_share`
consent RLS (§4). The clinician portal query surfaces, per consented referral, the count of
open declines (`status <> 'acknowledged'`) and the latest `detected_at`
(`app.ts:1016-1018`); acknowledging a referral marks open declines acknowledged. This keeps
the bot/engine a **router, not a gatekeeper** (`CLAUDE.md` constraint 2): a decline flag
recommends evaluation and hands off to a clinician who stays in the loop; it never
adjudicates a cause. The tier vocabulary and the exact routing copy are owned by
`intake-questions-and-copy.md` and reused verbatim there.

---

## 10. Constants (all placeholders) and the two configs

Two distinct config files govern longitudinal behavior. They are **not** the same engine and
should not be conflated.

### 10.1 `detection.v0_1.json` — the within-person decline engine

Consumed by `services/analytics/app/detection.py`. `version 0.1.0`, `status: draft`.

| Constant | Value | Role | Consumed at |
|---|---|---|---|
| `BURNIN_N` | 3 | usable burn-in sessions; practice-curve anchor | §5, §6 |
| `BURNIN_WINDOW_DAYS` | 21 | intended burn-in window | advisory (not enforced by detector) |
| `cadence_days` | 30 | intended monitoring cadence | advisory (not enforced by detector) |
| `SD_FLOOR` | 1.0 | floor on baseline SD | §5 |
| `Z_CRIT` | 1.645 | one-sided critical z for RCI and slope | §7.2, §7.3 |
| `MIN_TASKS_BREACHED` | 1 | tasks needed for the RCI arm to fire | §8 |
| `MIN_SLOPE_SESSIONS` | 5 | min points before the slope arm runs | §7.3 |
| `CONFIRM_CONSECUTIVE` | 2 | consecutive valid breaches to confirm | §8 |
| `r` | `{clock_draw:0.8, delayed_recall:0.78, speech:0.7}` | test–retest reliability per task (RCI) | §7.2 |
| `w` | `{clock_draw:1.0, delayed_recall:1.0, speech:0.5}` | composite weights | §7.1 |
| `expected_aging_slope` | `{65-69:−0.01, 75-79:−0.02, 85+:−0.04}` | per-band aging norm | §7.3 |
| `PRACTICE_CURVE` | `{gain_1_to_2:0.5, decay:0.6}` | residual-practice curve | §6 |
| `decline_tier_thresholds` | `≤−2.0→3, ≤−1.5→2, else→1` | composite-z → routing tier | §9 |

The config's own note is unambiguous: *"r_task, expected_aging_slope, and PRACTICE_CURVE are
cold-start placeholders most in need of real calibration. The structure … is durable; the
numbers are not."* `r` must list **every scored task** and `expected_aging_slope` **every
monitored band** before those arms cover them (skip-on-unconfigured, §8).

**Face-validity check (not clinical validation).**
`services/analytics/eval_longitudinal.py` drives synthetic monitoring histories through the
*real* `detection.py` and reports the CONFIRM_CONSECUTIVE counterfactual. It is explicitly
labelled *design verification + face validity only* — the "decliners" and "stable" people are
simulated, not diagnosed. Its purpose is to show the detector flags genuine fallers, seldom
flags stable people, and that requiring two consecutive breaches materially cuts false
alarms. Real operating characteristics require labeled clinical outcomes, which do not exist
in this path.

### 10.2 `monitoring.v0_1.json` — clinic-side retest cadence + patient-detail heuristic

A **separate, simpler** placeholder used by the clinic/clinician patient-detail view
(`patientDetailPayload`, `app.ts:316-407`), *not* by the analytics RCI/slope engine.
`version v0_1`, `status: placeholder`.

| Constant | Value | Role |
|---|---|---|
| `intervalDaysByBand` | `{low:365, some:180, elevated:90}` | retest cadence by risk band |
| `minIntervalDays` | 90 | floor guarding early-retest practice effects |
| `dueSoonWindowDays` | 14 | "due soon" window |
| `reliableChange` | `{recallDropPoints:2, postProbRisePct:10, confirmConsecutive:2}` | patient-detail "confirmed decline" heuristic |
| `inconsistentSpreadPct` | 30 | model-risk spread (pp, max−min) that flags inconsistent sessions → interpret with caution / re-test |

Its `reliableChange` is a **PLACEHOLDER heuristic explicitly labelled "NOT a calibrated
Reliable Change Index"** (`monitoring.v0_1.json:8`): it flags a sustained recall drop
(≥2 points) or post-probability rise (≥10pp) confirmed across the last
`confirmConsecutive` visits. This is a lightweight trend flag for the clinic timeline view;
the rigorous within-person statistics of §5–§8 live in the analytics engine. Both are
placeholders pending clinical sign-off; keeping them separate lets the clinic UI ship a
simple trend cue without waiting on the full detector's calibration.

---

## 11. Limitations, open items, and sign-off gates

Written for a reviewer who will (rightly) push back:

1. **No trained model, no accuracy claim.** The detector is a transparent statistical test
   suite. There is no ML in this path; no sensitivity/specificity/AUC is claimed. The
   synthetic harness (§10.1) demonstrates *machinery*, not performance.
2. **Every constant is a placeholder** pending calibration on labeled outcomes
   (NACC / ADNI / OASIS mapped, or the platform's own prospective consented outcomes) and
   clinical review. The `r` values, aging slopes, practice curve, SD floor, `Z_CRIT`,
   weights, and tier thresholds are all provisional. The `decline_tier_thresholds` mapping
   is not even in the source doc and needs clinical sign-off.
3. **Covariates captured but not yet adjusted.** `session_covariates` (sleep, mood, time of
   day, illness, careless responding) are stored but the detector does not yet regress them
   out; a bad-sleep session that clears the quality gate can still perturb *z*. The
   confirmation rule is the current mitigation.
4. **Speech is unvalidated in the conversational condition** and is therefore down-weighted
   (`w=0.5`, `r=0.7`); do not rely on it until Phase 0's conversational-audio validation
   lands.
5. **Cadence/window constants are advisory.** `BURNIN_WINDOW_DAYS` and `cadence_days` are not
   enforced by the detector; the scheduler layer that would enforce them is not wired here.
6. **Practice curve is a closed form, not a fit.** `residual_practice` carries an explicit
   TODO to replace the analytic curve with a fit on real retest data.
7. **`within_person_z` on `task_results` is not yet populated by the write path.** The
   detector computes *z* in-memory; the schema column exists for future persistence.
8. **`FORCE` RLS is currently inert.** Migration `0023` is a no-op on the deployed
   `bypassrls` connection (its own header says so); the live firewall guarantee is privilege
   exclusion + the `withPrincipal` set-role invariant, not `FORCE`.
9. **Two configs, one discipline.** The analytics engine (`detection.v0_1.json`) and the
   clinic heuristic (`monitoring.v0_1.json`) are independent placeholders; a reviewer
   should sign each off separately and should not read one as validating the other.
10. **No imaging/EEG, ever.** This model never ingests or analyzes FDG-PET, MRI/CT, or EEG;
    those are the downstream confirmatory tools a `decline_event` routes *toward*, outside the
    confidentiality firewall (`CLAUDE.md` scope).

The invariant to preserve across all future calibration: **the shape stays (own baseline →
RCI/slope → confirm across consecutive valid sessions → route to a human), unconfigured arms
skip rather than guess, and the firewall (employer structurally cannot read any of these
rows) is never relaxed.**
