// Clinician portal — register a patient, get a secure questionnaire link, review the engine's
// analysis when they complete it. Dependency-free. The risk tier, probability, and contributing
// factors all come from the deterministic engine (server-side), not the client and not an LLM.

import { authHeaders, isLive, isLoggedIn, loadConfig, login, logout } from "./auth.js";

const $ = (id) => document.getElementById(id);
const signin = $("signin");
const app = $("app");
const dashboard = $("dashboard");
const detail = $("detail");
const modal = $("modal");

// Tier -> clinician-facing routing label (NOT a diagnosis). Mirrors the deterministic triage tiers.
const TIER = {
  0: { level: "Low", action: "Routine monitoring", cls: "t0" },
  1: { level: "Some risk factors", action: "Primary-care follow-up", cls: "t1" },
  2: { level: "Some risk factors", action: "Primary-care follow-up", cls: "t1" },
  3: { level: "Elevated", action: "Prompt clinical evaluation", cls: "t3" },
};
const tierInfo = (t) => TIER[t] ?? { level: "Pending", action: "Awaiting completion", cls: "tn" };

const pct = (p) => (p == null ? "—" : `${Math.round(Number(p) * 100)}%`);
const fmtDate = (s) => {
  if (!s) return "—";
  const d = new Date(s);
  return isNaN(d) ? "—" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function api(path, options = {}) {
  const auth = await authHeaders();
  if (!auth) {
    showSignin();
    throw new Error("auth_required");
  }
  const headers = Object.assign({}, options.headers || {}, auth);
  const res = await fetch(path, Object.assign({}, options, { headers }));
  if (res.status === 401 && isLive()) {
    logout();
    showSignin();
    throw new Error("session_expired");
  }
  return res;
}

// ---- Dashboard list ----
async function load() {
  const list = $("list");
  list.innerHTML = '<p class="muted">Loading…</p>';
  try {
    const res = await api("/clinic/screenings");
    if (!res.ok) {
      list.innerHTML = `<p class="muted">Couldn't load screenings (${res.status}).</p>`;
      return;
    }
    const { screenings } = await res.json();
    if (!screenings || screenings.length === 0) {
      list.innerHTML = `<div class="empty">No screenings yet. Click <strong>New screening</strong> to register a patient and generate their secure link.</div>`;
      return;
    }
    const rows = screenings
      .map((s) => {
        const t = tierInfo(s.result ? s.result.tier : null);
        const status =
          s.status === "completed"
            ? `<span class="chip ${t.cls}">${esc(t.level)}</span>`
            : `<span class="chip chip--wait">Awaiting patient</span>`;
        const right =
          s.status === "completed"
            ? `<button class="btn btn--sm btn--primary" data-view="${esc(s.id)}">View analysis</button>`
            : `<button class="btn btn--sm btn--ghost" data-link="${esc(window.location.origin + s.path)}">Copy link</button>`;
        return `<div class="row">
            <div class="row__main">
              <div class="row__name">${esc(s.patientLabel)}</div>
              <div class="row__meta">Created ${fmtDate(s.createdAt)}${s.completedAt ? " · Completed " + fmtDate(s.completedAt) : ""}</div>
            </div>
            <div class="row__status">${status}${s.result ? `<span class="row__pct">${pct(s.result.postTestProb)}</span>` : ""}</div>
            <div class="row__action">${right}</div>
          </div>`;
      })
      .join("");
    list.innerHTML = `<div class="rows">${rows}</div>`;
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    list.innerHTML = `<p class="muted">Couldn't reach the service.</p>`;
  }
}

// ---- Detail / analysis ----
async function showDetail(id) {
  dashboard.hidden = true;
  detail.hidden = false;
  const body = $("detailBody");
  body.innerHTML = '<p class="muted">Loading analysis…</p>';
  try {
    const res = await api(`/clinic/screenings/${encodeURIComponent(id)}`);
    if (!res.ok) {
      body.innerHTML = `<p class="muted">Couldn't load this screening (${res.status}).</p>`;
      return;
    }
    body.innerHTML = renderDetail(await res.json());
  } catch {
    body.innerHTML = `<p class="muted">Couldn't reach the service.</p>`;
  }
}

function renderDetail(s) {
  const r = s.result || {};
  const t = tierInfo(r.tier);
  const tr = r.trace || {};
  const factors = (tr.factors || [])
    .map((f) => `<li><span>${esc(f.label)}</span><span class="mono">×${f.multiplier}</span></li>`)
    .join("");
  const signals = (tr.signals || [])
    .map((g) => `<li><span>${esc(g.label)}</span><span class="mono">×${g.lr}</span></li>`)
    .join("");
  return `
    <div class="detail__head">
      <h1 class="page__title">${esc(s.patientLabel)}</h1>
      <span class="chip ${t.cls} chip--lg">${esc(t.level)} risk</span>
    </div>
    <p class="muted">Born ${fmtDate(s.patientDob)} · Screened ${fmtDate(s.completedAt)} · Screening &amp; triage only — not a diagnosis.</p>

    <div class="cards">
      <div class="metric">
        <div class="metric__value">${pct(r.postTestProb)}</div>
        <div class="metric__label">Estimated likelihood</div>
        <div class="metric__hint">post-screening, this individual</div>
      </div>
      <div class="metric">
        <div class="metric__value">${r.recall ? `${r.recall.correct}/${r.recall.total}` : "—"}</div>
        <div class="metric__label">Word recall</div>
        <div class="metric__hint">delayed memory task</div>
      </div>
      <div class="metric">
        <div class="metric__value">${r.mood ? (r.mood.positive ? "Positive" : "Negative") : "—"}</div>
        <div class="metric__label">Mood screen (PHQ-2)</div>
        <div class="metric__hint">${r.mood ? "score " + r.mood.phq2 + "/6" : ""}</div>
      </div>
    </div>

    <div class="reco reco--${t.cls}">
      <div class="reco__label">Recommended next step</div>
      <div class="reco__action">${esc(t.action)}</div>
    </div>

    <section class="panel">
      <h2 class="panel__title">How the estimate was reached</h2>
      <p class="muted small">A transparent, deterministic breakdown — every input and how it moved the estimate. No black box.</p>
      <div class="trace">
        <div class="trace__step"><span>Age-group baseline</span><span class="mono">${tr.baselinePercent != null ? tr.baselinePercent + "%" : "—"}</span></div>
        ${factors ? `<div class="trace__group"><div class="trace__h">Risk factors</div><ul class="trace__list">${factors}</ul></div>` : ""}
        <div class="trace__step trace__step--mid"><span>Pre-screening estimate</span><span class="mono">${tr.preTestPercent != null ? tr.preTestPercent + "%" : "—"}</span></div>
        ${signals ? `<div class="trace__group"><div class="trace__h">Screening signals</div><ul class="trace__list">${signals}</ul></div>` : ""}
        <div class="trace__step trace__step--final"><span>Post-screening estimate</span><span class="mono">${tr.postTestPercent != null ? tr.postTestPercent + "%" : pct(r.postTestProb)}</span></div>
      </div>
    </section>

    <p class="muted small">Placeholder model pending calibration and clinical sign-off. Decision support for a clinician; not a diagnosis or an automated verdict.</p>
  `;
}

// ---- New screening ----
function openModal() {
  $("newForm").reset();
  $("newForm").hidden = false;
  $("linkBox").hidden = true;
  modal.hidden = false;
  $("patientLabel").focus();
}
function closeModal() {
  modal.hidden = true;
}

$("newForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const patientLabel = $("patientLabel").value.trim();
  if (!patientLabel) return;
  const patientDob = $("patientDob").value || null;
  $("modalCreate").disabled = true;
  try {
    const res = await api("/clinic/screenings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ patientLabel, patientDob }),
    });
    if (!res.ok) throw new Error();
    const { path } = await res.json();
    $("linkInput").value = window.location.origin + path;
    $("newForm").hidden = true;
    $("linkBox").hidden = false;
    void load();
  } catch {
    /* leave modal open */
  } finally {
    $("modalCreate").disabled = false;
  }
});

