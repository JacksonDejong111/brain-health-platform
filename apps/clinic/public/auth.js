// Auth for the clinical doctor app — dependency-free (Supabase Auth REST, no supabase-js).
// LIVE mode: email/password sign-in, Bearer token, refreshed before expiry. DEV mode (no Supabase
// config): the x-dp-claims shim. A real clinician's token carries app_role=clinician + clinician_id
// via the Custom Access Token Hook (set in the database, not by this client).

// Dev-shim identity. A branded instance (brand.js) sets window.__DP_CLINICIAN_ID__ so each brand's
// dashboard authenticates as its OWN clinician -> its own RLS-scoped org/roster -> the brands are
// independent. Unbranded /clinic falls back to "clinician-001". Computed per call so brand.js (which
// runs first) is always honoured.
const devClaims = () =>
  JSON.stringify({ role: "clinician", clinician_id: (typeof window !== "undefined" && window.__DP_CLINICIAN_ID__) || "clinician-001" });
const LS = { access: "dp_access_token", refresh: "dp_refresh_token", exp: "dp_expires_at" };
let _config = null;

export async function loadConfig() {
  if (_config) return _config;
  try {
    const res = await fetch("/config");
    _config = res.ok ? await res.json() : {};
  } catch {
    _config = {};
  }
  return _config;
}

export function isLive() {
  return !!(_config && _config.supabaseUrl && _config.supabaseAnonKey);
}
export function isLoggedIn() {
  return !!localStorage.getItem(LS.access);
}

function storeSession(s) {
  localStorage.setItem(LS.access, s.access_token);
  if (s.refresh_token) localStorage.setItem(LS.refresh, s.refresh_token);
  localStorage.setItem(LS.exp, String(Date.now() + (s.expires_in || 3600) * 1000));
}

export function logout() {
  for (const k of Object.values(LS)) localStorage.removeItem(k);
}

export async function login(email, password) {
  const { supabaseUrl, supabaseAnonKey } = _config;
  const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: supabaseAnonKey, "content-type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) {
    let msg = "Sign-in failed. Check your email and password.";
    try {
      const e = await res.json();
      msg = e.msg || e.error_description || e.error || msg;
    } catch {
      /* keep default */
    }
    throw new Error(msg);
  }
  storeSession(await res.json());
}

async function refresh() {
  const refresh_token = localStorage.getItem(LS.refresh);
  if (!refresh_token) return false;
  const { supabaseUrl, supabaseAnonKey } = _config;
  try {
    const res = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: supabaseAnonKey, "content-type": "application/json" },
      body: JSON.stringify({ refresh_token }),
    });
    if (!res.ok) {
      logout();
      return false;
    }
    storeSession(await res.json());
    return true;
  } catch {
    return false;
  }
}

async function freshAccessToken() {
  const exp = Number(localStorage.getItem(LS.exp) || 0);
  if (Date.now() >= exp - 60_000) {
    const ok = await refresh();
    if (!ok) return null;
  }
  return localStorage.getItem(LS.access);
}

export async function authHeaders() {
  if (!isLive()) return { "x-dp-claims": devClaims() };
  const token = await freshAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : null;
}

// ---- Enterprise SSO (Supabase-native SAML / OIDC) ----
// Hospitals sign in through their own identity provider. Supabase resolves the IdP from the email
// DOMAIN and returns a redirect URL; after the IdP authenticates the user it returns here with the
// session in the URL hash (handled by sessionFromHash on load). Per-hospital IdP registration is a
// Supabase config step (see docs/sso-setup.md) — no separate password store on our side.
export async function ssoSignIn(email) {
  const { supabaseUrl, supabaseAnonKey } = _config;
  const domain = String(email || "").split("@")[1]?.trim().toLowerCase();
  if (!domain) throw new Error("Enter your work email to sign in with SSO.");
  const redirectTo = window.location.origin + window.location.pathname;
  const res = await fetch(`${supabaseUrl}/auth/v1/sso`, {
    method: "POST",
    headers: { apikey: supabaseAnonKey, "content-type": "application/json" },
    body: JSON.stringify({ domain, options: { redirectTo } }),
  });
  if (!res.ok) {
    let msg = "Single sign-on isn't set up for that email domain. Contact your administrator.";
    try { const e = await res.json(); msg = e.msg || e.error_description || e.error || msg; } catch { /* default */ }
    throw new Error(msg);
  }
  const { url } = await res.json();
  if (!url) throw new Error("Single sign-on could not be started. Contact your administrator.");
  window.location.assign(url); // hand off to the IdP
}

