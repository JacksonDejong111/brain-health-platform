// Auth for the clinician portal — dependency-free (Supabase Auth REST, no supabase-js).
// LIVE mode: email/password sign-in, Bearer token, refreshed before expiry. DEV mode (no
// Supabase config): fall back to the x-dp-claims shim. A real clinician's token carries
// app_role=clinician + clinician_id via the Custom Access Token Hook — set in the database,
// not by this client (so the firewall's consent scoping is driven by the verified id).

const DEV_CLAIMS = JSON.stringify({
  role: "clinician",
  clinician_id: "clinician-001",
});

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
