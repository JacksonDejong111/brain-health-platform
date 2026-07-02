-- Supabase Custom Access Token Hook — injects the platform's PRODUCT claims into every
-- issued access token, so the Node API's verifier (services/api/server/src/auth.ts) can map
-- a token to a Principal.
--
-- WHY THIS EXISTS: a stock Supabase Auth JWT has `role: "authenticated"` (a Postgres role,
-- reserved by Supabase) and NO tenant/clinician info. Our verifier needs the product role and
-- those ids. We must NOT overload `role` (Supabase/PostgREST use it), so we emit `app_role`
-- plus `tenant_id` / `clinician_id`, read from the user's app_metadata (server-controlled —
-- a user cannot set their own app_metadata, unlike user_metadata).
--
-- SUPABASE-ONLY: references auth.users + supabase_auth_admin, so this is NOT a migration
-- (it would fail on the PGlite test harness). Apply it via the SQL Editor, then enable it in
-- Dashboard → Authentication → Hooks → "Custom Access Token" → select this function.
--
-- SET a user's claims first (example), e.g. in the SQL Editor or from your admin backend:
--   update auth.users
--      set raw_app_meta_data =
--          raw_app_meta_data
--          || jsonb_build_object('app_role','employee',
--                                'tenant_id','<tenant-uuid>')
--    where id = '<auth-user-uuid>';
-- (employer_admin: app_role + tenant_id; clinician: app_role + clinician_id;
--  org_admin: app_role + org_id — the organization whose audit/membership they administer.)

create or replace function public.custom_access_token_hook(event jsonb)
returns jsonb
language plpgsql
stable
as $$
declare
  claims jsonb := coalesce(event -> 'claims', '{}'::jsonb);
  meta   jsonb;
begin
  select raw_app_meta_data into meta
    from auth.users
   where id = (event ->> 'user_id')::uuid;
  meta := coalesce(meta, '{}'::jsonb);

  -- Only inject claims that are actually set on the user (no nulls in the token).
  if meta ? 'app_role' then
    claims := jsonb_set(claims, '{app_role}', meta -> 'app_role');
  end if;
  if meta ? 'tenant_id' then
    claims := jsonb_set(claims, '{tenant_id}', meta -> 'tenant_id');
  end if;
  if meta ? 'clinician_id' then
    claims := jsonb_set(claims, '{clinician_id}', meta -> 'clinician_id');
  end if;
  if meta ? 'org_id' then
    claims := jsonb_set(claims, '{org_id}', meta -> 'org_id');
  end if;

  -- ---- JIT provisioning template (SSO) — OPTIONAL, IdP-specific; commented out by default ----
  -- When a hospital's IdP asserts group/role/org claims, you can map them to product claims here on
  -- first login instead of setting app_metadata by hand. Adapt the source claim names to the IdP.
  -- Example (uncomment + edit): treat an IdP "groups" array as the product role + org.
  --   if not (meta ? 'app_role') and (event #> '{claims,groups}') ? 'dementia-clinician' then
  --     claims := jsonb_set(claims, '{app_role}', '"clinician"');
  --     claims := jsonb_set(claims, '{clinician_id}', to_jsonb(event ->> 'user_id'));
  --     -- resolve org from the IdP's org/domain claim, e.g. a lookup table you maintain:
  --     -- claims := jsonb_set(claims, '{org_id}', to_jsonb((select org_id from clinician_org ...)));
  --   end if;
  -- NOTE: prefer persisting the resolved values back to raw_app_meta_data from your admin backend so
  -- the mapping is auditable + stable, rather than re-deriving from IdP claims on every token issue.

  return jsonb_set(event, '{claims}', claims);
end;
$$;

-- The Auth server calls the hook as supabase_auth_admin, which already owns the `auth` schema
-- (so it can read auth.users) and already has access to `public`. The ONLY grant that needs your
-- privileges is EXECUTE on the function.
--
-- Do NOT add `grant usage on schema public to supabase_auth_admin` or `grant select on auth.users
-- to supabase_auth_admin`: in the Supabase SQL Editor the `postgres` role can CREATE objects in
-- `public` but is not allowed to grant schema-level privileges on it, so those lines fail with
-- "42501: permission denied for schema public" (and roll back the whole script). They are also
-- unnecessary — supabase_auth_admin already has that access.
grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;

-- The hook must NOT be callable by end users.
revoke execute on function public.custom_access_token_hook(jsonb) from authenticated, anon, public;
