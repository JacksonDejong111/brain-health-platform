-- 0021_audit_no_truncate.sql
-- Audit fix M6: the append-only guard (0017) blocks UPDATE and DELETE, but a row-level trigger does NOT
-- fire on TRUNCATE — so `truncate audit_log` on the owner/service connection could still wipe the
-- tamper-evident compliance record. Add a statement-level BEFORE TRUNCATE trigger that rejects it too,
-- closing the last way to silently erase the audit trail.

create or replace function app.audit_log_no_truncate() returns trigger
  language plpgsql as $$
begin
  raise exception 'audit_log is append-only (no truncate)';
end $$;

drop trigger if exists audit_log_no_truncate on audit_log;
create trigger audit_log_no_truncate before truncate on audit_log
  for each statement execute function app.audit_log_no_truncate();
