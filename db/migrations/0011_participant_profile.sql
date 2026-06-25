-- 0011_participant_profile.sql
-- One-time demographic profile (UX: capture the STABLE facts once and reuse them, so the
-- conversation stops re-asking date of birth / sex / education every session). `education_years`
-- and `age_band` already exist; add date of birth (the precise source for the age band) and sex.
-- Health data — same firewall as the rest of participants (RLS already applies to the table).

alter table participants add column if not exists date_of_birth date;
alter table participants add column if not exists sex text;