// If this page loaded from an SSO/OAuth redirect, the session is in the URL hash. Store it and clean
// the URL. (Recovery links are handled separately by recoveryToken(), so we ignore type=recovery.)
export function sessionFromHash() {
  const h = window.location.hash || "";
  if (!h.includes("access_token=") || h.includes("type=recovery")) return false;
  const p = new URLSearchParams(h.replace(/^#/, ""));
  const access_token = p.get("access_token");
  if (!access_token) return false;
  storeSession({ access_token, refresh_token: p.get("refresh_token") || undefined, expires_in: Number(p.get("expires_in") || 3600) });
  history.replaceState(null, "", window.location.pathname);
  return true;
}

// ---- Inactivity auto-logout (shared clinical workstations must auto-lock) ----

// Start an idle timer that locks the session after `idleMs` of no user activity, warning `warnMs`
// beforehand. Any real interaction resets it. Returns { reset, stop }. A standard health-data
// security control (locks an unattended workstation before someone else can read PHI).
export function startIdleLogout(onLock, onWarn, opts = {}) {
  const idleMs = opts.idleMs ?? 15 * 60 * 1000; // 15 min default
  const warnMs = opts.warnMs ?? 60 * 1000; // warn 60s before locking
  const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"];
  let warnTimer = 0;
  let lockTimer = 0;
  function clear() {
    clearTimeout(warnTimer);
    clearTimeout(lockTimer);
  }
  function reset() {
    clear();
    if (typeof onWarn === "function") warnTimer = setTimeout(() => onWarn(warnMs), Math.max(0, idleMs - warnMs));
    lockTimer = setTimeout(() => {
      stop();
      logout();
      if (typeof onLock === "function") onLock();
    }, idleMs);
  }
  const handler = () => reset();
  function stop() {
    clear();
    for (const e of events) window.removeEventListener(e, handler);
  }
  for (const e of events) window.addEventListener(e, handler, { passive: true });
  reset();
  return { reset, stop };
}

// ---- Self-service password reset (Supabase Auth recovery) ----

// Send a recovery email. GoTrue returns 200 even for unknown emails (anti-enumeration), so a
// success here just means "if that account exists, a link is on its way". The link returns to
// redirect_to with `#access_token=...&type=recovery` — that URL must be allow-listed in Supabase
// (Auth -> URL Configuration -> Redirect URLs).
export async function requestPasswordReset(email) {
  const { supabaseUrl, supabaseAnonKey } = _config;
  const redirectTo = encodeURIComponent(window.location.origin + window.location.pathname);
  const res = await fetch(`${supabaseUrl}/auth/v1/recover?redirect_to=${redirectTo}`, {
    method: "POST",
    headers: { apikey: supabaseAnonKey, "content-type": "application/json" },
    body: JSON.stringify({ email }),
  });
  if (!res.ok) {
    let msg = "Couldn't send the reset email. Please try again.";
    try { const e = await res.json(); msg = e.msg || e.error_description || e.error || msg; } catch { /* default */ }
    throw new Error(msg);
  }
}

// If the page was opened from a recovery link, return the access token from the URL hash.
export function recoveryToken() {
  const h = window.location.hash || "";
  if (!h.includes("type=recovery")) return null;
  const params = new URLSearchParams(h.replace(/^#/, ""));
  const accessToken = params.get("access_token");
  return accessToken ? { accessToken } : null;
}

// Set a new password using the recovery access token.
export async function setPassword(accessToken, password) {
  const { supabaseUrl, supabaseAnonKey } = _config;
  const res = await fetch(`${supabaseUrl}/auth/v1/user`, {
    method: "PUT",
    headers: { apikey: supabaseAnonKey, authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
    body: JSON.stringify({ password }),
  });
  if (!res.ok) {
    let msg = "Couldn't update the password. The reset link may have expired — request a new one.";
    try { const e = await res.json(); msg = e.msg || e.error_description || e.error || msg; } catch { /* default */ }
    throw new Error(msg);
  }
}

// ---- Multi-factor authentication (TOTP authenticator app) — hospital-grade step-up to aal2 ----
// A password alone is aal1; PHI roles must reach aal2 (the server rejects aal1 when REQUIRE_MFA=1).
// Uses Supabase/GoTrue's MFA REST endpoints directly (no supabase-js). Enrollment needs MFA enabled in
// the Supabase dashboard (Authentication -> Providers/MFA). Dev-shim mode has no MFA (skipped).

function decodeJwt(token) {
  try { return JSON.parse(atob(String(token).split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))); } catch { return {}; }
}
// Assurance level of the CURRENT stored session: "aal1" (password only) or "aal2" (password + MFA).
export function currentAal() {
  const t = localStorage.getItem(LS.access);
  return t ? (decodeJwt(t).aal || "aal1") : null;
}
async function mfaErr(res, fallback) {
  try { const e = await res.json(); return e.msg || e.error_description || e.error || fallback; } catch { return fallback; }
}
async function authedFetch(path, init = {}) {
  const { supabaseUrl, supabaseAnonKey } = _config;
  const token = await freshAccessToken();
  return fetch(`${supabaseUrl}${path}`, {
    ...init,
    headers: { apikey: supabaseAnonKey, authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers || {}) },
  });
}

// What the signed-in user must do to reach aal2: "none" (already there / dev), "challenge" (has a verified
// authenticator), or "enroll" (must set one up). Enforced because every PHI role requires aal2.
export async function mfaStep() {
  if (!isLive()) return "none";
  if (currentAal() === "aal2") return "none";
  try {
    const res = await authedFetch("/auth/v1/user", { method: "GET" });
    if (!res.ok) return "enroll";
    const u = await res.json();
    const verified = (u.factors || []).some((f) => f.factor_type === "totp" && f.status === "verified");
    return verified ? "challenge" : "enroll";
  } catch { return "enroll"; }
}

// The id of the user's verified TOTP factor (for the challenge path). null if none.
export async function verifiedFactorId() {
  const res = await authedFetch("/auth/v1/user", { method: "GET" });
  if (!res.ok) return null;
  const u = await res.json();
  const f = (u.factors || []).find((x) => x.factor_type === "totp" && x.status === "verified");
  return f ? f.id : null;
}

// The user's enrolled MFA factors (from the user object).
async function listFactors() {
  const res = await authedFetch("/auth/v1/user", { method: "GET" });
  if (!res.ok) return [];
  return (await res.json()).factors || [];
}
// Enroll a NEW authenticator factor -> { factorId, qrSvg, secret, uri }. The user scans the QR (or types the
// secret) into Google Authenticator / Authy / etc., then verifies a code to activate it + reach aal2.
export async function enrollMfa() {
  // Clear any half-finished (UNVERIFIED) factors first. A leftover unverified factor makes GoTrue reject a
  // fresh enrollment ("a factor ... already exists") and leaves a stale QR that never verifies — so setup
  // gets stuck. Deleting them (best-effort) + a unique friendly name below guarantees a clean enrollment.
  try {
    for (const f of await listFactors()) {
      if (f.factor_type === "totp" && f.status !== "verified") await authedFetch(`/auth/v1/factors/${f.id}`, { method: "DELETE" });
    }
  } catch { /* best-effort cleanup */ }
  const res = await authedFetch("/auth/v1/factors", {
    method: "POST",
    body: JSON.stringify({ factor_type: "totp", friendly_name: `dementIA-${Date.now()}` }), // unique -> never collides
  });
  if (!res.ok) throw new Error(await mfaErr(res, "Couldn't start authenticator setup. Contact your administrator."));
  const d = await res.json();
  const totp = d.totp || {};
  return { factorId: d.id, qrSvg: totp.qr_code || "", secret: totp.secret || "", uri: totp.uri || "" };
}

// Start a verification challenge for a factor -> challengeId.
export async function challengeMfa(factorId) {
  const res = await authedFetch(`/auth/v1/factors/${factorId}/challenge`, { method: "POST", body: "{}" });
  if (!res.ok) throw new Error(await mfaErr(res, "Couldn't start verification. Try again."));
  return (await res.json()).id;
}

// Verify a 6-digit code against a challenge. On success GoTrue returns a fresh aal2 session, which we store.
export async function verifyMfa(factorId, challengeId, code) {
  const res = await authedFetch(`/auth/v1/factors/${factorId}/verify`, {
    method: "POST",
    body: JSON.stringify({ challenge_id: challengeId, code: String(code || "").replace(/\s/g, "") }),
  });
  if (!res.ok) throw new Error(await mfaErr(res, "That code didn't match. Enter the current 6-digit code from your app."));
  storeSession(await res.json()); // new session is aal2
}
