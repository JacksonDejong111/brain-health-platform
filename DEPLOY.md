# Deploying the full interactive platform (Node host + Supabase)

This deploys the **whole** thing — the conversational chat, all three role surfaces, the demo hub,
and the evaluation report — on a host that runs a persistent Node server, backed by your Supabase
database. `NODE_ENV=production` turns **off** the dev-shim auth, so the confidentiality firewall is
real: every request must carry a verified Supabase login token. That is the point of this option, and
it means **your viewers log in with real accounts** (you create them below).

Recommended host: **Render** (free tier, persistent container, reads `render.yaml`). Railway/Fly work
too — notes at the end.

---

## What you need first
- This repo pushed to a **GitHub repo** (Render/Railway deploy from Git).
- Your **Supabase** project (you already wired one).
- An **Anthropic API key** (for the chat).
- A **Render** account.

---

## Step 1 — Get your database connection string
In Supabase → Project Settings → Database → Connection string, copy the **Session pooler** or
**Direct** connection (port **5432**).

> Do **not** use the Transaction pooler (port 6543). The background queue (pg-boss) needs
> `LISTEN/NOTIFY` + advisory locks, and migrations need multi-statement DDL — only 5432 supports them.

This string is your `DATABASE_URL` (it already includes the password).

## Step 2 — Apply the auth hook in Supabase (one time)
The product roles (employee / employer / clinician) ride in the token as custom claims. Apply the hook
once:
1. Supabase → SQL Editor → paste and run [`db/supabase/custom_access_token_hook.sql`](db/supabase/custom_access_token_hook.sql).
2. Supabase → Authentication → Hooks → **Custom Access Token** → select `custom_access_token_hook`.

This makes a normal Supabase login also carry `app_role`, `tenant_id`, and `clinician_id` from each
user's server-controlled `app_metadata`.

## Step 3 — Create a tenant + the demo accounts (one time)
The firewall is keyed on a tenant and on roles. Create one tenant and one user per role.

**3a. Create a tenant** (SQL Editor). Note the returned id:
```sql
insert into tenants (name) values ('Demo Co') returning id;
-- copy the uuid it returns; call it <TENANT_UUID>
```

**3b. Create three users** in Supabase → Authentication → Users → **Add user** (email + password):
`employee@demo.co`, `employer@demo.co`, `clinician@demo.co` (any emails/passwords you like).

**3c. Give each user its role** (SQL Editor). `app_metadata` is server-controlled, so users can't
change their own role:
```sql
-- Employee: app_role + tenant_id
update auth.users set raw_app_meta_data = raw_app_meta_data
  || jsonb_build_object('app_role','employee','tenant_id','<TENANT_UUID>')
  where email = 'employee@demo.co';

-- Employer admin: app_role + tenant_id (same tenant -> sees that tenant's aggregate numbers)
update auth.users set raw_app_meta_data = raw_app_meta_data
  || jsonb_build_object('app_role','employer','tenant_id','<TENANT_UUID>')
  where email = 'employer@demo.co';

-- Clinician: app_role + clinician_id (must match FAST_TRACK_CLINICIAN_ID below)
update auth.users set raw_app_meta_data = raw_app_meta_data
  || jsonb_build_object('app_role','clinician','clinician_id','clinician-001')
  where email = 'clinician@demo.co';
```

> Use `clinician-001` for both the clinician's `clinician_id` and the `FAST_TRACK_CLINICIAN_ID` env var
> below, so the employee's "share with my care team" consent reaches this clinician.

## Step 4 — Deploy on Render
1. Render → **New → Blueprint** → connect your GitHub repo. Render reads [`render.yaml`](render.yaml).
2. When prompted, fill the secret env vars:

   | Variable | Value |
   |---|---|
   | `DATABASE_URL` | the 5432 string from Step 1 |
   | `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `SUPABASE_ANON_KEY` | Supabase → Project Settings → API → anon/public key (public, client-safe) |
   | `ANTHROPIC_API_KEY` | your `sk-ant-...` key |
   | `FAST_TRACK_CLINICIAN_ID` | `clinician-001` (matches the clinician account above) |

   `NODE_ENV=production` and `DATABASE_SSL=true` are already set by the blueprint.
3. Deploy. The build runs `npm install && npm run db:migrate` (migrations apply automatically), then
   `npm run start` boots the server.

## Step 5 — Verify
- `https://<your-app>.onrender.com/health` → `{"status":"ok"}`
- `https://<your-app>.onrender.com/` → redirects to the demo hub.
- `https://<your-app>.onrender.com/config` → returns your `supabaseUrl` + `supabaseAnonKey` (proves the
  PWAs can log in).
- Open `/app`, log in as `employee@demo.co`, do a check-in. Then `/clinician-app` as `clinician@demo.co`
  to see the referral after the employee consents. `/employer` as `employer@demo.co` shows aggregate
  numbers only.

That's the link you email: **`https://<your-app>.onrender.com/`** — plus the three logins for whoever
needs to click through each role.

---

## Notes
- **Portals start empty.** In production the demo seed is disabled (correctly — it must never write fake
  health data to a real DB). Populate by walking the real flow: an employee check-in, then consent,
  then the clinician sees it. This is actually a stronger thing to show — it's the real end-to-end path.
- **The firewall is real now.** An employee token gets 401 on `/tenant/metrics` or `/clinician/referrals`;
  an employer can only ever reach aggregate numbers. This is enforced at the database, not the UI.
- **Cost / abuse:** every chat turn spends your Anthropic key. Don't post the link publicly; share it
  with named people. Render free tier spins the server down when idle, so the first hit after a quiet
  period takes ~30-60s to wake.
- **Not included:** the Python analytics service (passive-speech analysis + the background decline
  worker). The core demo path — chat, scoring, routing, all three portals — does not need it. Deploy it
  separately later if you want those features.
- **Railway/Fly instead of Render:** the root `start` script and `Procfile` (`web: npm run start`) work
  there too. Set the same env vars, and run `npm run db:migrate` once against `DATABASE_URL` (Railway:
  a one-off command or a pre-deploy step) since they won't run `render.yaml`'s build line.
