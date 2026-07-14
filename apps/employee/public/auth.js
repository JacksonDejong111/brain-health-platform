// Auth for the employee PWA — dependency-free (talks to the Supabase Auth REST API directly,
// no supabase-js, no build step). Two modes, decided by the server's /config:
//   LIVE  — server has SUPABASE_URL + anon key: email/password sign-in, access token sent as
//           `Authorization: Bearer`, refreshed before expiry.
//   DEV   — no Supabase configured: fall back to the unsigned x-dp-claims dev shim so local
//           development keeps working. NEVER used when the server enforces real auth.

const DEV_CLAIMS = JSON.stringify({
  role: "employee",
  sub: "11111111-1111-1111-1111-111111111111",
  tenant_id: "22222222-2222-2222-2222-222222222222",
});

const LS = { access: "dp_access_token", refresh: "dp_refresh_token", exp: "dp_expires_at" };

let _config = null; // { supabaseUrl, supabaseAnonKey } once loaded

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
  // Refresh a minute before expiry so in-flight calls don't 401.
  if (Date.now() >= exp - 60_000) {
    const ok = await refresh();
    if (!ok) return null;
  }
  return localStorage.getItem(LS.access);
}

/**
 * Headers to attach to an API call: a Bearer token in LIVE mode, the dev-shim header in DEV
 * mode. Returns null in LIVE mode when there's no valid session (caller should show login).
 */
export async function authHeaders() {
  if (!isLive()) return { "x-dp-claims": DEV_CLAIMS };
  const token = await freshAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : null;
}

// ---- Inactivity auto-logout (audit L8) ----
// Personal device by intent, but nothing stops kiosk/shared use, so offer an idle auto-lock: locks the
// session after `idleMs` of no user activity (default 15 min). Any real interaction resets it. Returns
// { reset, stop }. (Consolidated with the other clients in M22.)
export function startIdleLogout(onLock, onWarn, opts = {}) {
  const idleMs = opts.idleMs ?? 15 * 60 * 1000;
  const warnMs = opts.warnMs ?? 60 * 1000;
  const events = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"];
  let warnTimer = 0;
  let lockTimer = 0;
  function clear() { clearTimeout(warnTimer); clearTimeout(lockTimer); }
  function reset() {
    clear();
    if (typeof onWarn === "function") warnTimer = setTimeout(() => onWarn(warnMs), Math.max(0, idleMs - warnMs));
    lockTimer = setTimeout(() => { stop(); logout(); if (typeof onLock === "function") onLock(); }, idleMs);
  }
  const handler = () => reset();
  function stop() { clear(); for (const e of events) window.removeEventListener(e, handler); }
  for (const e of events) window.addEventListener(e, handler, { passive: true });
  reset();
  return { reset, stop };
}
