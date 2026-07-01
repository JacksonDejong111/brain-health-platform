-- Longitudinal monitoring: group a person's repeat screenings under one patient, so the clinician
-- can see change over time and when the next screening is due. Backend-only access like
-- clinic_screenings (no app-role grants; routes gate by clinician_id).

create table if not exists patients (
  id            uuid primary key default gen_random_uuid(),
  clinician_id  text not null,
  label         text not null,                 -- name/initials (clinic-side only)
  dob           date,                          -- drives the age-band prior
  interval_days integer,                        -- clinician override for retest cadence (null = band default)
  archived      boolean not null default false,
  created_at    timestamptz not null default now()
);
create index if not exists patients_clinician_idx on patients (clinician_id, created_at desc);

-- Each screening (first visit or a retest) belongs to one patient = their timeline.
alter table clinic_screenings add column if not exists patient_id uuid;

-- Backfill: one patient per existing screening (reuse the screening's own id as the patient id, so the
-- mapping is exact and 1:1). New retests will attach to the same patient going forward.
insert into patients (id, clinician_id, label, dob, created_at)
  select id, clinician_id, patient_label, patient_dob, created_at
  from clinic_screenings
  where patient_id is null
  on conflict (id) do nothing;
update clinic_screenings set patient_id = id where patient_id is null;

-- Guarded so the whole migration set stays re-runnable: ALTER TABLE ADD CONSTRAINT has no
-- IF NOT EXISTS, and the runner re-applies every file, so add the FK only if it's not already there.
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'clinic_screenings_patient_fk') then
    alter table clinic_screenings
      add constraint clinic_screenings_patient_fk foreign key (patient_id) references patients (id) on delete cascade;
  end if;
end $$;
alter table clinic_screenings alter column patient_id set not null;
create index if not exists clinic_screenings_patient_idx on clinic_screenings (patient_id);
