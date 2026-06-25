-- 0006_speech_samples.sql
-- Spec Amendments v3 §3/§4: passive conversational speech as a consented, repeatable
-- longitudinal signal. The chatbot dialogue is itself a speech/language sample; with
-- explicit consent it's captured and run through the Phase 0 feature pipeline to yield
-- both an LR_speech (§2 fusion) and a within-person speech_z (§4 longitudinal stream).
--
-- HEALTH DATA: same firewall as every other PHI table — employer gets zero privilege,
-- RLS scopes to the owning participant, clinician access is consent-gated.

create table if not exists speech_samples (
  id              uuid primary key default gen_random_uuid(),
  participant_id  uuid not null references participants(id) on delete cascade,
  session_id      uuid references sessions(id),            -- null if from an ad-hoc conversation
  conversation_id uuid,                                    -- links to chat_transcripts when from chat
  captured_at     timestamptz not null default now(),
  consented       boolean not null default false,          -- no passive analysis without explicit opt-in
  features        jsonb,                                   -- acoustic + linguistic (Phase 0 extractors)
  speech_z        numeric,                                 -- within-person z vs the person's speech baseline
  quality_status  text not null default 'pending'          -- valid | discarded (+ reason)
);
create index if not exists speech_samples_participant_idx on speech_samples(participant_id);

-- Firewall: bring speech_samples under the same RLS as the other PHI tables (§3).
alter table speech_samples enable row level security;
grant select on speech_samples to app_employee;
-- Employer: NO grant (structural exclusion). Clinician: not granted raw speech (consented
-- referral carries the structured result, not raw audio/features).
drop policy if exists speech_samples_employee_self on speech_samples;
create policy speech_samples_employee_self on speech_samples
  for select to app_employee using (app.is_owner(participant_id));
