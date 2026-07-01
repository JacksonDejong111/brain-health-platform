-- 0018_consent_withdrawal.sql
-- GDPR right to withdraw consent (Art. 7(3)). Records that a patient has withdrawn consent for the
-- clinical product. Withdrawal is recorded at the PATIENT level (spans their screenings) and, per
-- the consent copy, is actioned by the clinic; the timestamp here is the auditable record of it.
-- Downstream: withdrawn patients must be excluded from any secondary/de-identified use.

alter table patients add column if not exists consent_withdrawn_at timestamptz;
