// Clinician workspace — register a patient, get a secure questionnaire link, review the engine's
// analysis when they complete it. Dependency-free. The risk band, probability, and contributing
// factors all come from the deterministic engine (server-side), not the client and not an LLM.

import { authHeaders, isLive, isLoggedIn, loadConfig, login, logout } from "./auth.js";

const $ = (id) => document.getElementById(id);
const signin = $("signin");
const app = $("app");
const dashboard = $("dashboard");
const detail = $("detail");
const modal = $("modal");

// Tier -> semantic risk band (Direction A: Low / Some / Elevated). Routing label, NOT a diagnosis.
const BAND = {
  0: { label: "Low risk", color: "var(--risk-low)", cls: "low", action: "Routine monitoring" },
  1: { label: "Some risk factors", color: "var(--risk-some)", cls: "some", action: "Primary-care follow-up" },
  2: { label: "Some risk factors", color: "var(--risk-some)", cls: "some", action: "Primary-care follow-up" },
  3: { label: "Elevated risk", color: "var(--risk-elevated)", cls: "elev", action: "Prompt clinical evaluation" },
};
const bandOf = (t) =>
  t == null ? { label: "—", color: "var(--text-disabled)", cls: "none", action: "Awaiting completion" } : BAND[t] || BAND[1];

