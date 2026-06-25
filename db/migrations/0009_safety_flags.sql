-- 0009_safety_flags.sql
-- Safety-Interrupt Layer persistence (Safety-Interrupt spec §5 — "the v1 fix"). A fired safety
-- flag MUST survive into the final disclosure and the clinician handoff; it can never silently
-- vanish because the script moved on. Deterministic flags recompute from the transcript, but
-- LLM-detected flags (and cross-session flags) need to be stored — that's this table.
--
-- HEALTH DATA: safety flags + crisis disclosures are firewalled like every other PHI table
-- (spec §8). Employer gets ZERO privilege; the participant reads their own; a clinician reads
-- only flags for participants consented to them. Rows are WRITTEN by the trusted service only.

create table if not exists safety_flags (
  id              uuid primary key default gen_random_uuid(),
  participant_id  uuid not null references participants(id) on delete cascade,
  category        text not null,                            -- self_harm | acute_neuro | operating_safety | mood_distress
  source          text not null,                            -- deterministic | llm
  stop_intake     boolean not null default false,           -- did this category stop the intake (A/B)
  conversation_id uuid,                                     -- the chat it surfaced in, if any
  created_at      timestamptz not null default now()
);
create index if not exists safety_flags_participant_idx on safety_flags(participant_id);
-- One row per (participant, category): a category persists once; re-disclosure doesn't duplicate.
create unique index if not exists safety_flags_participant_category on safety_flags(participant_id, category);

alter table safety_flags enable row level security;
grant select on safety_flags to app_employee, app_clinician;
-- Employer: NO grant (structural exclusion) — never sees safety flags, in any form.

drop policy if exists safety_flags_employee_self on safety_flags;
create policy safety_flags_employee_self on safety_flags
  for select to app_employee using (app.is_owner(participant_id));

drop policy if exists safety_flags_clinician_consented on safety_flags;
create policy safety_flags_clinician_consented on safety_flags
  for select to app_clinician using (app.clinician_has_consent(participant_id));
