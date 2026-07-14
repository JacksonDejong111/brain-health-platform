// Employer dashboard — aggregate-only (Brief v2: employers see aggregate de-identified
// metrics ONLY). Calls /tenant/metrics; the confidentiality firewall (DB-layer RLS + zero
// employer privilege on PHI tables) guarantees no individual data can be reached — the UI
// just renders what the API is structurally allowed to return.
//
// Auth: real Supabase login in LIVE mode (Bearer token), dev-shim fallback in DEV mode. The
// employer-admin role comes from the token's app_role claim, not from this client.

import { authHeaders, isLive, isLoggedIn, loadConfig, login, logout } from "./auth.js";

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
  logoutBtn.hidden = true;
  loginSection.hidden = false;
  document.getElementById("email").focus();
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.textContent = "";
  loginBtn.disabled = true;
  try {
    await login(document.getElementById("email").value.trim(), document.getElementById("password").value);
    document.getElementById("password").value = "";
    showDash();
  } catch (err) {
    loginError.textContent = (err && err.message) || "Sign-in failed.";
  } finally {
    loginBtn.disabled = false;
  }
});

logoutBtn.addEventListener("click", () => {
  logout();
  showLogin();
});

async function init() {
  await loadConfig();
  if (isLive()) {
    note.textContent = "Signed in securely with Supabase. Aggregate metrics only — never individual data.";
    if (isLoggedIn()) showDash();
    else showLogin();
  } else {
    note.textContent = "Prototype — dev mode (no authentication).";
    showDash();
  }
}

void init();
