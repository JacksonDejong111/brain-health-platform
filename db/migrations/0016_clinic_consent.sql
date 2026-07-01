-- 0016_clinic_consent.sql
-- GDPR consent for the patient screening (special-category health data, Art. 9 -> explicit consent).
-- The consent the patient gave is stored ON the screening as a versioned record: whether they
-- accepted (required to proceed), whether they opted in to secondary/de-identified use (optional),
-- the exact copy version they saw, and when. Same firewall as the rest of clinic_screenings.

alter table clinic_screenings add column if not exists consent jsonb;