const pct = (p) => (p == null ? "—" : `${Math.round(Number(p) * 100)}%`);
const fmtDate = (s) => {
  if (!s) return "—";
  const d = new Date(s);
  return isNaN(d) ? "—" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const initials = (s) =>
  String(s || "?").replace(/[^a-zA-Z ]/g, " ").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";

// Semantic risk bar (table cell): track + semantic fill + mono % + labeled band.
function riskBar(prob, b) {
  const p = Math.round((Number(prob) || 0) * 100);
  return `<div class="risk">
    <div class="risk__row">
      <div class="risk__track"><div class="risk__fill" style="width:${p}%;background:${b.color}"></div></div>
      <span class="risk__pct">${p}%</span>
    </div>
    <span class="risk__label" style="color:${b.color}">${esc(b.label)}</span>
  </div>`;
}

// Radial gauge (detail view) — pure CSS conic-gradient, semantic fill, mono % in the hole.
function gaugeConic(prob, color) {
  const p = Math.round((Number(prob) || 0) * 100);
  return `<div class="gauge" style="background:conic-gradient(${color} 0% ${p}%, var(--risk-track) ${p}% 100%)">
    <div class="gauge__hole"><span class="gauge__pct">${p}%</span><span class="gauge__cap">likelihood</span></div>
  </div>`;
}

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

// ---- Dashboard: stat strip + patient table ----
let allScreenings = [];
let query = "";

async function load() {
  $("list").innerHTML = '<p class="muted">Loading…</p>';
  try {
    const res = await api("/clinic/screenings");
    if (!res.ok) {
      $("list").innerHTML = `<div class="panel"><div class="empty">Couldn't load screenings (${res.status}).</div></div>`;
      return;
    }
    const { screenings } = await res.json();
    allScreenings = Array.isArray(screenings) ? screenings : [];
    renderList();
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    $("list").innerHTML = `<div class="panel"><div class="empty">Couldn't reach the service.</div></div>`;
  }
}

function rowHtml(s) {
  const done = s.status === "completed";
  const b = bandOf(done && s.result ? s.result.tier : null);
  const status = done
    ? `<span class="chip chip--done">Completed</span>`
    : `<span class="chip chip--wait">Awaiting</span>`;
  const risk = done && s.result ? riskBar(s.result.postTestProb, b) : `<span class="empty-dash">—</span>`;
  const action = done
    ? `<button class="btn btn--ghost btn--sm" data-view="${esc(s.id)}">View</button>`
    : `<button class="btn btn--ghost btn--sm" data-link="${esc(window.location.origin + s.path)}">Copy link</button>`;
  const date = fmtDate(done ? s.completedAt : s.createdAt);
  return `<div class="trow">
    <div class="cell cell--patient"><div class="ptile">${initials(s.patientLabel)}</div><div class="pname">${esc(s.patientLabel)}</div></div>
    <div class="cell cell--date">${date}</div>
    <div class="cell">${status}</div>
    <div class="cell">${risk}</div>
    <div class="cell cell--action">${action}</div>
  </div>`;
}

function renderList() {
  const list = $("list");
  const total = allScreenings.length;
  const completed = allScreenings.filter((s) => s.status === "completed").length;
  const awaiting = total - completed;
  const elevated = allScreenings.filter((s) => s.result && s.result.tier === 3).length;

  const stats = `<div class="stats">
    <div class="stat"><div class="microlabel">Total patients</div><div class="stat__n">${total}</div></div>
    <div class="stat"><div class="microlabel">Completed</div><div class="stat__n">${completed}</div></div>
    <div class="stat"><div class="microlabel">Awaiting</div><div class="stat__n">${awaiting}</div></div>
    <div class="stat"><div class="microlabel">Elevated risk</div><div class="stat__n" style="color:var(--risk-elevated)">${elevated}</div></div>
  </div>`;

  const q = query.trim().toLowerCase();
  const items = q ? allScreenings.filter((s) => String(s.patientLabel || "").toLowerCase().includes(q)) : allScreenings;

  let body;
  if (total === 0) {
    body = `<div class="panel"><div class="empty">No screenings yet. Click <strong>New screening</strong> to register a patient and generate their secure link.</div></div>`;
  } else if (items.length === 0) {
    body = `<div class="panel"><div class="empty">No patients match “${esc(query)}”.</div></div>`;
  } else {
    body = `<div class="panel">
      <div class="thead"><span>Patient</span><span>Date</span><span>Status</span><span>Risk</span><span>Action</span></div>
      <div class="tbody">${items.map(rowHtml).join("")}</div>
    </div>`;
  }
  list.innerHTML = stats + body;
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
  const b = bandOf(r.tier);
  const tr = r.trace || {};
  const p = Math.round((Number(r.postTestProb) || 0) * 100);
  const factors = (tr.factors || [])
    .map((f) => `<li><span>${esc(f.label)}</span><span class="mono">×${f.multiplier}</span></li>`).join("");
  const signals = (tr.signals || [])
    .map((g) => `<li><span>${esc(g.label)}</span><span class="mono">×${g.lr}</span></li>`).join("");
  const recall = r.recall ? `${r.recall.correct}/${r.recall.total}` : "—";
  const mood = r.mood ? (r.mood.positive ? "Positive" : "Negative") : "—";
  const moodH = r.mood ? `PHQ-2 ${r.mood.phq2}/6` : "";
  const ageBand = tr.ageBand || "—";

  return `
    <div class="dhead">
      <div class="who">
        <div class="ptile ptile--lg">${initials(s.patientLabel)}</div>
        <div>
          <h1 class="h1">${esc(s.patientLabel)}</h1>
          <p class="dmeta">Born ${fmtDate(s.patientDob)} · Screened ${fmtDate(s.completedAt)}</p>
        </div>
      </div>
      <span class="riskband riskband--${b.cls}">${esc(b.label)}</span>
    </div>

    <div class="dgrid">
      <div class="card card--gauge">
        <div class="microlabel">Risk estimate</div>
        <div class="gaugewrap">${gaugeConic(r.postTestProb, b.color)}</div>
        <span class="riskband riskband--${b.cls}">${esc(b.label)}</span>
      </div>
      <div class="dcol">
        <div class="statrow">
          <div class="dstat"><div class="microlabel">Word recall</div><div class="dstat__v">${recall}</div><div class="dstat__h">delayed memory</div></div>
          <div class="dstat"><div class="microlabel">Mood</div><div class="dstat__v">${mood}</div><div class="dstat__h">${esc(moodH)}</div></div>
          <div class="dstat"><div class="microlabel">Age band</div><div class="dstat__v">${esc(ageBand)}</div><div class="dstat__h">prior anchor</div></div>
        </div>
        <div class="card reco reco--${b.cls}">
          <div class="microlabel">Recommended next step</div>
          <div class="reco__action">${esc(b.action)}</div>
          <div class="reco__hint">Decision support for the clinician — not a diagnosis or an automated verdict.</div>
        </div>
      </div>
    </div>

    <div class="card">
      <div class="section">How the estimate was reached</div>
      <p class="sub" style="margin-top:6px">A transparent, deterministic breakdown — every input and how it moved the estimate.</p>
      <div class="bd">
        <div class="bd__step"><span>Age-group baseline</span><span class="mono">${tr.baselinePercent != null ? tr.baselinePercent + "%" : "—"}</span></div>
        ${factors ? `<div class="bd__h">Risk factors</div><ul class="bd__list">${factors}</ul>` : ""}
        <div class="bd__step"><span>Pre-screening estimate</span><span class="mono">${tr.preTestPercent != null ? tr.preTestPercent + "%" : "—"}</span></div>
        ${signals ? `<div class="bd__h">Screening signals</div><ul class="bd__list">${signals}</ul>` : ""}
        <div class="bd__step bd__step--final"><span>Post-screening estimate</span><span class="mono">${tr.postTestPercent != null ? tr.postTestPercent + "%" : p + "%"}</span></div>
      </div>
    </div>

    <p class="muted small" style="margin-top:16px">Placeholder model pending calibration and clinical sign-off. Decision support for a clinician; not a diagnosis.</p>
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
$("search").addEventListener("input", (e) => {
  query = e.target.value;
  renderList();
});

// Event delegation for the dynamic table.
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
  $("signinNote").textContent = isLive() ? "Secure clinician access." : "Prototype — dev mode.";
  if (isLive()) {
    if (isLoggedIn()) showApp();
    else showSignin();
  } else {
    showApp(); // dev shim
  }
}

void init();
