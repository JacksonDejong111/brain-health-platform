-- 0010_calibration.sql
-- Calibration dataset (the calibration loop, first-class per CLAUDE.md). Labeled records link a
-- screening profile's per-signal outcomes to a reference-standard diagnosis, so the placeholder
-- priors / likelihood ratios / cutoffs can be FITTED and versioned (see services/api/scoring
-- calibration.ts) rather than guessed. The fitted output is a candidate (shadow) config pending
-- clinical sign-off — never auto-applied.
--
-- BACKEND-ONLY: like audit_log, this has NO app-role grant and no RLS policy, so no
-- employee/employer/clinician principal can read or write it. Labeled outcome data is sensitive
-- and is handled only by the trusted service / offline calibration job.

create table if not exists calibration_samples (
  id                 uuid primary key default gen_random_uuid(),
  source             text,                                  -- e.g. 'NACC' | 'ADNI' | 'prospective'
  reference_standard text not null,                         -- 'biomarker' | 'clinical_consensus' | ...
  case_status        boolean not null,                      -- the ground-truth label
  signals            jsonb not null default '{}'::jsonb,    -- { cognitive: 'pos', speech: 'neg', ... }
  created_at         timestamptz not null default now()
);
create index if not exists calibration_samples_source_idx on calibration_samples(source);
