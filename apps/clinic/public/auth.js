// Auth for the clinical doctor app — dependency-free (Supabase Auth REST, no supabase-js).
// LIVE mode: email/password sign-in, Bearer token, refreshed before expiry. DEV mode (no Supabase
// config): the x-dp-claims shim. A real clinician's token carries app_role=clinician + clinician_id
// via the Custom Access Token Hook (set in the database, not by this client).

const DEV_CLAIMS = JSON.stringify({ role: "clinician", clinician_id: "clinician-001" });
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
  if (!isLive()) return { "x-dp-claims": DEV_CLAIMS };
  const token = await freshAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : null;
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
