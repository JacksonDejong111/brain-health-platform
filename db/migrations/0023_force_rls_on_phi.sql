-- 0023_force_rls_on_phi.sql
-- Audit fix M2: RLS is ENABLE but was never FORCE on the PHI tables, so the table OWNER role is exempt.
-- FORCE ROW LEVEL SECURITY applies RLS to the owner too -- a structural backstop so that if a PHI read
-- is ever (accidentally) issued on the base connection instead of via withPrincipal, it is still scoped.
--
-- IMPORTANT (verified before shipping): the deployed API connects with a role that has rolbypassrls = true
-- (Supabase's postgres role: rolsuper=false, rolbypassrls=true). A bypassrls role IGNORES RLS entirely --
-- including FORCE -- so on TODAY'S connection these statements are a SAFE NO-OP: they cannot break the
-- trusted writes (audit_log / clinic-repo writes run on that connection and keep bypassing), and they add
-- no protection either. They become ACTIVE only if the app is later moved onto a least-privilege writer
-- role WITHOUT bypassrls (the proper end-state the audit recommends) + scoped write policies. Until then,
-- the real guard is the invariant "every PHI READ goes through withPrincipal (set role app_*)", which the
-- app_* roles (no bypassrls) make RLS-enforced, and which the firewall tests assert.

alter table participants               force row level security;
alter table screening_results          force row level security;
alter table sessions                   force row level security;
alter table task_results               force row level security;
alter table session_covariates         force row level security;
alter table baselines                  force row level security;
alter table decline_events             force row level security;
alter table consent_records            force row level security;
alter table chat_transcripts           force row level security;
alter table speech_samples             force row level security;
alter table referral_acknowledgements  force row level security;
alter table safety_flags               force row level security;
alter table clinic_screenings          force row level security;
alter table patients                   force row level security;
