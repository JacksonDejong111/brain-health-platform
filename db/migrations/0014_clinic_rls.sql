-- 0014_clinic_rls.sql
-- Bring the clinical-product PHI tables (clinic_screenings, patients) under the SAME data-layer
-- confidentiality firewall as every other PHI table (brief constraint 1). Before this they had NO
-- row-level security and NO role model: access was gated ONLY by an in-handler
-- `where clinician_id = <claim>` over the trusted (RLS-bypassing) service connection — i.e. enforced
-- at the app layer, exactly the failure mode the firewall was written to prevent. Now the DATA layer
-- enforces it: a clinician can SELECT only their own rows, and the employer/employee roles get ZERO
-- privilege (structural exclusion). Reads run AS the clinician (withPrincipal), so RLS is live;
-- writes stay on the trusted service connection under the SELECT-only grant model used everywhere.
--
-- `clinician_id` is the free-text clinician claim (app.jwt_clinician()), mirroring the clinician-scoped
-- policy on referral_acknowledgements (0007). RLS is ENABLE (not FORCE) so the table-owner service
-- connection still performs writes/backfills — the same convention as the other PHI tables.

alter table clinic_screenings enable row level security;
alter table patients enable row level security;

-- Only the clinician role may read; employer + employee get NO grant at all (structural exclusion).
grant select on clinic_screenings to app_clinician;
grant select on patients to app_clinician;

drop policy if exists clinic_screenings_clinician_own on clinic_screenings;
create policy clinic_screenings_clinician_own on clinic_screenings
  for select to app_clinician
  using (app.jwt_clinician() is not null and clinician_id = app.jwt_clinician());

drop policy if exists patients_clinician_own on patients;
create policy patients_clinician_own on patients
  for select to app_clinician
  using (app.jwt_clinician() is not null and clinician_id = app.jwt_clinician());
