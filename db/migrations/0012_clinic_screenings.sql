-- Clinical product (doctor + patient, "secure link before the visit"). A clinician registers a
-- patient and gets a one-time token link; the patient completes a structured questionnaire at that
-- link (no login); the scored result lands on the clinician's dashboard.
--
-- Backend-only access, like audit_log: NO app-role grants. The routes gate access in-handler
-- (clinician sees their own rows by clinician_id; the patient step is token-gated). This keeps the
-- new clinical table out of the employer/employee firewall surface entirely.

create table if not exists clinic_screenings (
  id            uuid primary key default gen_random_uuid(),
  clinician_id  text not null,
  patient_label text not null,                 -- name/initials the clinician enters (clinic-side only)
  patient_dob   date,                          -- drives the age-band prior (engine derives the band)
  token         text not null unique,          -- the patient's one-time questionnaire link
  status        text not null default 'invited',  -- invited | completed
  answers       jsonb,                         -- raw questionnaire answers (patient self-report)
  result        jsonb,                         -- engine output: tier, probability, trace ("analysis")
  created_at    timestamptz not null default now(),
  completed_at  timestamptz
);

create index if not exists clinic_screenings_clinician_idx on clinic_screenings (clinician_id, created_at desc);
create index if not exists clinic_screenings_token_idx on clinic_screenings (token);
