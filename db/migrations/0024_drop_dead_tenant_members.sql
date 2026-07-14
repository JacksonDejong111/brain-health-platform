-- 0024_drop_dead_tenant_members.sql
-- Audit fix L29: remove the dead `tenant_members` table.
--
-- It was created in 0002 to map employer-admin principals to a tenant, but the design that shipped
-- instead carries the employer-admin's tenancy in the JWT `tenant_id` claim (set server-side in
-- app_metadata via db/supabase/custom_access_token_hook.sql; see DEPLOY.md Step 3c). Nothing was ever
-- wired to tenant_members: no other table references it, no RLS policy is defined on it, and no code
-- reads or writes it. It is inert schema.
--
-- Safe to drop: because nothing FKs to it, there is no dependent object; and because it never held
-- rows in any real flow (no writer exists), DROP loses no data. IF EXISTS keeps this idempotent and a
-- no-op on any DB where 0002 predates this table or it was already removed.

drop table if exists tenant_members;
