-- 0007_referral_acknowledgements.sql
-- Closes the clinician handoff loop: when a clinician reviews a consented referral they
-- acknowledge it, which (a) is recorded here so the portal can show acknowledged state, and
-- (b) is written to audit_log as a `clinician_delivery` event (Brief constraint 10).
--
-- HEALTH-DATA-ADJACENT: references a participant. Same firewall posture — employer gets ZERO
-- privilege; a clinician reads only acknowledgements for participants who consented to THEM;
-- the participant can read acknowledgements on their own data (transparency). Rows are
-- WRITTEN by the trusted service connection only (no INSERT grant to any app role).

create table if not exists referral_acknowledgements (
  id              uuid primary key default gen_random_uuid(),
  participant_id  uuid not null references participants(id) on delete cascade,
  clinician_id    text not null,                            -- the clinician who acknowledged
  acknowledged_at timestamptz not null default now(),
  note            text
);
create index if not exists referral_ack_participant_idx on referral_acknowledgements(participant_id);

alter table referral_acknowledgements enable row level security;
grant select on referral_acknowledgements to app_employee, app_clinician;
-- Employer: NO grant (structural exclusion).

-- Clinician: sees acknowledgements only for participants consented to them, and only their own.
drop policy if exists referral_ack_clinician_consented on referral_acknowledgements;
create policy referral_ack_clinician_consented on referral_acknowledgements
  for select to app_clinician
  using (
    app.clinician_has_consent(participant_id)
    and app.jwt_clinician() is not null
    and clinician_id = app.jwt_clinician()
  );

-- Employee: sees acknowledgements on their own data.
drop policy if exists referral_ack_employee_self on referral_acknowledgements;
create policy referral_ack_employee_self on referral_acknowledgements
  for select to app_employee using (app.is_owner(participant_id));
