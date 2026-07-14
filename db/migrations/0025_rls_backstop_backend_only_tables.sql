-- 0025_rls_backstop_backend_only_tables.sql
-- Audit fix L5 (+ backstop for M10): enable ROW LEVEL SECURITY on the backend-only tables that today
-- are protected ONLY by the absence of app-role grants. With RLS enabled and NO policy, the default is
-- deny-all, so if a future migration ever accidentally GRANTs an app role SELECT on one of these, the
-- rows still don't leak (a grant without a matching policy returns nothing).
--
-- These five tables are service-connection-only: audit_log + calibration_samples are written/read by the
-- trusted backend jobs (the firewall tests already assert every app role is denied SELECT on audit_log);
-- organizations / clinician_org / clinician_profiles hold clinician-PII / org rosters and are read only on
-- the service connection (no app-role grants exist — audit M10). So enabling RLS here changes nothing
-- today: the service/owner connection has rolbypassrls (or is owner-exempt) and keeps working, and the
-- app roles were already denied by the missing grant. It is purely a structural backstop, like 0023.

alter table audit_log            enable row level security;
alter table calibration_samples  enable row level security;
alter table organizations        enable row level security;
alter table clinician_org        enable row level security;
alter table clinician_profiles   enable row level security;
