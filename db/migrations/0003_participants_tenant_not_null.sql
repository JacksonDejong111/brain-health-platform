-- 0003_participants_tenant_not_null.sql
-- Harden the multi-tenant invariant: every participant belongs to a tenant (CLAUDE.md
-- constraint: "participants belonging to a tenant"). The intake flow now threads tenant
-- context from the verified principal, so the column can be made mandatory.
--
-- Safe on a fresh DB (no rows). On a populated DB, backfill participants.tenant_id before
-- applying. (greenfield: there is no production data yet.)
alter table participants alter column tenant_id set not null;
