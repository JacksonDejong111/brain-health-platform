# Multi-factor authentication (MFA) — setup & enforcement

Hospital-grade sign-in: a password alone is **aal1**; every PHI role must reach **aal2** (password +
authenticator app). The server already enforces this — `verifyPrincipal` rejects any PHI-role session that
isn't `aal2` when `REQUIRE_MFA=1` (`services/api/server/src/app.ts`, tested in `test/mfa.test.ts`). The client
flow that lets a user actually *reach* aal2 is now built into all four portals.

## What was built (client)

A dependency-free TOTP flow via Supabase/GoTrue's MFA REST endpoints, in each portal's `auth.js` + sign-in UI:

- **`mfaStep()`** — after a valid password (or SSO / a stored session), decides what's owed to reach aal2:
  `none` (already aal2, or dev-shim), `challenge` (the user has a verified authenticator), or `enroll` (first time).
- **`enrollMfa()`** — `POST /auth/v1/factors` (`factor_type: totp`) → returns the QR (SVG) + secret. The user
  scans it into Google Authenticator / Authy / Microsoft Authenticator.
- **`challengeMfa()` / `verifyMfa()`** — `POST …/challenge` then `…/verify` with the 6-digit code; a correct code
  returns a fresh **aal2** session, which replaces the stored one.
- Sign-in routes through `proceedAfterAuth()` → shows the Two-Factor screen (enrol QR or code entry) before any
  PHI is shown. Applied in: `apps/clinic`, `apps/clinician-web`, `apps/employee`, `apps/employer-web`.

## To turn it on (your steps — needs the live Supabase project)

1. **Enable MFA in Supabase** — Dashboard → Authentication → (Providers / Multi-Factor). TOTP is the factor used.
2. **Verify the `aal` claim survives the custom access-token hook.** `db/supabase/custom_access_token_hook.sql`
   adds `app_role` / `tenant_id`; confirm it does not drop the default `aal` claim (Supabase includes `aal` by
   default — the hook should only *add* claims). This is what the server reads to enforce aal2.
3. **Live-verify each portal** — sign in, enrol an authenticator, confirm the code steps you up and the app opens.
   (This could not be tested here — there's no live Supabase MFA environment in the build sandbox.)
4. **Flip enforcement on** — set `REQUIRE_MFA=1` in the API server's environment (e.g. Railway). Do this **only
   after** every portal above has been verified live, or password-only users get locked out (aal1 is rejected).

## Notes

- **Dev-shim mode** (no Supabase config) has no MFA — `mfaStep()` returns `none` and the portals behave as before,
  so local development is unaffected.
- Enforcement is **all PHI roles** (`MFA_ROLES` = employee, employer_admin, clinician, org_admin). To scope it
  narrower, adjust `MFA_ROLES` in `app.ts`.
- This is the MFA layer only. SSO (SAML), idle auto-logout, and password reset already exist in the richer
  portals; extending those to every portal is separate.
