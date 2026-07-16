// Clinician portal — consented referrals ONLY. Calls /clinician/referrals; the confidentiality
// firewall (DB-layer RLS keyed on a consent record naming THIS clinician) guarantees only
// consented people appear. Screening/triage framing only — never a diagnosis.
//
// Auth: real Supabase login in LIVE mode (Bearer token), dev-shim fallback in DEV mode. The
// clinician identity (clinician_id) comes from the verified token's claims, not this client.

import { authHeaders, isLive, isLoggedIn, loadConfig, login, logout, startIdleLogout,
  mfaStep, enrollMfa, challengeMfa, verifyMfa, verifiedFactorId } from "./auth.js";

const referralsEl = document.getElementById("referrals");
const refreshBtn = document.getElementById("refresh");
const loginSection = document.getElementById("login");
const portalSection = document.getElementById("portal");
const loginForm = document.getElementById("loginForm");
const loginError = document.getElementById("loginError");
const loginBtn = document.getElementById("loginBtn");
const logoutBtn = document.getElementById("logout");
const note = document.getElementById("note");

// Routing prompts, NOT diagnoses (mirrors the deterministic triage tiers).
const TIER = {
  0: { label: "Reassure & monitor", cls: "t0" },
  1: { label: "Primary-care first-line", cls: "t1" },
  2: { label: "Primary-care first-line", cls: "t2" },
  3: { label: "Prompt clinical evaluation", cls: "t3" },
};

// Safety flags carried from the conversation (Safety-Interrupt Layer). Routing concern, not a cause.
const SAFETY_LABEL = {
  self_harm: "Self-harm risk disclosed",
  acute_neuro: "Acute neuro symptoms disclosed",
  operating_safety: "Driving/operating-safety concern",
  mood_distress: "Mood distress disclosed",
  dependent_care: "Dependent-care lapse disclosed",
  substance_medication: "Substance/medication confusion disclosed",
};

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

function shortId(id) {
  return typeof id === "string" ? id.slice(0, 8) : "—";
}
function fmtDate(s) {
  if (!s) return "—";
  const d = new Date(s);
  return isNaN(d) ? "—" : d.toLocaleDateString();
}
function pct(p) {
  return p == null ? "—" : `${Math.round(Number(p) * 100)}%`;
}
function escapeAttr(s) {
  return String(s).replace(/"/g, "&quot;");
}
// Full HTML-text escape for any server-derived value rendered via innerHTML (defense in depth — these
// fields are server-constrained enums today, but must not become a stored-XSS sink if that ever changes).
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function card(r) {
  const tier = TIER[r.routed_tier] || { label: "Not yet scored", cls: "tn" };
  const declines =
    r.open_declines > 0
      ? `<span class="flag">${r.open_declines} open decline signal${r.open_declines > 1 ? "s" : ""}</span>`
      : "";
  const acked = !!r.acknowledged_at;
  const action = acked
    ? `<span class="acked">Acknowledged ${fmtDate(r.acknowledged_at)}</span>`
    : `<button type="button" class="ack" data-participant="${escapeAttr(r.participant_id)}">Acknowledge</button>`;
  const safety = (r.safety_categories || []).length
    ? `<div class="safety-flags">${r.safety_categories
        .map((c) => `<span class="sflag sflag--${esc(c)}">${esc(SAFETY_LABEL[c] || c)}</span>`)
        .join("")}</div>`
    : "";
  return `
    <div class="referral${acked ? " referral--acked" : ""}">
      <div class="row1">
        <span class="pid">#${shortId(r.participant_id)}</span>
        <span class="tier ${tier.cls}">${tier.label}</span>
      </div>
      ${safety}
      <div class="meta">
        <span>Age band: ${esc(r.age_band ?? "—")}</span>
        <span>Screen: ${esc(r.test ?? "—")} (${esc(r.target ?? "—")})</span>
        <span>Post-test: ${pct(r.posttest_prob)}</span>
        <span>Last screened: ${fmtDate(r.screened_at)}</span>
      </div>
      ${declines ? `<div class="declines">${declines} · last ${fmtDate(r.last_decline_at)}</div>` : ""}
      <div class="actions">${action}</div>
    </div>`;
}

async function acknowledge(participantId) {
  try {
    const res = await api(`/clinician/referrals/${encodeURIComponent(participantId)}/acknowledge`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    if (res.ok) await load();
  } catch {
    /* leave the list as-is on failure */
  }
}

async function load() {
  referralsEl.innerHTML = '<p class="loading">Loading…</p>';
  try {
    const res = await api("/clinician/referrals");
    if (!res.ok) {
      referralsEl.innerHTML = `<div class="empty">Couldn't load referrals (${res.status}).</div>`;
      return;
    }
    const body = await res.json();
    const referrals = (body && body.referrals) || [];
    if (referrals.length === 0) {
      referralsEl.innerHTML =
        `<div class="empty">No consented referrals yet. People appear here only after they ` +
        `explicitly choose to share their results with you.</div>`;
      return;
    }
    referralsEl.innerHTML = referrals.map(card).join("");
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    referralsEl.innerHTML = `<div class="empty">Couldn't reach the service.</div>`;
  }
}

refreshBtn.addEventListener("click", () => void load());
// Event delegation: acknowledge buttons are re-rendered on every load().
referralsEl.addEventListener("click", (e) => {
  const btn = e.target.closest("button.ack");
  if (btn && btn.dataset.participant) void acknowledge(btn.dataset.participant);
});

// --- View switching + auth --------------------------------------------------
// Inactivity auto-logout (audit M4): this PHI clinical portal must auto-lock after idle time so an
// unattended workstation can't expose patient tiers/probabilities/safety flags to the next person.
let idleSession = null;
function stopIdle() { if (idleSession) { idleSession.stop(); idleSession = null; } }
function startIdle() {
  if (!isLive()) return; // dev-shim mode has no real session to lock
  stopIdle();
  idleSession = startIdleLogout(() => { // locked -> return to sign-in with an explanation
    showLogin();
    loginError.textContent = "Signed out due to inactivity.";
  });
}

function showPortal() {
  loginSection.hidden = true;
  document.getElementById("mfa").hidden = true;
  portalSection.hidden = false;
  logoutBtn.hidden = !isLive();
  startIdle();
  void load();
}

function showLogin() {
  stopIdle();
  portalSection.hidden = true;
  document.getElementById("mfa").hidden = true;
  logoutBtn.hidden = true;
  loginSection.hidden = false;
  document.getElementById("email").focus();
}

// --- Two-factor (MFA) step-up: password is aal1; PHI roles must reach aal2. ---
let mfaFactorId = null;
async function showMfa(step) {
  stopIdle();
  loginSection.hidden = true;
  portalSection.hidden = true;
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
  if (!isLive()) { showPortal(); return; }
  const step = await mfaStep();
  if (step === "none") showPortal();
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
    showPortal();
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
    note.textContent = "Signed in securely with Supabase. You see only consented referrals.";
    if (isLoggedIn()) await proceedAfterAuth();
    else showLogin();
  } else {
    note.textContent = "Prototype — dev mode (no authentication).";
    showPortal();
  }
}

void init();
