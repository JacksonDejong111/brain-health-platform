// One-shot Supabase setup for the brain-health platform — runs over a DIRECT postgres connection
// (the same DATABASE_URL used for migrations), NOT the dashboard SQL editor. The editor runs in a
// restricted context that denies CREATE on `public`; a direct connection as `postgres` has full
// rights, so this just works.
//
// Run AFTER `npm run db:migrate` and AFTER creating the three demo users in Authentication → Add user.
//
//   $env:DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres'
//   node scripts/setup-supabase.mjs
//
// Idempotent: safe to run again.
//
// NOTE on the "Connection terminated unexpectedly" you saw: granting a role to the role you're
// connected as (postgres) makes Supabase's pooler hang up the socket — but the GRANT commits first.
// So we run that grant on a throwaway connection, swallow the drop, then RECONNECT and verify it
// actually stuck before continuing.

import pkg from "pg";
const { Client } = pkg;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first (the 5432 session-pooler string).");
  process.exit(1);
}

const TENANT_ID = "22222222-2222-2222-2222-222222222222"; // employee + employer share one tenant
const CLINICIAN_ID = "clinician-001"; // must match FAST_TRACK_CLINICIAN_ID on Railway
// Verify the server's TLS cert (Supabase presents a valid public cert) — prevents a MITM on this
// admin connection. Escape hatch: PGSSL_NO_VERIFY=1 for a self-signed/proxy setup only.
const ssl = { rejectUnauthorized: process.env.PGSSL_NO_VERIFY !== "1" };

const HOOK_SQL = `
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

  if meta ? 'app_role' then
    claims := jsonb_set(claims, '{app_role}', meta -> 'app_role');
  end if;
  if meta ? 'tenant_id' then
    claims := jsonb_set(claims, '{tenant_id}', meta -> 'tenant_id');
  end if;
  if meta ? 'clinician_id' then
    claims := jsonb_set(claims, '{clinician_id}', meta -> 'clinician_id');
  end if;

  return jsonb_set(event, '{claims}', claims);
end;
$$;`;

function newClient() {
  const c = new Client({ connectionString: url, ssl });
  c.on("error", () => {}); // absorb async pooler drops so they don't crash the process
  return c;
}

const isDrop = (e) => /terminat|reset|ECONNRESET|socket|closed/i.test(String(e && e.message));

async function grantRolesTolerant() {
  const c = newClient();
  try {
    await c.connect();
    await c.query(`grant app_employee, app_employer, app_clinician to current_user`);
    console.log("   grant issued cleanly.");
  } catch (e) {
    if (isDrop(e)) console.log("   (pooler dropped the socket after the grant — expected; it still commits)");
    else throw e;
  } finally {
    try { await c.end(); } catch { /* ignore */ }
  }
}

async function setMeta(c, email, meta) {
  const r = await c.query(
    `update auth.users
        set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || $2::jsonb
      where email = $1`,
    [email, JSON.stringify(meta)],
  );
  if (r.rowCount === 1) console.log(`   ${email}: role set`);
  else console.warn(`   ${email}: ${r.rowCount} rows matched — create this user in Authentication → Add user, then re-run.`);
}

async function main() {
  console.log("1. Granting firewall roles to the connecting user (tolerating the known pooler drop)...");
  await grantRolesTolerant();

  // Everything else runs on a fresh, stable connection (these statements don't change our own role).
  const c = newClient();
  await c.connect();

  const v = await c.query(
    `select pg_has_role('app_employee','MEMBER') as e,
            pg_has_role('app_employer','MEMBER') as p,
            pg_has_role('app_clinician','MEMBER') as cl`,
  );
  const { e, p, cl } = v.rows[0];
  console.log(`   membership check -> employee:${e} employer:${p} clinician:${cl}`);
  if (!e || !p || !cl) {
    console.warn("   WARNING: the grant did NOT stick. Stop and tell the assistant — we'll switch to the direct connection.");
  } else {
    console.log("   grant confirmed.\n");
  }

  console.log("2. Syncing governance settings (k-anonymity floor)...");
  await c.query(
    `insert into app.settings (key, value) values ('min_aggregate_cell', 5)
       on conflict (key) do update set value = excluded.value`,
  );
  console.log("   done.\n");

  console.log("3. Installing the custom access token hook...");
  await c.query(HOOK_SQL);
  await c.query(`grant execute on function public.custom_access_token_hook(jsonb) to supabase_auth_admin;`);
  await c.query(`revoke execute on function public.custom_access_token_hook(jsonb) from authenticated, anon, public;`);
  console.log("   done.\n");

  console.log("4. Creating the demo tenant...");
  await c.query(`insert into tenants (id, name) values ($1, 'Demo Co') on conflict (id) do nothing`, [TENANT_ID]);
  console.log(`   tenant ${TENANT_ID} ready.\n`);

  console.log("5. Setting roles on the three demo users...");
  await setMeta(c, "employee@demo.co", { app_role: "employee", tenant_id: TENANT_ID });
  await setMeta(c, "employer@demo.co", { app_role: "employer_admin", tenant_id: TENANT_ID });
  await setMeta(c, "clinician@demo.co", { app_role: "clinician", clinician_id: CLINICIAN_ID });

  console.log("6. Confirming the demo users' emails (so password sign-in is allowed)...");
  const cf = await c.query(
    `update auth.users
        set email_confirmed_at = coalesce(email_confirmed_at, now())
      where email in ('employee@demo.co', 'employer@demo.co', 'clinician@demo.co')`,
  );
  console.log(`   ${cf.rowCount} user(s) confirmed.`);

  await c.end();
  console.log("\nDone. Next: enable the hook (Authentication → Hooks → Custom Access Token → select custom_access_token_hook).");
}

main().catch((err) => {
  console.error("Setup failed:", err.message);
  process.exit(1);
});
