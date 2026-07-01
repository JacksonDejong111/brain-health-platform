# Enterprise SSO (SAML / OIDC)

Hospitals run on enterprise identity and won't manage a separate password for a vendor tool. The
clinician workspace supports **Supabase-native SSO**, so a hospital's own IdP (Okta, Entra ID/Azure
AD, Google Workspace, PingFederate, etc.) authenticates the clinician — no separate password store on
our side. Email/password sign-in remains available as a fallback.

## How it works (already built)

- The sign-in screen shows **"Sign in with SSO"** (live mode only).
- The client resolves the IdP from the clinician's **email domain**: it calls Supabase
  `POST /auth/v1/sso { domain }`, which returns a redirect URL to that domain's IdP.
- The IdP authenticates the user and redirects back to the app; the session arrives in the URL hash
  and is stored automatically (`sessionFromHash`), then the dashboard loads.
- The clinician's product role + `clinician_id` (+ `org_id` mapping) still come from the token via the
  **Custom Access Token Hook** (`db/supabase/custom_access_token_hook.sql`), reading server-controlled
  `app_metadata` — SSO changes *how the user proves who they are*, not how their role is assigned.

## Per-hospital setup (Supabase config — one-time, per customer)

1. **Enable SSO** on the Supabase project (Pro/Enterprise; SAML 2.0).
2. **Register the hospital's IdP** and associate their **email domain(s)**, via the Supabase CLI:
   ```
   supabase sso add --project-ref <ref> --type saml \
     --metadata-url https://<idp>/app/metadata --domains hospital.org
   ```
   (or the equivalent Management API call). OIDC providers are configured the same way.
3. **Allow-list the redirect URL** (Auth → URL Configuration → Redirect URLs): the clinic app origin,
   e.g. `https://<app-host>/clinic`.
4. **Provision the clinician's `app_metadata`** (`app_role: "clinician"`, `clinician_id`, and their
   organization) so the hook stamps the product claims — SSO authenticates identity but the role is
   server-assigned (never from the IdP assertion directly, unless you deliberately map it in the hook).

## MFA enforcement

Set `REQUIRE_MFA=1` to require an MFA-verified token for all PHI roles (clinician, org_admin,
employee, employer_admin). The API checks the Supabase `aal` claim and rejects anything below
`aal2`. **Enrol MFA in Supabase first** (Authentication → MFA / TOTP) — turning this on without
enrolment refuses logins. SSO users inherit their IdP's MFA; `aal2` reflects a verified second factor.

## Notes / deferred

- Domain-based resolution assumes each hospital owns its email domain(s). For multi-IdP or
  IdP-initiated flows, Supabase also accepts a `provider_id`.
- Just-in-time provisioning (auto-creating a clinician + org on first SSO login, mapping IdP group
  claims → `clinician_id`/`org_id`) is IdP-specific. A **commented template** now ships in
  `db/supabase/custom_access_token_hook.sql` showing where/how to map IdP group/org claims to the
  product claims; adapt the source claim names per hospital and prefer persisting the resolved
  values back to `app_metadata` (auditable) over re-deriving them on every token issue.
