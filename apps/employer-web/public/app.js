// Employer dashboard — aggregate-only (Brief v2: employers see aggregate de-identified
// metrics ONLY). Calls /tenant/metrics; the confidentiality firewall (DB-layer RLS + zero
// employer privilege on PHI tables) guarantees no individual data can be reached — the UI
// just renders what the API is structurally allowed to return.
//
// Auth: real Supabase login in LIVE mode (Bearer token), dev-shim fallback in DEV mode. The
// employer-admin role comes from the token's app_role claim, not from this client.

import { authHeaders, isLive, isLoggedIn, loadConfig, login, logout,
  mfaStep, enrollMfa, challengeMfa, verifyMfa, verifiedFactorId } from "./auth.js";

const metricsEl = document.getElementById("metrics");
const refreshBtn = document.getElementById("refresh");
const loginSection = document.getElementById("login");
const dashSection = document.getElementById("dash");
const loginForm = document.getElementById("loginForm");
const loginError = document.getElementById("loginError");
const loginBtn = document.getElementById("loginBtn");
const logoutBtn = document.getElementById("logout");
const note = document.getElementById("note");

async function api(path, options = {}) {
  const auth = await authHeaders();
  if (!auth) {
    showLogin();
    throw new Error("auth_required");
  }
  const headers = Object.assign({}, options.headers || {}, auth);
  const res = await fetch(path, Object.assign({}, options, { headers }));
  if (res.status === 401 && isLive()) {
    logout();
    showLogin();
    throw new Error("session_expired");
  }
  return res;
}

// Escape any value before it reaches innerHTML. Aggregates are integers today, but this is
// defense-in-depth so a future string-valued metric can't inject markup (audit L20).
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function metricCard(value, label) {
  return `<div class="metric"><div class="value">${esc(value)}</div><div class="label">${esc(label)}</div></div>`;
}

async function load() {
  metricsEl.innerHTML = '<p class="loading">Loading…</p>';
  try {
    const res = await api("/tenant/metrics");
    if (!res.ok) {
      metricsEl.innerHTML = `<div class="suppressed">Couldn't load metrics (${res.status}).</div>`;
      return;
    }
    const m = await res.json();
    const metrics = (m && m.metrics) || null;
    if (!metrics) {
      metricsEl.innerHTML = `<div class="suppressed">No engagement data yet for your organization.</div>`;
      return;
    }
    if (metrics.suppressed) {
      metricsEl.innerHTML =
        `<div class="suppressed">Too few participants to show aggregates yet — figures are hidden ` +
        `to protect individual privacy (k-anonymity). They'll appear once enough employees have opted in.</div>`;
      return;
    }
    metricsEl.innerHTML = [
      metricCard(metrics.enrolled ?? "—", "Employees enrolled"),
      metricCard(metrics.active ?? "—", "Actively monitoring"),
      metricCard(metrics.total_sessions ?? "—", "Check-ins completed"),
    ].join("");
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    metricsEl.innerHTML = `<div class="suppressed">Couldn't reach the service.</div>`;
  }
}

refreshBtn.addEventListener("click", () => void load());

// --- View switching + auth --------------------------------------------------
function showDash() {
  loginSection.hidden = true;
  dashSection.hidden = false;
  logoutBtn.hidden = !isLive();
  void load();
}

function showLogin() {
  dashSection.hidden = true;
  document.getElementById("mfa").hidden = true;
  logoutBtn.hidden = true;
  loginSection.hidden = false;
  document.getElementById("email").focus();
}

// --- Two-factor (MFA) step-up: password is aal1; PHI/aggregate roles must reach aal2. ---
let mfaFactorId = null;
async function showMfa(step) {
  loginSection.hidden = true;
  dashSection.hidden = true;
  document.getElementById("mfa").hidden = false;
  document.getElementById("mfaError").textContent = "";
  document.getElementById("mfaCode").value = "";
  mfaFactorId = null;
  if (step === "enroll") {
    document.getElementById("mfaSub").textContent = "Set up two-factor authentication to continue.";
    document.getElementById("mfaEnroll").hidden = false;
    try {
      const { factorId, qrSvg, secret, uri } = await enrollMfa();
      mfaFactorId = factorId;
      document.getElementById("mfaQr").innerHTML = qrSvg.startsWith("data:") ? `<img src="${qrSvg}" alt="Authenticator QR code">` : qrSvg;
      document.getElementById("mfaSecret").textContent = secret;
      const openEl = document.getElementById("mfaOpen");
      if (uri) { openEl.href = uri; openEl.hidden = false; } else openEl.hidden = true;
    } catch (err) { document.getElementById("mfaError").textContent = (err && err.message) || "Verification failed."; }
  } else {
    document.getElementById("mfaSub").textContent = "Enter the 6-digit code from your authenticator app.";
    document.getElementById("mfaEnroll").hidden = true;
    mfaFactorId = await verifiedFactorId();
  }
  document.getElementById("mfaCode").focus();
}
async function proceedAfterAuth() {
  if (!isLive()) { showDash(); return; }
  const step = await mfaStep();
  if (step === "none") showDash();
  else await showMfa(step);
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.textContent = "";
  loginBtn.disabled = true;
  try {
    await login(document.getElementById("email").value.trim(), document.getElementById("password").value);
    document.getElementById("password").value = "";
    await proceedAfterAuth();
  } catch (err) {
    loginError.textContent = (err && err.message) || "Sign-in failed.";
  } finally {
    loginBtn.disabled = false;
  }
});

document.getElementById("mfaForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = document.getElementById("mfaError"), btn = document.getElementById("mfaBtn");
  err.textContent = ""; btn.disabled = true;
  try {
    if (!mfaFactorId) mfaFactorId = await verifiedFactorId();
    if (!mfaFactorId) throw new Error("No authenticator is set up. Sign out and try again.");
    const challengeId = await challengeMfa(mfaFactorId);
    await verifyMfa(mfaFactorId, challengeId, document.getElementById("mfaCode").value);
    document.getElementById("mfaCode").value = "";
    showDash();
  } catch (e2) { err.textContent = (e2 && e2.message) || "Verification failed."; } finally { btn.disabled = false; }
});
document.getElementById("mfaSignout").addEventListener("click", () => { logout(); showLogin(); });

logoutBtn.addEventListener("click", () => {
  logout();
  showLogin();
});

async function init() {
  await loadConfig();
  if (isLive()) {
    note.textContent = "Signed in securely with Supabase. Aggregate metrics only — never individual data.";
    if (isLoggedIn()) await proceedAfterAuth();
    else showLogin();
  } else {
    note.textContent = "Prototype — dev mode (no authentication).";
    showDash();
  }
}

void init();
