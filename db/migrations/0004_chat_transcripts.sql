-- 0004_chat_transcripts.sql
-- Conversational triage transcripts (Brief v2). CHAT TRANSCRIPTS ARE HEALTH DATA — they
-- get the same firewall protections as every other PHI table (constraints 1, 10): the
-- employer role is granted NOTHING on this table (structural exclusion) and RLS scopes
-- rows to the owning participant. Clinicians are NOT granted transcripts — raw conversation
-- is not part of the consented referral summary; only the engine's structured result is.
--
-- The LLM is I/O only (constraint 4): messages are stored here, but the deterministic
-- engine — never the transcript — owns the tier/routing decision.

create table if not exists chat_transcripts (
  id              uuid primary key default gen_random_uuid(),
  participant_id  uuid not null references participants(id) on delete cascade,
  conversation_id uuid not null default gen_random_uuid(),  -- groups messages of one chat
  created_at      timestamptz not null default now(),
  role            text not null check (role in ('user', 'assistant', 'system')),
  content         text not null,
  -- True once PII/PHI in free text has been minimized/redacted per retention policy.
  redacted        boolean not null default false
);
create index if not exists chat_transcripts_participant_idx on chat_transcripts(participant_id);
create index if not exists chat_transcripts_conversation_idx on chat_transcripts(conversation_id);

alter table chat_transcripts enable row level security;

-- Employee: read own transcripts (RLS scopes the rows). Employer: NO grant (firewall).
grant select on chat_transcripts to app_employee;

drop policy if exists chat_transcripts_employee_self on chat_transcripts;
create policy chat_transcripts_employee_self on chat_transcripts
  for select to app_employee using (app.is_owner(participant_id));
