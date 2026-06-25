-- 0002_multitenant_firewall.sql
-- Multi-tenant boundary (tenant = employer) + the CONFIDENTIALITY FIREWALL (CLAUDE.md
-- constraint 1, the highest priority in the system).
--
-- An employer principal must be STRUCTURALLY incapable of reading any individual
-- employee health row. Enforced two ways (defense in depth), both at the data layer:
--   (a) PRIVILEGE: the employer role is granted NOTHING on PHI tables — only the
--       tenant-scoped, small-cell-suppressed aggregate view. A policy bug cannot leak
--       what there is no SELECT privilege to read.
--   (b) RLS: row-level security on every PHI table scopes rows to the owning
--       participant (employee) or a consented clinician.
--
-- Portable: policies read `request.jwt.claims` (Supabase populates it from the JWT;
-- the API/tests set it per-principal with `set_config`/`set local`). The same SQL runs
-- in the PGlite test harness and in Supabase. The owner/service connection bypasses RLS
-- (no FORCE) — that is the trusted backend/service-role path.

-- =============================================================================
-- Tenants (employers) — the new top-level boundary above everything in the specs.
-- =============================================================================
create table if not exists tenants (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  status     text not null default 'active',     -- active | suspended
  created_at timestamptz not null default now()
);

-- participants belong to a tenant.
-- NULLABLE FOR NOW: the intake flow does not yet thread a tenant context (that is Phase 1
-- feature work). HARDEN to NOT NULL once /intake sets tenant_id. The firewall's
-- employee/clinician isolation does not depend on this column; only the employer
-- aggregate view does (and it is seeded with tenant_id in tests).
alter table participants add column if not exists tenant_id uuid references tenants(id);
create index if not exists participants_tenant_idx on participants(tenant_id);

-- Employer-admin principals mapped to a tenant. (Employees are represented by
-- participants.auth_user_id; clinicians are cross-tenant, identified by a JWT clinician_id
-- claim and gated by consent — not tenant members.)
create table if not exists tenant_members (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenants(id),
  auth_user_id uuid not null,
  role         text not null check (role in ('employer_admin')),
  created_at   timestamptz not null default now(),
  unique (tenant_id, auth_user_id)
);

-- =============================================================================
-- JWT claim helpers. Read request.jwt.claims; kept in an `app` schema to avoid
-- clashing with Supabase's built-in auth.* functions.
-- =============================================================================
create schema if not exists app;

create or replace function app.claims() returns json
  language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::json
$$;

create or replace function app.jwt_sub() returns text
  language sql stable as $$ select app.claims() ->> 'sub' $$;

create or replace function app.jwt_tenant() returns uuid
  language sql stable as $$ select nullif(app.claims() ->> 'tenant_id', '')::uuid $$;

create or replace function app.jwt_clinician() returns text
  language sql stable as $$ select app.claims() ->> 'clinician_id' $$;

-- SECURITY DEFINER predicates used inside policies. They run as the function owner so
-- their internal reads bypass RLS (no recursion), while still keying off the caller's
-- JWT claims (GUCs are session/transaction scoped, not role scoped).
create or replace function app.is_owner(p_id uuid) returns boolean
  language sql stable security definer set search_path = public, app as $$
  select exists (
    select 1 from participants p
    where p.id = p_id
      and p.auth_user_id is not null
      and app.jwt_sub() is not null
      and p.auth_user_id::text = app.jwt_sub()
  )
$$;

create or replace function app.clinician_has_consent(p_id uuid) returns boolean
  language sql stable security definer set search_path = public, app as $$
  select exists (
    select 1 from consent_records c
    where c.participant_id = p_id
      and c.scope = 'clinician_share'
      and c.revoked_at is null
      and app.jwt_clinician() is not null
      and c.recipient = app.jwt_clinician()
  )
$$;

-- =============================================================================
-- App roles. NOLOGIN: principals connect via the trusted API/Supabase, which `set role`s
-- to one of these per request based on the verified JWT. Idempotent for Supabase re-runs.
-- =============================================================================
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'app_employee')  then create role app_employee  nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'app_employer')  then create role app_employer  nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'app_clinician') then create role app_clinician nologin; end if;
end $$;

grant usage on schema app to app_employee, app_employer, app_clinician;

-- PHI tables: RLS on. (No FORCE — the owner/service connection bypasses, by design.)
alter table participants       enable row level security;
alter table screening_results  enable row level security;
alter table sessions           enable row level security;
alter table task_results       enable row level security;
alter table session_covariates enable row level security;
alter table baselines          enable row level security;
alter table decline_events     enable row level security;
alter table consent_records    enable row level security;

-- --- PRIVILEGE layer ---------------------------------------------------------
-- Employee: read own health data (RLS scopes the rows).
grant select on participants, screening_results, sessions, task_results,
                 session_covariates, baselines, decline_events, consent_records
  to app_employee;

