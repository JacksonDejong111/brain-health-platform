-- 0001_init.sql
-- Schema for the dementia screening + longitudinal-monitoring system.
-- Tables marked [§3] are transcribed from longitudinal-data-model §3.
-- Tables marked [arch] are the cross-cutting tables system-architecture §6-7 requires.
-- Targets Postgres / Supabase. RLS policies live in db/policies (applied in Supabase).

-- gen_random_uuid() is built into Postgres 13+ core (and PGlite); no extension needed.

-- =============================================================================
-- [§3] A monitored individual. Links to the intake risk profile from Part 1.
-- =============================================================================
create table if not exists participants (
  id                  uuid primary key default gen_random_uuid(),
  created_at          timestamptz not null default now(),
  auth_user_id        uuid,                                -- Supabase auth.users id; the RLS ownership key (FK added in Supabase)
  age_band            text not null,                       -- e.g. '75-79'; 'below-55' for the §3 exception case
  education_years     int,                                 -- adjusts task cutoffs; confound control
  target              text not null default 'mci',         -- 'mci' | 'dementia'
  intake_pretest_prob numeric,                             -- carried from Part 1
  monitoring_status   text not null default 'baseline',    -- baseline | active | paused | routed
  informant_present   boolean not null default false
);

-- =============================================================================
-- [arch §4.1] Intake/screening result — the synchronous Part-1 outcome and the
-- seed of the calibration dataset (arch §6: outcomes captured against intake).
-- Distinct from monitoring `sessions` below; one per intake run.
-- =============================================================================
create table if not exists screening_results (
  id              uuid primary key default gen_random_uuid(),
  participant_id  uuid not null references participants(id) on delete cascade,
  created_at      timestamptz not null default now(),
  config_version  text,                                    -- which scoring config produced this
  intake          jsonb not null,                          -- the raw scored intake (calibration input)
  target          text not null,
  test            text not null,
  pretest_prob    numeric not null,
  test_positive   boolean,                                 -- null until the cognitive-test result is in
  posttest_prob   numeric,
  routed_tier     int,                                     -- 0..3, once scored
  low_confidence  boolean not null default false,          -- no informant available
  mood_flag       boolean not null default false,          -- PHQ-2 positive
  status          text not null default 'awaiting_test'    -- awaiting_test | scored
);
create index if not exists screening_results_participant_idx on screening_results(participant_id);

-- =============================================================================
-- [§3] Rotating parallel forms — the core practice-effect mitigation.
-- Each session draws stimuli from a form the participant has seen least recently.
-- =============================================================================
create table if not exists test_forms (
  id        uuid primary key default gen_random_uuid(),
  task      text not null,                                 -- 'clock_draw' | 'delayed_recall' | ...
  form_key  text not null,                                 -- identifies the specific stimulus set
  payload   jsonb not null,                                -- the actual word list / prompt / targets
  unique (task, form_key)
);

-- =============================================================================
-- [§3] One administration sitting. May contain several task_results.
-- =============================================================================
create table if not exists sessions (
  id                uuid primary key default gen_random_uuid(),
  participant_id    uuid not null references participants(id) on delete cascade,
  started_at        timestamptz not null default now(),
  completed_at      timestamptz,
  sequence_index    int not null,                          -- 1,2,3... per participant
  phase             text not null,                         -- 'burnin' | 'monitoring'
  quality_status    text not null default 'pending',       -- pending | valid | discarded
  quality_reason    text,                                  -- why discarded, if so
  device            text,                                  -- phone | tablet | web
  is_baseline_input boolean not null default false         -- did this session feed the baseline?
);
create index if not exists sessions_participant_idx on sessions(participant_id);

-- =============================================================================
-- [§3] Raw + scored result for one task within a session.
-- =============================================================================
create table if not exists task_results (
  id               uuid primary key default gen_random_uuid(),
  session_id       uuid not null references sessions(id) on delete cascade,
  task             text not null,
  form_id          uuid references test_forms(id),         -- which parallel form was used
  raw_score        numeric not null,
  max_score        numeric not null,
  response_time_ms int,
  features         jsonb,                                  -- stroke dynamics, acoustic/linguistic features, etc.
  within_person_z  numeric                                 -- filled once baseline exists
);
create index if not exists task_results_session_idx on task_results(session_id);

-- =============================================================================
-- [§3] Per-session state covariates. Confounds that move scores without cognition changing.
-- =============================================================================
create table if not exists session_covariates (
  session_id      uuid primary key references sessions(id) on delete cascade,
  sleep_quality   int,                                     -- self-rated 1-5
  time_of_day     text,                                    -- morning | afternoon | evening
  self_rated_mood int,                                     -- 1-5
  interrupted     boolean,
  acute_illness   boolean,
  careless_flag   boolean                                  -- derived: implausibly fast / patterned responding
);

-- =============================================================================
-- [§3] Established personal baseline, per participant per task.
-- =============================================================================
create table if not exists baselines (
  id             uuid primary key default gen_random_uuid(),
  participant_id uuid not null references participants(id) on delete cascade,
  task           text not null,
  baseline_mean  numeric not null,
  baseline_sd    numeric not null,                         -- this person's own variability
  n_sessions     int not null,                             -- how many valid sessions fed it
  established_at timestamptz not null default now(),
  unique (participant_id, task)
);

-- =============================================================================
-- [§3] A confirmed decline detection and its routing.
-- =============================================================================
create table if not exists decline_events (
  id                  uuid primary key default gen_random_uuid(),
  participant_id      uuid not null references participants(id) on delete cascade,
  detected_at         timestamptz not null default now(),
  method              text not null,                       -- 'rci' | 'slope' | 'both'
  composite_z         numeric not null,                    -- magnitude at detection
  confirming_sessions uuid[] not null,                     -- the consecutive sessions that breached
  routed_tier         int,                                 -- maps to Part 1 routing tiers
  status              text not null default 'open'         -- open | acknowledged | clinician_notified
);
create index if not exists decline_events_participant_idx on decline_events(participant_id);

-- =============================================================================
-- [arch §6] Versioned config — the single source of truth for every statistical
-- constant. The runtime reads the `active` row; calibration emits `shadow` rows.
-- =============================================================================
create table if not exists config_versions (
  id         uuid primary key default gen_random_uuid(),
  version    text not null,
  target     text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now(),
  status     text not null default 'draft',                -- draft | shadow | active | retired
  unique (version, target)
);

-- =============================================================================
-- [arch §7] Consent records are first-class data, versioned with the consent
-- text shown. Health data never leaves to a clinician without explicit, per-event consent.
-- =============================================================================
create table if not exists consent_records (
  id             uuid primary key default gen_random_uuid(),
  participant_id uuid not null references participants(id) on delete cascade,
  granted_at     timestamptz not null default now(),
  scope          text not null,                            -- 'longitudinal_storage' | 'clinician_share' | ...
  consent_text   text not null,                            -- the exact wording shown to the user
  recipient      text,                                     -- explicit clinician/endpoint chosen by the user, if any
  revoked_at     timestamptz
);
create index if not exists consent_records_participant_idx on consent_records(participant_id);

-- =============================================================================
-- [arch §7] Audit log: every consent grant, clinician delivery, config promotion.
-- =============================================================================
create table if not exists audit_log (
  id          uuid primary key default gen_random_uuid(),
  at          timestamptz not null default now(),
  actor       text,                                        -- user id / system / clinician id
  action      text not null,                               -- 'consent_grant' | 'clinician_delivery' | 'config_promotion' | ...
  entity      text,                                        -- table/entity affected
  entity_id   uuid,
  detail      jsonb
);