$("copyLink").addEventListener("click", async () => {
  const v = $("linkInput").value;
  try {
    await navigator.clipboard.writeText(v);
    $("copyLink").textContent = "Copied";
    setTimeout(() => ($("copyLink").textContent = "Copy"), 1500);
  } catch {
    $("linkInput").select();
  }
});

$("newBtn").addEventListener("click", openModal);
$("modalCancel").addEventListener("click", closeModal);
$("modalDone").addEventListener("click", closeModal);

// Event delegation for the dynamic list.
$("list").addEventListener("click", async (e) => {
  const view = e.target.closest("[data-view]");
  if (view) return void showDetail(view.getAttribute("data-view"));
  const link = e.target.closest("[data-link]");
  if (link) {
    const url = link.getAttribute("data-link");
    try {
      await navigator.clipboard.writeText(url);
      link.textContent = "Copied";
      setTimeout(() => (link.textContent = "Copy link"), 1500);
    } catch {
      window.prompt("Copy this link:", url);
    }
  }
});

$("backBtn").addEventListener("click", () => {
  detail.hidden = true;
  dashboard.hidden = false;
  void load();
});

// ---- Auth views ----
function showSignin() {
  app.hidden = true;
  signin.hidden = false;
  $("email").focus();
}
function showApp() {
  signin.hidden = true;
  app.hidden = false;
  detail.hidden = true;
  dashboard.hidden = false;
  $("logout").hidden = !isLive();
  void load();
}

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginError").textContent = "";
  $("loginBtn").disabled = true;
  try {
    await login($("email").value.trim(), $("password").value);
    $("password").value = "";
    showApp();
  } catch (err) {
    $("loginError").textContent = (err && err.message) || "Sign-in failed.";
  } finally {
    $("loginBtn").disabled = false;
  }
});

$("logout").addEventListener("click", () => {
  logout();
  showSignin();
});

async function init() {
  await loadConfig();
  $("signinNote").textContent = isLive()
    ? "Secure clinician access."
    : "Prototype — dev mode.";
  if (isLive()) {
    if (isLoggedIn()) showApp();
    else showSignin();
  } else {
    showApp(); // dev shim
  }
}

void init();