-- Clinician: read only the referral-relevant tables (RLS scopes by consent).
grant select on participants, screening_results, decline_events, consent_records
  to app_clinician;

-- Employer: NOTHING on any PHI table. Only the aggregate view (granted below).
-- (No grant statement for app_employer on health tables == structural exclusion.)

-- =============================================================================
-- RLS policies (FOR SELECT, per role). Employer has no policies because it has no
-- privilege — it can never reach these tables at all.
-- =============================================================================
-- participants
drop policy if exists participants_employee_self on participants;
create policy participants_employee_self on participants
  for select to app_employee using (app.is_owner(id));
drop policy if exists participants_clinician_consented on participants;
create policy participants_clinician_consented on participants
  for select to app_clinician using (app.clinician_has_consent(id));

-- screening_results
drop policy if exists screening_employee_self on screening_results;
create policy screening_employee_self on screening_results
  for select to app_employee using (app.is_owner(participant_id));
drop policy if exists screening_clinician_consented on screening_results;
create policy screening_clinician_consented on screening_results
  for select to app_clinician using (app.clinician_has_consent(participant_id));

-- decline_events
drop policy if exists decline_employee_self on decline_events;
create policy decline_employee_self on decline_events
  for select to app_employee using (app.is_owner(participant_id));
drop policy if exists decline_clinician_consented on decline_events;
create policy decline_clinician_consented on decline_events
  for select to app_clinician using (app.clinician_has_consent(participant_id));

-- sessions / task_results / session_covariates / baselines — employee self only.
drop policy if exists sessions_employee_self on sessions;
create policy sessions_employee_self on sessions
  for select to app_employee using (app.is_owner(participant_id));

drop policy if exists task_results_employee_self on task_results;
create policy task_results_employee_self on task_results
  for select to app_employee using (
    exists (select 1 from sessions s where s.id = task_results.session_id and app.is_owner(s.participant_id))
  );

drop policy if exists covariates_employee_self on session_covariates;
create policy covariates_employee_self on session_covariates
  for select to app_employee using (
    exists (select 1 from sessions s where s.id = session_covariates.session_id and app.is_owner(s.participant_id))
  );

drop policy if exists baselines_employee_self on baselines;
create policy baselines_employee_self on baselines
  for select to app_employee using (app.is_owner(participant_id));

-- consent_records — employee sees own; clinician sees consents naming them.
drop policy if exists consent_employee_self on consent_records;
create policy consent_employee_self on consent_records
  for select to app_employee using (app.is_owner(participant_id));
drop policy if exists consent_clinician_recipient on consent_records;
create policy consent_clinician_recipient on consent_records
  for select to app_clinician
  using (app.jwt_clinician() is not null and recipient = app.jwt_clinician());

-- =============================================================================
-- Governance settings. The k-anonymity floor lives in /packages/config (single source
-- of truth) and is SYNCED into this table by @dp/db.syncAppSettings() on boot/migrate.
-- The seeded default keeps the view safe even before the first sync.
-- =============================================================================
create table if not exists app.settings (
  key   text primary key,
  value numeric not null
);
insert into app.settings (key, value) values ('min_aggregate_cell', 5)
  on conflict (key) do nothing;

-- SECURITY DEFINER: the aggregate view calls this, and the employer role has no grant
-- on app.settings — definer rights let it read the floor without exposing the table.
create or replace function app.min_aggregate_cell() returns numeric
  language sql stable security definer set search_path = app, public as $$
  select coalesce((select value from app.settings where key = 'min_aggregate_cell'), 5)
$$;

-- =============================================================================
-- Employer aggregate view — the ONLY employer-visible surface. Tenant-scoped to the
-- caller's own tenant (via the JWT claim) and small-cell-suppressed for k-anonymity
-- (floor from app.min_aggregate_cell(), synced from /packages/config).
-- security_invoker=false: the view runs as its owner so it can aggregate the PHI tables
-- the employer role cannot read directly — exposing ONLY counts, never rows.
-- =============================================================================
create or replace view tenant_engagement_metrics
  with (security_invoker = false) as
  with agg as (
    select
      p.tenant_id,
      count(*) as enrolled,
      count(*) filter (where p.monitoring_status in ('active', 'baseline')) as active,
      (select count(*) from sessions s
         join participants pp on pp.id = s.participant_id
        where pp.tenant_id = p.tenant_id) as total_sessions
    from participants p
    where p.tenant_id = app.jwt_tenant()      -- caller sees ONLY their own tenant
    group by p.tenant_id
  )
  select
    tenant_id,
    (enrolled < app.min_aggregate_cell()) as suppressed,
    case when enrolled >= app.min_aggregate_cell() then enrolled end       as enrolled,
    case when enrolled >= app.min_aggregate_cell() then active end         as active,
    case when enrolled >= app.min_aggregate_cell() then total_sessions end as total_sessions
  from agg;

grant select on tenant_engagement_metrics to app_employer;
