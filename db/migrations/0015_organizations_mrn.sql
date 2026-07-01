-- 0015_organizations_mrn.sql
-- Hospital-grade patient identity. Introduces an ORGANIZATION (hospital/clinic) that patients belong
-- to, a clinician->organization membership, and a medical record number (MRN) that is unique within
-- an organization. This replaces free-text names as the patient identifier and lets clinicians in the
-- same organization share a patient (real hospitals identify by MRN and match to avoid duplicates).
--
-- Backward-compatible: the RLS policy keeps the existing clinician_id path AND adds the org path, so
-- pre-existing tokens/rows (no org) keep working while org membership enables sharing. Membership +
-- org tables are BACKEND-ONLY (no app-role grants, like audit_log); RLS reaches them through a
-- SECURITY DEFINER helper, so the clinician<->org map is never directly readable by a client.

create table if not exists organizations (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  created_at  timestamptz not null default now()
);

-- A clinician (the free-text app.jwt_clinician() claim) belongs to one or more organizations.
create table if not exists clinician_org (
  clinician_id  text not null,
  org_id        uuid not null references organizations(id) on delete cascade,
  created_at    timestamptz not null default now(),
  primary key (clinician_id, org_id)
);
create index if not exists clinician_org_org_idx on clinician_org(org_id);

-- Org scope + MRN on the clinical tables.
alter table patients add column if not exists org_id uuid references organizations(id) on delete cascade;
alter table patients add column if not exists mrn text;
alter table clinic_screenings add column if not exists org_id uuid references organizations(id) on delete cascade;

-- Backfill: give each existing clinician their own organization, stamp it onto their patients +
-- screenings, and record the membership. Preserves current per-clinician isolation (each clinician
-- is alone in their org) while introducing the model; sharing is opt-in by adding a clinician_org row.
do $$
declare c record; new_org uuid;
begin
  for c in (
    select distinct clinician_id from (
      select clinician_id from patients
      union select clinician_id from clinic_screenings
    ) s where clinician_id is not null
  ) loop
    if not exists (select 1 from clinician_org where clinician_id = c.clinician_id) then
      insert into organizations (name) values ('Clinic ' || c.clinician_id) returning id into new_org;
      insert into clinician_org (clinician_id, org_id) values (c.clinician_id, new_org);
    else
      select org_id into new_org from clinician_org where clinician_id = c.clinician_id limit 1;
    end if;
    update patients set org_id = new_org where clinician_id = c.clinician_id and org_id is null;
    update clinic_screenings set org_id = new_org where clinician_id = c.clinician_id and org_id is null;
  end loop;
end $$;

-- MRN is unique within an organization (the patient-matching key). Null MRN is allowed (not every
-- patient is registered with one yet) and does not participate in the uniqueness constraint.
create unique index if not exists patients_org_mrn_uniq on patients (org_id, mrn) where mrn is not null;
create index if not exists patients_org_idx on patients (org_id);
create index if not exists clinic_screenings_org_idx on clinic_screenings (org_id);

-- Does the calling clinician belong to the given organization? SECURITY DEFINER so it can read the
-- backend-only clinician_org map without granting clients access to it. Mirrors app.clinician_has_consent.
create or replace function app.clinician_in_org(p_org uuid) returns boolean
  language sql stable security definer set search_path = app, public as $$
    select p_org is not null
       and app.jwt_clinician() is not null
       and exists (
         select 1 from clinician_org co
          where co.clinician_id = app.jwt_clinician() and co.org_id = p_org
       );
  $$;

-- Re-scope the clinic RLS: a clinician sees a row they created (clinician_id) OR any row in an
-- organization they belong to (org sharing). Replaces the clinician-only policies from 0014.
-- Drop BOTH the old 0014 name and this migration's own name so the whole set stays re-runnable
-- (CREATE POLICY has no IF NOT EXISTS; the runner may re-apply this file during a tracking baseline).
drop policy if exists clinic_screenings_clinician_own on clinic_screenings;
drop policy if exists clinic_screenings_clinician_scope on clinic_screenings;
create policy clinic_screenings_clinician_scope on clinic_screenings
  for select to app_clinician
  using (
    (app.jwt_clinician() is not null and clinician_id = app.jwt_clinician())
    or app.clinician_in_org(org_id)
  );

drop policy if exists patients_clinician_own on patients;
drop policy if exists patients_clinician_scope on patients;
create policy patients_clinician_scope on patients
  for select to app_clinician
  using (
    (app.jwt_clinician() is not null and clinician_id = app.jwt_clinician())
    or app.clinician_in_org(org_id)
  );
