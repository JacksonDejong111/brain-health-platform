-- 0020_patient_disposition.sql
-- Capture the CLINICIAN'S decision per patient: did they reassure (keep out of clinic) or invite the
-- patient in? This is the labeled outcome the software exists to get right — the input the calibration
-- loop needs to turn the placeholder likelihood-ratios/cutoffs into measured NPV/specificity, and to
-- demonstrate the visit-reduction. Firewalled like the rest of the clinic tables (org-scoped in-handler).

alter table patients add column if not exists disposition text;         -- e.g. 'reassured' | 'invited'
alter table patients add column if not exists disposition_note text;
alter table patients add column if not exists disposition_by text;      -- clinician id who recorded it
alter table patients add column if not exists disposition_at timestamptz;
