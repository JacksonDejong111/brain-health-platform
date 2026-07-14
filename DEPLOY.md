# Deploying the full interactive platform (Node host + Supabase)

This deploys the **whole** thing — the conversational chat, all three role surfaces, the demo hub,
and the evaluation report — on a host that runs a persistent Node server, backed by your Supabase
database. `NODE_ENV=production` turns **off** the dev-shim auth, so the confidentiality firewall is
real: every request must carry a verified Supabase login token. That is the point of this option, and
it means **your viewers log in with real accounts** (you create them below).

Host: **Railway** (persistent container, deploys this repo as-is via the `Procfile`). Render (via
`render.yaml`) and Fly work the same way — see the note at the end.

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

-- Employer admin: app_role + tenant_id (same tenant -> sees that tenant's aggregate numbers).
-- NOTE the role string is `employer_admin`, not `employer` — that's the value the API checks.
update auth.users set raw_app_meta_data = raw_app_meta_data
  || jsonb_build_object('app_role','employer_admin','tenant_id','<TENANT_UUID>')
  where email = 'employer@demo.co';

-- Clinician: app_role + clinician_id (must match FAST_TRACK_CLINICIAN_ID below)
update auth.users set raw_app_meta_data = raw_app_meta_data
  || jsonb_build_object('app_role','clinician','clinician_id','clinician-001')
  where email = 'clinician@demo.co';
```

> Use `clinician-001` for both the clinician's `clinician_id` and the `FAST_TRACK_CLINICIAN_ID` env var
> below, so the employee's "share with my care team" consent reaches this clinician.

## Step 4 — Deploy on Railway
1. [railway.app](https://railway.app) → **New Project → Deploy from GitHub repo** → pick your
   `brain-health-platform` repo. Railway auto-detects Node, runs `npm install`, and starts it with the
   `Procfile` (`web: npm run start`). No build config needed.
2. Open the service → **Variables** → add:

   | Variable | Value |
   |---|---|
   | `NODE_ENV` | `production` |
   | `DATABASE_URL` | the 5432 string from Step 1 |
   | `DATABASE_SSL` | `true` |
   | `SUPABASE_URL` | `https://<project-ref>.supabase.co` |
   | `SUPABASE_ANON_KEY` | Supabase → Project Settings → API → anon/public key (public, client-safe) |
   | `FAST_TRACK_CLINICIAN_ID` | `clinician-001` (matches the clinician account above) |

   Do **not** set `ANTHROPIC_API_KEY` here. Everything except the conversational `/chat` front door runs
   without it (scoring, all three portals, the clinic self-screen flow, the demo hub, the report), and the
   server **refuses to boot** if the key is present in production without the sub-processor attestation
   (below). If you previously added it, delete it from the Variables tab — that fixes the boot crash.

   > **PHI-to-LLM gate (H4) — only when the DPA is signed.** `/chat` sends chat health data to Anthropic
   > (a GDPR Art. 9 sub-processor); `docs/llm-subprocessor.md` gates this behind a BAA + Zero-Data-Retention
   > + EU routing (release blocker). To enable `/chat` in production, add **both** `ANTHROPIC_API_KEY`
   > (`sk-ant-...`) **and** `LLM_SUBPROCESSOR_APPROVED=1` (the attestation, recorded in the sub-processor
   > register) — never one without the other, and never just to silence the boot guard. Leave both unset
   > to run everything except `/chat`.

3. **Migrations + DB setup are a one-time step from your laptop — NOT a Railway pre-deploy command.**
   Run once against the 5432 string:
   ```
   $env:DATABASE_URL='<the 5432 string>'; npm run db:migrate
   node scripts/setup-supabase.mjs
   ```
   `db:migrate` builds the schema; `setup-supabase.mjs` does the firewall-role grant, governance
   settings, the auth hook, the demo tenant, and the three demo-user roles.
   > Do **NOT** set `npm run db:migrate` as a Railway pre-deploy command on Supabase: its final
   > `grant ... to current_user` makes the Supabase pooler drop the connection, so the command exits
   > non-zero and would fail every deploy. The DB is already set up by the step above; Railway just
   > runs the app.
4. Service → **Settings → Networking → Generate Domain** to get a public `https://<name>.up.railway.app`.

## Step 5 — Verify
- `https://<name>.up.railway.app/health` → `{"status":"ok"}`
- `https://<name>.up.railway.app/` → redirects to the demo hub.
- `https://<name>.up.railway.app/config` → returns your `supabaseUrl` + `supabaseAnonKey` (proves the
  PWAs can log in).
- Open `/app`, log in as `employee@demo.co`, do a check-in. Then `/clinician-app` as `clinician@demo.co`
  to see the referral after the employee consents. `/employer` as `employer@demo.co` shows aggregate
  numbers only.

That's the link you email: **`https://<name>.up.railway.app/`** — plus the three logins for whoever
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
- **Render or Fly instead of Railway:** the same repo works. Render reads [`render.yaml`](render.yaml)
  (its build line runs migrations for you); Fly uses the `Procfile`. Set the same env vars on either.
