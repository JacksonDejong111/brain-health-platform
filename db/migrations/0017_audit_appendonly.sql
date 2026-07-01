-- 0017_audit_appendonly.sql
-- Make the audit trail tamper-evident: audit_log becomes APPEND-ONLY. A trigger blocks UPDATE and
-- DELETE for every role (including the service/owner connection that writes it), so the compliance
-- record cannot be silently rewritten after the fact — a standard health-data audit expectation.
-- (Data-retention purges never touch audit_log; audit is retained independently of PHI.)

create or replace function app.audit_log_immutable() returns trigger
  language plpgsql as $$
begin
  raise exception 'audit_log is append-only (no update/delete)';
end $$;

drop trigger if exists audit_log_no_mutate on audit_log;
create trigger audit_log_no_mutate before update or delete on audit_log
  for each row execute function app.audit_log_immutable();

-- Indexes for compliance review (by actor, and recent-first).
create index if not exists audit_log_actor_at_idx on audit_log (actor, at desc);
create index if not exists audit_log_at_idx on audit_log (at desc);
