-- 0019_clinician_profiles.sql
-- Clinician profile (display name, credentials, license number) stored SERVER-SIDE, keyed by the
-- clinician id. Previously this lived only in the browser's localStorage, so a shared hospital
-- workstation showed the last user's name and reports had no reliable author. Backend-only table
-- (no app-role grants); the API gates access to a clinician's OWN profile by their token claim.

create table if not exists clinician_profiles (
  clinician_id text primary key,
  display_name text,
  credentials  text,
  license_no   text,
  updated_at   timestamptz not null default now()
);
