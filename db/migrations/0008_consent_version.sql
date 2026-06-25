-- 0008_consent_version.sql
-- Consent text is first-class, versioned data (Brief constraint 10). consent_records already
-- stores the EXACT wording shown (consent_text); this adds the version identifier of that
-- wording (from /packages/config consent-copy) so a record is auditable against a specific,
-- immutable version of the copy — not just free text. Existing rows keep NULL (pre-versioning).

alter table consent_records add column if not exists consent_version text;
