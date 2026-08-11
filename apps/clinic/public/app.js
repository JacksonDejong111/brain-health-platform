// Clinician workspace — register a patient, get a secure questionnaire link, review the engine's
// analysis when they complete it. Dependency-free, fully localized (EN/ES/FR/DE) via i18n.js.
// The risk band, probability, and contributing factors all come from the deterministic engine.

import {
  authHeaders, isLive, isLoggedIn, loadConfig, login, logout,
  requestPasswordReset, recoveryToken, setPassword, startIdleLogout,
  ssoSignIn, sessionFromHash,
  mfaStep, enrollMfa, challengeMfa, verifyMfa, verifiedFactorId,
} from "./auth.js";
import { t, getLang, setLang, LANGS, applyStatic } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const signin = $("signin");
const app = $("app");
const dashboard = $("dashboard");
const detail = $("detail");
const modal = $("modal");
const reset = $("reset");
let recoveryAccess = null;
let currentDetail = null; // cached single screening (Recent) — language switch re-renders it
let currentPatient = null; // cached patient-detail payload (timeline page)
let selectedVisitId = null; // which completed visit's analysis is shown on the patient page

// Tier -> semantic risk band. Labels/actions are i18n keys, resolved via t() at render time so a
// language switch re-translates everything. Routing label, NOT a diagnosis.
const BANDS = {
  0: { labelKey: "bandLow", actionKey: "actRoutine", color: "var(--risk-low)", cls: "low" },
  1: { labelKey: "bandSome", actionKey: "actPrimary", color: "var(--risk-some)", cls: "some" },
  2: { labelKey: "bandSome", actionKey: "actPrimary", color: "var(--risk-some)", cls: "some" },
  3: { labelKey: "bandElev", actionKey: "actPrompt", color: "var(--risk-elevated)", cls: "elev" },
};
function bandOf(tier) {
  if (tier == null) return { label: "—", action: t("actAwaiting"), color: "var(--text-disabled)", cls: "none" };
  const b = BANDS[tier] || BANDS[1];
  return { label: t(b.labelKey), action: t(b.actionKey), color: b.color, cls: b.cls };
}

const pct = (p) => (p == null ? "—" : `${Math.round(Number(p) * 100)}%`);
const fmtDate = (s) => {
  if (!s) return "—";
  const d = new Date(s);
  return isNaN(d) ? "—" : d.toLocaleDateString(getLang(), { year: "numeric", month: "short", day: "numeric" });
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
// Absolute questionnaire link for a screening. On a branded instance (brand.js sets __DP_SCREEN_BASE__),
// point invites at the BRANDED questionnaire so they open the reskin, not the base dark app. `path` is the
// server-issued "/screen?token=XXX"; unbranded it is returned as-is (prefixed with the origin).
const screenLink = (path) => {
  const base = typeof window !== "undefined" && window.__DP_SCREEN_BASE__;
  if (!base) return window.location.origin + path;
  const tok = (String(path).split("token=")[1] || "");
  return window.location.origin + base + (base.indexOf("?") >= 0 ? "&" : "?") + "token=" + tok;
};
const decOf = (n) => { const s = String(n); const i = s.indexOf("."); return i < 0 ? 0 : s.length - i - 1; };
const prefersReduce = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

// Count one [data-count] element up to its value (ease-out), or set it instantly when `instant`.
function runCount(el, instant) {
  const target = parseFloat(el.getAttribute("data-count"));
  if (!isFinite(target)) return;
  const dec = parseInt(el.getAttribute("data-count-dec") || "0", 10);
  const pre = el.getAttribute("data-count-prefix") || "";
  const suf = el.getAttribute("data-count-suffix") || "";
  const fmt = (v) => `${pre}${v.toFixed(dec)}${suf}`;
  if (instant || target === 0) { el.textContent = fmt(target); return; }
  const dur = 975; // count-up duration (30% slower than the original 750ms)
  const ease = (x) => 1 - Math.pow(1 - x, 3);
  let start = null;
  const step = (ts) => {
    if (start == null) start = ts;
    const x = Math.min(1, (ts - start) / dur);
    el.textContent = fmt(target * ease(x));
    if (x < 1) requestAnimationFrame(step);
    else el.textContent = fmt(target);
  };
  requestAnimationFrame(step);
}

// Bar fill: data-grow="w:73" (width %) or data-grow="h:50" (height %).
function applyGrow(el) {
  const [axis, v] = (el.getAttribute("data-grow") || "").split(":");
  if (axis === "w") el.style.width = `${v}%`;
  else if (axis === "h") el.style.height = `${v}%`;
}
// Set a semicircle gauge's fill. The OBSERVED element is the .gaugearc WRAPPER (an HTML div), not the
// inner SVG <path> — IntersectionObserver does not reliably report intersections for SVG elements on
// iOS Safari, which left the arc completely empty on mobile (the risk BARS animate fine because they are
// HTML divs). We watch the div, then set the path's dash offset so the CSS transition draws the arc.
function setGaugeFill(wrapper) {
  const path = wrapper.querySelector(".gaugearc__val[data-fill]");
  if (path) path.style.strokeDashoffset = path.getAttribute("data-fill");
}
function finalizeEl(el) {
  if (el.matches("[data-count]")) runCount(el, true);
  else if (el.matches("[data-grow]")) applyGrow(el);
  else if (el.matches(".gaugearc")) setGaugeFill(el);
  else if (el.matches("[data-left]")) el.style.left = el.getAttribute("data-left"); // slide-in marker (cognitive-profile lean)
  else if (el.matches("[data-reveal]")) el.classList.add("is-in");
}
function animateEl(el) {
  if (el.matches("[data-count]")) runCount(el, false);
  else if (el.matches("[data-grow]")) applyGrow(el);
  else if (el.matches(".gaugearc")) setGaugeFill(el);
  else if (el.matches("[data-left]")) el.style.left = el.getAttribute("data-left");
  else if (el.matches("[data-reveal]")) { el.classList.add("donut--anim"); requestAnimationFrame(() => el.classList.add("is-in")); }
}
const ANIM_SEL = "[data-count],[data-grow],.gaugearc,[data-left],[data-reveal]";

let viewObserver = null;
// Settle a freshly-rendered view. animate=true -> each number counts up / each chart fills the moment
// it scrolls into view (CSS transitions gated by .anim-on). animate=false (search, language switch) or
// reduced-motion -> jump straight to final values, no motion.
function settle(root, animate) {
  if (viewObserver) { viewObserver.disconnect(); viewObserver = null; }
  if (!root) return;
  if (!animate || prefersReduce()) {
    root.classList.remove("anim-on");
    root.querySelectorAll(ANIM_SEL).forEach(finalizeEl);
    return;
  }
  root.classList.add("anim-on");
  viewObserver = new IntersectionObserver((entries, obs) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      obs.unobserve(e.target); // fire once
      animateEl(e.target);
    }
  }, { threshold: 0.35 });
  root.querySelectorAll(ANIM_SEL).forEach((el) => viewObserver.observe(el));
}
const animateDetail = () => settle($("detailBody"), true);
// PDF/print: numbers count up from 0 via data-count, but the print snapshot can capture them before
// the animation runs — especially inside a collapsed breakdown, whose 0-height elements never
// intersect the viewport and never get expanded. Finalize every animated element to its real value
// before printing so the PDF shows the true figures (baseline %, ×multipliers, post-test %), not 0.
window.addEventListener("beforeprint", () => {
  document.querySelectorAll(ANIM_SEL).forEach(finalizeEl);
});
// Count-up span helper for inline values.
const countSpan = (val, opts = "") => `<span data-count="${val}"${opts}>0</span>`;
const initials = (s) =>
  String(s || "?").replace(/[^a-zA-Z ]/g, " ").trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join("").toUpperCase() || "?";
// MRN label — but if the entered value already self-labels ("MRN-1005"), don't prepend another "MRN"
// (the field placeholder suggests that format), so it never reads "MRN MRN-1005".
const mrnText = (mrn) => (/mrn/i.test(String(mrn)) ? String(mrn) : t("mrnLabel", { mrn }));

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
// Semicircle "speedometer" arc gauge — rounded caps, our risk colorway. pathLength=100 lets the
// dash offset map directly to the percentage. Rendered EMPTY (offset 100) with data-fill = target so
// animateDetail() can transition it to value; the % counts up via data-count.
function gaugeArc(prob, color, capKey = "gaugeCap") {
  const p = Math.round((Number(prob) || 0) * 100);
  const d = "M6 52 A44 44 0 0 1 94 52";
  // Always draw a tiny leading segment from the LEFT start so the rounded-cap "dot" sits at the left
  // even at 0% (fills grow from the left; without this the 0% residual cap rendered on the right).
  const fillP = Math.max(p, 2);
  return `<div class="gaugearc">
    <svg class="gaugearc__svg" viewBox="0 0 100 58" aria-hidden="true">
      <path class="gaugearc__track" d="${d}" pathLength="100"></path>
      <path class="gaugearc__val" d="${d}" pathLength="100" data-fill="${100 - fillP}" style="stroke:${color};stroke-dashoffset:100"></path>
    </svg>
    <div class="gaugearc__center"><span class="gauge__pct" data-count="${p}" data-count-suffix="%">0%</span><span class="gauge__cap">${esc(t(capKey))}</span></div>
  </div>`;
}

// ---- Export (CSV + print/PDF) ----
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
// Full data export — one comprehensive row per screening, built server-side (all test data +
// dynamically-flattened questionnaire answers, so it stays in sync as the questionnaire changes).
async function exportCsv() {
  try {
    const res = await api("/clinic/export.csv");
    if (!res.ok) return;
    download("dementia-screenings.csv", await res.text(), "text/csv;charset=utf-8");
  } catch { /* ignore */ }
}
// Pre-organized Excel workbook (Summary dashboard + full Data sheet), built server-side. Binary, so we
// stream it as a blob rather than text.
async function exportXlsx() {
  try {
    const res = await api("/clinic/export.xlsx");
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "dementia-screenings.xlsx";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch { /* ignore */ }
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
let allScreenings = []; // screening-level rows (Reports/Overview aggregates)
let allPatients = []; // patient-level rows (the main list)
let query = "";
let view = "patients"; // patients (workstation) | dashboard (overview) | reports | settings
let listMode = "list"; // list | grid
let dueFilter = "all"; // all | due (due_soon + overdue)
let calMonth = null; // Date (1st of the displayed calendar month); null = current month
let calDayKey = null; // selected calendar day "y-m-d" filtering the list, or null
const selected = new Set(); // patient ids ticked for export

const SKEL_ROW = `<div class="trow">
  <div class="cell cell--cbx"><div class="skel skel--cbx"></div></div>
  <div class="cell cell--patient"><div class="skel skel--avatar"></div><div class="skel skel--line"></div></div>
  <div class="cell"><div class="skel skel--sm"></div></div>
  <div class="cell"><div class="skel skel--bar"></div></div>
  <div class="cell"><div class="skel skel--sm"></div></div>
  <div class="cell"><div class="skel skel--sm"></div></div>
</div>`;
function thead() {
  return `<div class="thead">
    <span class="th-cbx"></span>
    <span>${esc(t("thPatient"))}</span>
    <span>${esc(t("thDetail"))}</span>
    <span>${esc(t("thRisk"))}</span>
    <span>${esc(t("thNext"))}</span>
    <span>${esc(t("thStatus"))}</span>
  </div>`;
}
function skeleton() {
  return `<div class="panel">${thead()}<div class="tbody">${SKEL_ROW.repeat(5)}</div></div>`;
}
function emptyCard(title, bodyHtml) {
  return `<div class="panel"><div class="empty">
    <svg viewBox="0 0 24 24" class="empty__ico" aria-hidden="true"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4h6v3H9z"/><path d="M9 12h6M9 16h4"/></svg>
    <div class="empty__title">${esc(title)}</div><p>${bodyHtml}</p>
  </div></div>`;
}

async function load() {
  $("list").innerHTML = skeleton();
  try {
    const [pRes, sRes] = await Promise.all([api("/clinic/patients"), api("/clinic/screenings")]);
    if (!pRes.ok) {
      $("list").innerHTML = emptyCard(t("errLoadTitle"), esc(t("errLoadBody", { code: pRes.status })));
      return;
    }
    allPatients = ((await pRes.json()).patients) || [];
    allScreenings = sRes.ok ? (((await sRes.json()).screenings) || []) : [];
    renderView();
    // Warm the AD8 instrument content now (fire-and-forget) so opening a patient doesn't trigger a
    // second, animation-wiping re-render on first view (see showPatient's ensureAd8Content path).
    void ensureAd8Content();
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    $("list").innerHTML = emptyCard(t("errReachTitle"), esc(t("errReachBody")));
  }
}

// Compact inline risk indicator (bar + mono %) — the table's core column.
function riskCell(prob, b) {
  const p = Math.round((Number(prob) || 0) * 100);
  return `<div class="riskcell"><div class="riskcell__track"><div class="riskcell__fill" data-grow="w:${p}" style="width:0;background:${b.color}"></div></div><span class="riskcell__pct" data-count="${p}" data-count-suffix="%">0%</span></div>`;
}

// "Next screening" badge (clickable -> cadence override). Drives the recall workflow.
function dueBadge(p) {
  const s = p.dueStatus;
  let cls = "wait", label = t("dueAwaiting");
  if (s === "pending") { cls = "pending"; label = t("duePending"); }
  else if (s === "up_to_date") { cls = "ok"; label = t("dueUpToDate"); }
  else if (s === "due_soon" || s === "overdue") {
    const days = p.nextDue ? Math.round((new Date(p.nextDue).getTime() - Date.now()) / 86400000) : 0;
    if (s === "overdue") { cls = "over"; label = t("dueOverdue", { n: Math.abs(days) }); }
    else { cls = "soon"; label = days <= 0 ? t("dueNow") : t("dueIn", { n: days }); }
  }
  return `<button class="due due--${cls}" type="button" data-interval="${esc(p.id)}" title="${esc(t("setCadence"))}">${esc(label)}</button>`;
}

// Prognostic monitoring-risk badge (clinician-only) — shown only for the actionable strata (elevated /
// typical) on a rule-out screen; it explains why the re-screen interval was shortened. Never a diagnosis.
function monBadge(p) {
  const lc = p.latestCompleted;
  const s = lc && lc.result ? lc.result.monitoringRisk : null;
  if (s !== "elevated" && s !== "typical") return ""; // low / null -> no badge (keep the list clean)
  return `<span class="monbadge monbadge--${esc(s)}" title="${esc(t("monitorRiskHint"))}">${esc(t("monitorRisk_" + s))}</span>`;
}

// A patient row: latest COMPLETED screening drives risk/last-screened; a pending invite shows as such.
function rowHtml(p) {
  const lc = p.latestCompleted;
  const done = !!lc;
  const pending = !!(p.latest && p.latest.status === "invited" && (!lc || p.latest.id !== lc.id));
  const b = bandOf(done && lc.result ? lc.result.tier : null);
  const sel = selected.has(p.id);
  const risk = done && lc.result ? riskCell(lc.result.postTestProb, b) : `<span class="empty-dash">—</span>`;
  const lastScreened = done ? fmtDate(lc.completedAt) : esc(t("never"));
  const action = pending
    ? `<button class="linkbtn" type="button" data-link="${esc(screenLink(p.latest.path))}">${esc(t("btnCopyLink"))}</button>`
    : `<button class="linkbtn" type="button" data-screen="${esc(p.id)}">${esc(t("screenAgain"))}</button>`;
  const status = done
    ? `<span class="chip chip--done">${esc(t("chipCompleted"))}</span>`
    : `<span class="chip chip--wait">${esc(t("chipAwaiting"))}</span>`;
  return `<div class="trow trow--click" data-patient="${esc(p.id)}">
    <div class="cell cell--cbx"><label class="cbx"><input type="checkbox" data-select="${esc(p.id)}" ${sel ? "checked" : ""} aria-label="Select" /></label></div>
    <div class="cell cell--patient"><div class="ptile">${initials(p.label)}</div><div class="pcol"><div class="pname">${esc(p.label)}</div><div class="psub">${p.mrn ? esc(mrnText(p.mrn)) + " · " : ""}${esc(t("screeningsN", { n: p.screeningCount }))}</div></div></div>
    <div class="cell cell--detail"><span class="detail-when">${lastScreened}</span></div>
    <div class="cell">${risk}</div>
    <div class="cell cell--due">${dueBadge(p)}${monBadge(p)}</div>
    <div class="cell cell--status">${status}${action}</div>
  </div>`;
}

function gridCard(p) {
  const lc = p.latestCompleted;
  const done = !!lc;
  const pending = !!(p.latest && p.latest.status === "invited" && (!lc || p.latest.id !== lc.id));
  const b = bandOf(done && lc.result ? lc.result.tier : null);
  const sel = selected.has(p.id);
  const foot = done && lc.result
    ? `${riskCell(lc.result.postTestProb, b)}<span class="riskband riskband--${b.cls}" style="margin-top:8px">${esc(b.label)}</span>`
    : pending
      ? `<button class="linkbtn" type="button" data-link="${esc(screenLink(p.latest.path))}">${esc(t("btnCopyLink"))}</button>`
      : "";
  return `<div class="pcard trow--click" data-patient="${esc(p.id)}">
    <label class="cbx pcard__cbx"><input type="checkbox" data-select="${esc(p.id)}" ${sel ? "checked" : ""} aria-label="Select" /></label>
    <div class="ptile ptile--lg">${initials(p.label)}</div>
    <div class="pcard__name">${esc(p.label)}</div>
    <div class="pcard__meta">${dueBadge(p)}</div>
    <div class="pcard__foot">${foot}</div>
  </div>`;
}

function statsHtml() {
  const total = allPatients.length;
  const completed = allPatients.filter((p) => p.completedCount > 0).length;
  const awaiting = total - completed;
  const elevated = allPatients.filter((p) => p.latest && p.latest.result && p.latest.result.tier === 3).length;
  return `<div class="stats">
    <div class="stat"><div class="microlabel">${esc(t("statTotal"))}</div><div class="stat__n">${countSpan(total)}</div></div>
    <div class="stat"><div class="microlabel">${esc(t("statCompleted"))}</div><div class="stat__n">${countSpan(completed)}</div></div>
    <div class="stat"><div class="microlabel">${esc(t("statAwaiting"))}</div><div class="stat__n">${countSpan(awaiting)}</div></div>
    <div class="stat"><div class="microlabel">${esc(t("statElevated"))}</div><div class="stat__n" style="color:var(--risk-elevated)">${countSpan(elevated)}</div></div>
  </div>`;
}

function listBodyHtml() {
  const total = allPatients.length;
  const q = query.trim().toLowerCase();
  let items = q
    ? allPatients.filter((p) =>
        String(p.label || "").toLowerCase().includes(q) || String(p.mrn || "").toLowerCase().includes(q))
    : allPatients;
  if (dueFilter === "due") items = items.filter((p) => p.dueStatus === "due_soon" || p.dueStatus === "overdue");
  let banner = "";
  if (calDayKey) {
    items = items.filter((p) => patientDueDay(p) === calDayKey);
    const [yy, mm, dd] = calDayKey.split("-").map(Number);
    const label = new Date(yy, mm, dd).toLocaleDateString(getLang(), { weekday: "long", month: "short", day: "numeric" });
    banner = `<div class="dayfilter"><span>${esc(t("dueOnDate", { date: label }))}</span><button class="btn btn--ghost btn--sm" type="button" data-cal-clear>${esc(t("calBack"))}</button></div>`;
  }
  if (total === 0) return emptyCard(t("emptyNoneTitle"), t("emptyNoneBody"));
  if (items.length === 0) {
    if (calDayKey) return banner + emptyCard(t("emptyNoDueTitle"), t("dueDayNoneBody"));
    return dueFilter === "due"
      ? emptyCard(t("emptyNoDueTitle"), t("emptyNoDueBody"))
      : emptyCard(t("emptyNoMatchTitle"), t("emptyNoMatchBody", { q: esc(query) }));
  }
  const body = listMode === "grid"
    ? `<div class="pgrid">${items.map(gridCard).join("")}</div>`
    : `<div class="panel">${thead()}<div class="tbody">${items.map(rowHtml).join("")}</div></div>`;
  return banner + body;
}

// ---- Left rail cards (calendar · domains · screening mode · risk donut) ----
const dayKey = (d) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
// Which calendar day a patient lands on: overdue collapses onto today; otherwise their next-due date.
function patientDueDay(p) {
  if (!p.nextDue) return null;
  if (p.dueStatus === "overdue") { const t = new Date(); t.setHours(0, 0, 0, 0); return dayKey(t); }
  if (p.dueStatus === "due_soon" || p.dueStatus === "up_to_date") return dayKey(new Date(p.nextDue));
  return null; // pending invite / never screened -> no due date to plan
}
function dueCountsByDay() {
  const map = {};
  for (const p of allPatients) {
    const k = patientDueDay(p);
    if (!k) continue;
    map[k] = map[k] || { due: 0, overdue: 0 };
    if (p.dueStatus === "overdue") map[k].overdue++; else map[k].due++;
  }
  return map;
}
// Active "due" calendar: month nav, markers on days with patients due, click a day to filter the list.
function calendarCard() {
  const now = new Date(); now.setHours(0, 0, 0, 0);
  const base = calMonth || new Date(now.getFullYear(), now.getMonth(), 1);
  const y = base.getFullYear(), m = base.getMonth();
  const monthName = base.toLocaleDateString(getLang(), { month: "long", year: "numeric" });
  const first = new Date(y, m, 1).getDay();
  const days = new Date(y, m + 1, 0).getDate();
  const counts = dueCountsByDay();
  const wdays = [];
  for (let i = 0; i < 7; i++) wdays.push(new Date(2023, 0, 1 + i).toLocaleDateString(getLang(), { weekday: "short" }).slice(0, 2));
  let cells = "";
  for (let i = 0; i < first; i++) cells += `<span class="cal__cell cal__cell--empty"></span>`;
  for (let d = 1; d <= days; d++) {
    const dd = new Date(y, m, d);
    const k = dayKey(dd);
    const c = counts[k];
    const cls = `cal__cell${dd.getTime() === now.getTime() ? " cal__cell--today" : ""}${calDayKey === k ? " cal__cell--sel" : ""}${c ? " cal__cell--has" : ""}`;
    const dot = c ? `<i class="cal__dot${c.overdue ? " cal__dot--over" : ""}"></i>` : "";
    const title = c ? ` title="${esc(t("calDue", { n: c.due + c.overdue }))}"` : "";
    cells += `<button class="${cls}" type="button" data-cal-day="${k}"${title}>${d}${dot}</button>`;
  }
  return `<div class="card railcard">
    <div class="cal__head"><button class="cal__nav" type="button" data-cal="prev" aria-label="Previous month">‹</button><span class="cal__month">${esc(monthName)}</span><button class="cal__nav" type="button" data-cal="next" aria-label="Next month">›</button></div>
    <div class="cal__grid cal__wdrow">${wdays.map((w) => `<span class="cal__wd">${esc(w)}</span>`).join("")}</div>
    <div class="cal__grid">${cells}</div>
  </div>`;
}
function domainsCard() {
  const items = [["M", "domMemory"], ["L", "domLanguage"], ["E", "domExecutive"]];
  return `<div class="card railcard">
    <div class="microlabel">${esc(t("railDomains"))}</div>
    <div class="domains">${items.map(([g, k]) => `<div class="domain"><div class="domain__tile">${g}</div><span class="domain__l">${esc(t(k))}</span></div>`).join("")}</div>
  </div>`;
}
function modeCard() {
  // Delivery method — stated as fact (was a dead "In clinic — soon" radio; removed for honesty).
  return `<div class="card railcard">
    <div class="microlabel">${esc(t("railMode"))}</div>
    <div class="mode">
      <div class="mode__row"><span class="radio radio--on" aria-hidden="true"></span><span>${esc(t("modeRemote"))}</span></div>
    </div>
  </div>`;
}
function donutCard() {
  const done = allScreenings.filter((s) => s.status === "completed" && s.result);
  const n = done.length;
  const c = { 0: 0, 1: 0, 3: 0 };
  for (const s of done) c[s.result.tier === 0 ? 0 : s.result.tier === 3 ? 3 : 1]++;
  const tot = n || 1;
  const a = (c[0] / tot) * 100, bnd = a + (c[1] / tot) * 100;
  const grad = n
    ? `conic-gradient(var(--risk-low) 0% ${a}%, var(--risk-some) ${a}% ${bnd}%, var(--risk-elevated) ${bnd}% 100%)`
    : `conic-gradient(var(--risk-track) 0% 100%)`;
  return `<div class="card railcard">
    <div class="microlabel">${esc(t("railRiskDist"))}</div>
    <div class="donut" data-reveal style="background:${grad}"><div class="donut__hole"><span class="donut__n">${countSpan(n)}</span><span class="donut__cap">${esc(t("railScreened"))}</span></div></div>
    <div class="donutlegend">
      <span class="dleg"><i class="dleg__sw" style="background:var(--risk-low)"></i>${esc(t("bandLow"))} ${countSpan(c[0])}</span>
      <span class="dleg"><i class="dleg__sw" style="background:var(--risk-some)"></i>${esc(t("bandSome"))} ${countSpan(c[1])}</span>
      <span class="dleg"><i class="dleg__sw" style="background:var(--risk-elevated)"></i>${esc(t("bandElev"))} ${countSpan(c[3])}</span>
    </div>
  </div>`;
}

// Patients view = the workstation (left rail + table/grid). animate=true on view entry; false on
// search / view-toggle re-renders (so it doesn't re-fire on every keystroke).
function renderList(animate = false) {
  $("list").innerHTML = `<div class="ws">
    <aside class="rail">${calendarCard()}${domainsCard()}${modeCard()}${donutCard()}</aside>
    <div class="wsmain">
      <div id="selbar" class="selbar" hidden>
        <span id="selcount" class="selbar__n"></span>
        <span class="selbar__actions">
          <button id="cancelSelBtn" class="btn btn--ghost btn--sm" type="button">${esc(t("cancel"))}</button>
          <button id="delBtn" class="btn btn--danger btn--sm" type="button">${esc(t("delSelected"))}</button>
        </span>
      </div>
      ${listBodyHtml()}
    </div>
  </div>`;
  settle($("list"), animate);
  updateSelBar();
}

// Show the "N selected · Delete" bar only while the clinician has rows ticked.
function updateSelBar() {
  const bar = $("selbar");
  if (!bar) return;
  if (selected.size > 0) {
    bar.hidden = false;
    $("selcount").textContent = t("selCount", { n: selected.size });
  } else {
    bar.hidden = true;
  }
}

// Risk distribution among completed screenings (Overview + Reports).
function riskDistHtml(titleKey = "ovRiskDist") {
  const done = allScreenings.filter((s) => s.status === "completed" && s.result);
  const n = done.length || 1;
  const counts = { 0: 0, 1: 0, 3: 0 };
  for (const s of done) {
    const tier = s.result.tier === 0 ? 0 : s.result.tier === 3 ? 3 : 1;
    counts[tier]++;
  }
  const bar = (tier) => {
    const b = bandOf(tier);
    const w = Math.round((counts[tier] / n) * 100);
    return `<div class="dist"><div class="dist__row"><span>${esc(b.label)}</span><span class="mono">${countSpan(counts[tier])}</span></div>
      <div class="risk__track"><div class="risk__fill" data-grow="w:${w}" style="width:0;background:${b.color}"></div></div></div>`;
  };
  return `<div class="card card--fill"><div class="microlabel">${esc(t(titleKey))}</div>
    <div class="distwrap">${bar(0)}${bar(1)}${bar(3)}</div></div>`;
}

function recentHtml() {
  const recent = allScreenings.slice(0, 5);
  const rows = recent.map((s) => {
    const done = s.status === "completed";
    const chip = done
      ? `<span class="chip chip--done">${esc(t("chipCompleted"))}</span>`
      : `<span class="chip chip--wait">${esc(t("chipAwaiting"))}</span>`;
    const clickable = done ? ` data-view="${esc(s.id)}"` : "";
    return `<div class="recent__row"${clickable}>
      <div class="recent__id"><div class="ptile">${initials(s.patientLabel)}</div><span class="pname">${esc(s.patientLabel)}</span></div>
      ${chip}</div>`;
  }).join("");
  const body = recent.length ? rows : `<p class="muted small">${esc(t("emptyNoneTitle"))}</p>`;
  return `<div class="card"><div class="microlabel">${esc(t("ovRecent"))}</div><div class="recent">${body}</div>
    <button class="btn btn--ghost btn--sm" data-nav-link="patients" type="button" style="margin-top:12px">${esc(t("ovViewAll"))}</button></div>`;
}

function renderOverview(animate = false) {
  $("list").innerHTML = statsHtml() + `<div class="ovgrid">${riskDistHtml()}${recentHtml()}</div>`;
  settle($("list"), animate);
}

function completionCard(rate, completed, total) {
  return `<div class="card card--center">
    <div class="microlabel">${esc(t("repCompletion"))}</div>
    ${gaugeArc(rate, "var(--primary)", "gaugeCapDone")}
    <p class="muted small">${completed} / ${total}</p>
  </div>`;
}

// Completed screenings per day, as a stock-style area+line chart over a selectable range. Markers are
// HTML overlays (an SVG circle would distort under preserveAspectRatio="none"). Hover reads each day.
const TREND_PAD_T = 6, TREND_PAD_B = 6, TREND_H = 52; // viewBox units; geometry shared with wireTrend
let trendRange = 30; // days: 10 | 30 | 180 | 365
// Bucket completed screenings over the selected range: daily (≤30d), weekly (≤180d) or monthly (1y).
function trendData(done) {
  const days = trendRange;
  const lang = getLang();
  const DAY = 86400000;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  let unit, n;
  if (days <= 30) { unit = "day"; n = days; }
  else if (days <= 180) { unit = "week"; n = Math.ceil(days / 7); }
  else { unit = "month"; n = 12; }
  // Bucket end-points, oldest -> newest, aligned so the last bucket includes today.
  const ends = [];
  for (let i = 0; i < n; i++) {
    let d;
    if (unit === "day") { d = new Date(today); d.setDate(today.getDate() - (n - 1 - i)); }
    else if (unit === "week") { d = new Date(today); d.setDate(today.getDate() - (n - 1 - i) * 7); }
    else { d = new Date(today.getFullYear(), today.getMonth() - (n - 1 - i), 1); }
    ends.push(d);
  }
  const counts = new Array(n).fill(0);
  for (const s of done) {
    const c = s.completedAt ? new Date(s.completedAt) : null;
    if (!c || isNaN(c)) continue;
    c.setHours(0, 0, 0, 0);
    let i;
    if (unit === "day") i = (n - 1) - Math.round((today - c) / DAY);
    else if (unit === "week") i = (n - 1) - Math.floor((today - c) / DAY / 7);
    else i = (n - 1) - ((today.getFullYear() * 12 + today.getMonth()) - (c.getFullYear() * 12 + c.getMonth()));
    if (i >= 0 && i < n) counts[i]++;
  }
  const labelOf = (d) => (unit === "month"
    ? d.toLocaleDateString(lang, { month: "short", year: "numeric" })
    : d.toLocaleDateString(lang, { month: "short", day: "numeric" }));
  return {
    counts,
    labels: ends.map(labelOf),
    axisStart: labelOf(ends[0]),
    axisMid: labelOf(ends[Math.floor(n / 2)]),
    axisEnd: labelOf(ends[n - 1]),
  };
}
// Smooth a list of points into one continuous SVG path (quadratic through segment midpoints — rounds
// corners without overshooting below the data, so a 0-day never dips under the baseline).
function smoothPath(pts) {
  if (!pts.length) return "";
  if (pts.length < 3) return "M " + pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" L ");
  let d = `M ${pts[0].x.toFixed(2)},${pts[0].y.toFixed(2)} L ${((pts[0].x + pts[1].x) / 2).toFixed(2)},${((pts[0].y + pts[1].y) / 2).toFixed(2)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) / 2, my = (pts[i].y + pts[i + 1].y) / 2;
    d += ` Q ${pts[i].x.toFixed(2)},${pts[i].y.toFixed(2)} ${mx.toFixed(2)},${my.toFixed(2)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L ${last.x.toFixed(2)},${last.y.toFixed(2)}`;
  return d;
}
function trendCard(done) {
  const { counts, labels } = trendData(done);
  const n = counts.length, max = Math.max(1, ...counts);
  const W = 100, plotH = TREND_H - TREND_PAD_T - TREND_PAD_B;
  const xAt = (i) => (n === 1 ? 0 : (i / (n - 1)) * W);
  const yAt = (v) => TREND_PAD_T + (1 - v / max) * plotH;
  const pts = counts.map((v, i) => ({ x: xAt(i), y: yAt(v) }));
  const base = (TREND_PAD_T + plotH).toFixed(2);
  const linePath = smoothPath(pts);
  const areaPath = `${linePath} L ${W},${base} L 0,${base} Z`;
  // Direction caption: last third of buckets vs first third.
  const third = Math.max(1, Math.floor(n / 3));
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const firstAvg = avg(counts.slice(0, third)), lastAvg = avg(counts.slice(-third));
  const dir = lastAvg > firstAvg * 1.05 ? "up" : lastAvg < firstAvg * 0.95 ? "down" : "flat";
  const dirArrow = dir === "up" ? "↑" : dir === "down" ? "↓" : "→";
  const dirKey = dir === "up" ? "trendUp" : dir === "down" ? "trendDown" : "trendFlat";
  const idxs = n <= 1 ? [0] : [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1];
  const axis = idxs.map((i) => `<span>${esc(labels[i] || "")}</span>`).join("");
  return `<div class="rp-card" id="trendCard">
    <div class="rp-card__h"><span class="rp-card__t">${esc(t("repVolume"))}</span><span class="rp-card__meta rp-dir--${dir}">${dirArrow} ${esc(t(dirKey))}</span></div>
    <div class="trend" role="img" aria-label="${esc(t("repVolume"))}: ${counts.reduce((a, b) => a + b, 0)}" data-counts='${JSON.stringify(counts)}' data-labels='${JSON.stringify(labels)}'>
      <svg class="trend__svg" viewBox="0 0 ${W} ${TREND_H}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="trendGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.22"></stop>
          <stop offset="100%" stop-color="var(--primary)" stop-opacity="0"></stop>
        </linearGradient></defs>
        <path class="trend__area" d="${areaPath}" fill="url(#trendGrad)"></path>
        <path class="trend__line" d="${linePath}" fill="none" stroke="var(--primary)" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></path>
      </svg>
      <div class="trend__cursor" hidden></div>
      <div class="trend__dot"></div>
      <div class="trend__tip" hidden></div>
    </div>
    <div class="rp-axis">${axis}</div>
  </div>`;
}
// Resting dot on the latest bucket + hover read-out (bucket label + count).
function wireTrend() {
  const el = $("list").querySelector(".trend");
  if (!el) return;
  let counts, labels;
  try {
    counts = JSON.parse(el.getAttribute("data-counts") || "[]");
    labels = JSON.parse(el.getAttribute("data-labels") || "[]");
  } catch { return; }
  if (!counts.length) return;
  const max = Math.max(1, ...counts);
  const cursor = el.querySelector(".trend__cursor");
  const dot = el.querySelector(".trend__dot");
  const tip = el.querySelector(".trend__tip");
  const plotH = TREND_H - TREND_PAD_T - TREND_PAD_B;
  const yView = (i) => TREND_PAD_T + (1 - counts[i] / max) * plotH; // raw data vertex (in viewBox units)
  // The line is a midpoint-quadratic smooth (smoothPath): each data vertex is the CONTROL point of the
  // bezier, which the curve approaches but never reaches — so at a peak the DRAWN curve sits below the raw
  // vertex. Evaluate the curve's actual y at vertex i so the dot sits ON the line: B(0.5) works out to
  // 0.125*y[i-1] + 0.75*y[i] + 0.125*y[i+1] (x is evenly spaced). Endpoints are exact (the path L's to them).
  const curveY = (i) =>
    i <= 0 || i >= counts.length - 1 ? yView(i) : 0.125 * yView(i - 1) + 0.75 * yView(i) + 0.125 * yView(i + 1);
  const place = (i) => {
    const xPct = counts.length === 1 ? 0 : (i / (counts.length - 1)) * 100;
    // Position by PERCENT of the container (the SVG stretches its viewBox to fill height via
    // preserveAspectRatio="none"), which also keeps the dot correct under the demos' CSS zoom.
    dot.style.left = `${xPct}%`;
    dot.style.top = `${(curveY(i) / TREND_H) * 100}%`;
    return xPct;
  };
  const last = counts.length - 1;
  place(last);
  el.addEventListener("mousemove", (e) => {
    const r = el.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const i = Math.round(fx * (counts.length - 1));
    const xPct = place(i);
    cursor.hidden = tip.hidden = false;
    cursor.style.left = `${xPct}%`;
    tip.style.left = `${Math.min(92, Math.max(8, xPct))}%`;
    tip.textContent = `${labels[i]}: ${counts[i]}`;
  });
  el.addEventListener("mouseleave", () => { cursor.hidden = tip.hidden = true; place(last); });
}
// Re-render just the trend card (range switch) without re-animating the whole Reports page.
function refreshTrend() {
  const old = $("trendCard");
  if (!old) return;
  const done = allScreenings.filter((s) => s.status === "completed");
  old.outerHTML = trendCard(done);
  wireTrend();
}

// Distribution of the Five-Word Test storage/retrieval/intact pattern across completed screenings.
function memPatternCard(done) {
  const c = { intact: 0, retrieval: 0, storage: 0 };
  let n = 0;
  for (const s of done) {
    const p = s.result && s.result.memoryPattern;
    if (p && p in c) { c[p]++; n++; }
  }
  const rows = [["intact", "patIntact", "var(--risk-low)"], ["retrieval", "patRetrieval", "var(--risk-some)"], ["storage", "patStorage", "var(--risk-elevated)"]];
  const tot = n || 1;
  const body = n
    ? rows.map(([k, lbl, col]) => `<div class="dist"><div class="dist__row"><span>${esc(t(lbl))}</span><span class="mono">${countSpan(c[k])}</span></div><div class="risk__track"><div class="risk__fill" data-grow="w:${Math.round((c[k] / tot) * 100)}" style="width:0;background:${col}"></div></div></div>`).join("")
    : `<p class="muted small" style="margin-top:10px">${esc(t("repNoData"))}</p>`;
  return `<div class="card"><div class="microlabel">${esc(t("repMemPattern"))}</div><div class="distwrap">${body}</div></div>`;
}

// ---- Reports page (redesigned to the supplied mockup): a time-of-day greeting, a KPI strip, the
// screening-volume chart + cognitive-domain distribution, and a highest-risk patient table. All figures
// are derived live from the loaded patients/screenings — no placeholder numbers. ----
function greetPhrase() {
  const h = new Date().getHours();
  return h < 12 ? t("greetMorning") : h < 18 ? t("greetAfternoon") : t("greetEvening");
}
function reportsGreetingHtml() {
  const name = (loadProfile().fullName || "").trim();
  const title = name ? `${greetPhrase()}, ${esc(name)}` : greetPhrase();
  const dateStr = new Date().toLocaleDateString(getLang(), { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const seg = [[7, "rp7"], [30, "rp30"], [90, "rp90"]]
    .map(([d, k]) => `<button class="rp-range__b${d === trendRange ? " rp-range__b--on" : ""}" data-range="${d}" type="button">${esc(t(k))}</button>`).join("");
  return `<div class="rp-head">
    <div>
      <h1 class="rp-greet">${title}</h1>
      <p class="rp-greet__sub">${esc(dateStr)} · ${esc(t("underScreening", { n: allPatients.length }))}</p>
    </div>
    <div class="rp-range" role="group" aria-label="${esc(t("repRange"))}">${seg}</div>
  </div>`;
}
function reportsKpisHtml() {
  const done = allScreenings.filter((s) => s.status === "completed");
  const total = allScreenings.length;
  const now = Date.now(), DAY = 86400000, WEEK = 7 * DAY;
  const screened = allPatients.filter((p) => p.completedCount > 0).length;
  const dueWeek = allPatients.filter((p) => p.dueStatus === "overdue" || (p.dueStatus === "due_soon" && p.nextDue && new Date(p.nextDue).getTime() - now <= WEEK)).length;
  const pending = allPatients.filter((p) => !p.latestCompleted).length;
  const highRisk = allPatients.filter((p) => p.latestCompleted && p.latestCompleted.result && p.latestCompleted.result.tier === 3).length;
  const rate = total ? Math.round((done.length / total) * 100) : 0;
  // Honest period-over-period delta: completed screenings in the last 30 days vs the 30 before that.
  const win = (a, b) => done.filter((s) => { const c = s.completedAt ? new Date(s.completedAt).getTime() : 0; return c >= now - b * DAY && c < now - a * DAY; }).length;
  const last30 = win(0, 30), prev30 = win(30, 60);
  const delta = prev30 ? Math.round(((last30 - prev30) / prev30) * 100) : null;
  const deltaHtml = delta == null
    ? `<span class="rp-kpi__d">${esc(t("kpiThis30", { n: last30 }))}</span>`
    : `<span class="rp-kpi__d rp-kpi__d--${delta >= 0 ? "up" : "down"}">${delta >= 0 ? "+" : ""}${delta}% ${esc(t("kpiVsPrev"))}</span>`;
  const kpi = (label, valAttr, sub) => `<div class="rp-kpi"><div class="rp-kpi__l">${esc(label)}</div><div class="rp-kpi__n" ${valAttr}>0</div>${sub}</div>`;
  return `<div class="rp-kpis">
    ${kpi(t("kpiScreened"), `data-count="${screened}"`, deltaHtml)}
    ${kpi(t("kpiDueWeek"), `data-count="${dueWeek}"`, `<span class="rp-kpi__d">${esc(t("kpiPending", { n: pending }))}</span>`)}
    ${kpi(t("kpiHighRisk"), `data-count="${highRisk}"`, `<span class="rp-kpi__d${highRisk ? " rp-kpi__d--down" : ""}">${esc(t("kpiNeedsReview"))}</span>`)}
    ${kpi(t("kpiCompletion"), `data-count="${rate}" data-count-suffix="%"`, `<span class="rp-kpi__d">${done.length} / ${total}</span>`)}
  </div>`;
}
// Share of completed screenings that FLAG each cognitive domain (independent proportions, so they need
// not sum to 100). Sorted highest-first, with descending tints of the primary colour.
function reportsDomainsHtml() {
  const done = allScreenings.filter((s) => s.status === "completed" && s.result);
  const n = done.length;
  const tally = { memory: 0, executive: 0, attention: 0, language: 0, visuo: 0 };
  for (const s of done) {
    // Aggregate per-domain flags surfaced on the summary (clinicSummary.domainFlags) — falls back to the
    // legacy full-result shape if a richer result is ever passed in.
    const r = s.result, f = r.domainFlags || null, dom = r.domains || {};
    if (f ? f.memory : (r.memory ? (r.memory.pattern && r.memory.pattern !== "intact") : (r.recall && r.recall.positive))) tally.memory++;
    if (f ? f.executive : (dom.executive && dom.executive.fusionOutcome === "pos")) tally.executive++;
    if (f ? f.attention : (dom.processingSpeed && dom.processingSpeed.fusionOutcome === "pos")) tally.attention++;
    if (f ? f.language : (r.fluency && r.fluency.band === "below")) tally.language++;
    if (f ? f.visuo : (dom.visuospatial && dom.visuospatial.fusionOutcome === "pos")) tally.visuo++;
  }
  const rows = [["memory", "domMemory"], ["executive", "domExecutive"], ["attention", "domAttention"], ["language", "domLanguage"], ["visuo", "domVisuo"]]
    .map(([k, lbl]) => ({ lbl, pct: n ? Math.round((tally[k] / n) * 100) : 0 }))
    .sort((a, b) => b.pct - a.pct);
  const body = n
    ? rows.map((r, i) => `<div><div class="rp-dom__top"><span>${esc(t(r.lbl))}</span><span class="rp-dom__v" data-count="${r.pct}" data-count-suffix="%">0%</span></div>
        <div class="rp-dom__track"><div class="rp-dom__fill" data-grow="w:${r.pct}" style="width:0;opacity:${(1 - i * 0.16).toFixed(2)}"></div></div></div>`).join("")
    : `<p class="muted small" style="margin-top:10px">${esc(t("repNoData"))}</p>`;
  return `<div class="rp-card">
    <div class="rp-card__h"><span class="rp-card__t">${esc(t("repDomains"))}</span></div>
    <p class="rp-card__sub">${esc(t("repDomainsSub"))}</p>
    <div class="rp-doms">${body}</div>
  </div>`;
}
function reportsTableHtml() {
  const rows = allPatients
    .filter((p) => p.latestCompleted && p.latestCompleted.result)
    .map((p) => ({ p, prob: Number(p.latestCompleted.result.postTestProb) || 0, tier: p.latestCompleted.result.tier }))
    .sort((a, b) => b.prob - a.prob)
    .slice(0, 6);
  const tagOf = (tier) => (tier === 3 ? ["high", "riskHigh", "var(--risk-elevated)"] : tier === 0 ? ["low", "riskLow", "var(--risk-low)"] : ["mod", "riskMod", "var(--risk-some)"]);
  const body = rows.length
    ? rows.map(({ p, prob, tier }) => {
        const pct = Math.round(prob * 100);
        const [cls, lbl, col] = tagOf(tier);
        return `<div class="rp-trow trow--click" data-patient="${esc(p.id)}">
          <div class="rp-tcell rp-tcell--pt"><div class="rp-av">${initials(p.label)}</div><span class="rp-name">${esc(p.label)}</span></div>
          <div class="rp-tcell rp-when">${fmtDate(p.latestCompleted.completedAt)}</div>
          <div class="rp-tcell rp-trisk"><div class="rp-bar"><div class="rp-bar__fill" data-grow="w:${pct}" style="width:0;background:${col}"></div></div><span class="rp-pct" style="color:${col}" data-count="${pct}" data-count-suffix="%">0%</span></div>
          <div class="rp-tcell"><span class="rp-tag rp-tag--${cls}">${esc(t(lbl))}</span></div>
        </div>`;
      }).join("")
    : `<div class="rp-empty">${esc(t("repNoScreen"))}</div>`;
  return `<div class="rp-tbl">
    <div class="rp-thead"><span>${esc(t("thPatient"))}</span><span>${esc(t("thDetail"))}</span><span>${esc(t("thRisk"))}</span><span>${esc(t("thStatus"))}</span></div>
    ${body}
  </div>`;
}
function renderReports(animate = false) {
  const done = allScreenings.filter((s) => s.status === "completed");
  $("list").innerHTML = `<div class="rp">
    ${reportsGreetingHtml()}
    ${reportsKpisHtml()}
    <div class="rp-grid2">${trendCard(done)}${reportsDomainsHtml()}</div>
    ${reportsTableHtml()}
    <div id="calibCard" style="margin-top:20px"></div>
  </div>`;
  settle($("list"), animate);
  wireTrend();
  loadCalibration();
}

// ---- Calibration status (read-only). Shows how the accumulating recorded outcomes are tracking each
// screening signal, as CANDIDATE likelihood ratios next to the values the engine currently uses. It is
// derived live on the server from the recorded outcomes (automatic — no command), and is a candidate
// for review ONLY: nothing here is applied to the risk estimate (that stays a separate clinical sign-off).
const fmtLr = (x) => (typeof x === "number" ? x.toFixed(2) : "—");
function lrPair(pos, neg) {
  return `<span class="mono">${fmtLr(pos)}</span><span class="calib__sep">/</span><span class="mono">${fmtLr(neg)}</span>`;
}
function calibrationCardHtml(d) {
  const head = `<div class="section">${esc(t("calibTitle"))}</div><p class="sub" style="margin-top:6px">${esc(t("calibSub"))}</p>`;
  if (!d) return `<div class="card">${head}<p class="muted small" style="margin-top:10px">${esc(t("calibUnavailable"))}</p></div>`;
  const count = `<div class="calib__count"><span class="mono calib__n">${d.n}</span> <span class="muted small">${esc(t("calibOutcomes"))}</span></div>`;
  let body;
  if (!d.ready) {
    body = `<p class="muted small" style="margin-top:6px">${esc(t("calibCollecting", { n: d.minDisplayN }))}</p>`;
  } else {
    const label = (k) => t("calibSig" + k.charAt(0).toUpperCase() + k.slice(1));
    const rows = (d.signals || []).map((s) => {
      const cur = s.current ? lrPair(s.current.lrPos, s.current.lrNeg) : `<span class="muted small">${esc(t("calibPrior"))}</span>`;
      return `<tr><td>${esc(label(s.key))}</td><td>${lrPair(s.candidate.lrPos, s.candidate.lrNeg)}</td><td>${cur}</td></tr>`;
    }).join("");
    body = `<table class="calib"><thead><tr><th>${esc(t("calibHSignal"))}</th><th>${esc(t("calibHCand"))}</th><th>${esc(t("calibHCur"))}</th></tr></thead><tbody>${rows}</tbody></table>`;
  }
  return `<div class="card">${head}${count}${body}<p class="sub calib__disc" style="margin-top:12px">${esc(t("calibDisclaimer"))}</p></div>`;
}
async function loadCalibration() {
  const box = $("calibCard");
  if (!box) return;
  let d = null;
  try { const res = await api("/clinic/calibration"); if (res.ok) d = await res.json(); } catch { /* ignore */ }
  if ($("calibCard")) $("calibCard").innerHTML = calibrationCardHtml(d);
}

// ---- Clinician profile: identity (name/credentials/license) persisted SERVER-SIDE per clinician,
// so a shared workstation shows the CURRENT clinician (not the last user). Extras (specialty/
// department/phone/email) are cached in localStorage. Neutral defaults (no fake seed name). ----
const PROFILE_DEFAULTS = { fullName: "", credentials: "", specialty: "", department: "", license: "", phone: "", email: "" };
let profileCache = null;
function loadProfile() {
  if (profileCache) return profileCache;
  try { profileCache = { ...PROFILE_DEFAULTS, ...JSON.parse(localStorage.getItem("dp_clinician_profile") || "{}") }; }
  catch { profileCache = { ...PROFILE_DEFAULTS }; }
  return profileCache;
}
// Rebuild identity from the server in live mode (per-clinician); merge non-identity extras from local.
async function refreshProfile() {
  if (!isLive()) { loadProfile(); return; }
  const next = { ...PROFILE_DEFAULTS };
  try {
    const res = await api("/me/clinician-profile");
    const p = res.ok ? (await res.json()).profile : null;
    if (p) { next.fullName = p.displayName || ""; next.credentials = p.credentials || ""; next.license = p.licenseNo || ""; }
  } catch { /* keep defaults */ }
  try {
    const local = JSON.parse(localStorage.getItem("dp_clinician_profile") || "{}");
    next.specialty = local.specialty || ""; next.department = local.department || ""; next.phone = local.phone || ""; next.email = local.email || "";
  } catch { /* ignore */ }
  profileCache = next;
}
function saveProfile(p) {
  profileCache = p;
  localStorage.setItem("dp_clinician_profile", JSON.stringify(p));
  if (isLive()) {
    api("/me/clinician-profile", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ displayName: p.fullName, credentials: p.credentials, licenseNo: p.license }),
    }).catch(() => {});
  }
}
// Reflect the profile in the top bar (name + avatar initials).
function applyProfile() {
  const p = loadProfile();
  const name = p.fullName || "Clinician";
  if ($("whoName")) $("whoName").textContent = name;
  if ($("avatar")) $("avatar").textContent = initials(name);
}

function renderSettings() {
  const p = loadProfile();
  const fld = (id, label, val) => `<label class="field"><span>${esc(label)}</span><input id="${id}" value="${esc(val)}" autocomplete="off" /></label>`;
  $("list").innerHTML = `<div class="setlist">
    <div class="card">
      <div class="microlabel">${esc(t("setProfileTitle"))}</div>
      <p class="sub" style="margin-top:4px">${esc(t("setProfileSub"))}</p>
      <form id="profileForm" class="pform">
        <div class="pform__grid">
          ${fld("pf_fullName", t("pfName"), p.fullName)}
          ${fld("pf_credentials", t("pfCredentials"), p.credentials)}
          ${fld("pf_specialty", t("pfSpecialty"), p.specialty)}
          ${fld("pf_department", t("pfDepartment"), p.department)}
          ${fld("pf_license", t("pfLicense"), p.license)}
          ${fld("pf_phone", t("pfPhone"), p.phone)}
        </div>
        <div class="pform__actions"><span id="pfMsg" class="msg"></span><button class="btn btn--primary" type="submit">${esc(t("pfSave"))}</button></div>
      </form>
    </div>
    <div class="card"><div class="microlabel">${esc(t("setAccountTitle"))}</div>
      <ul class="qa" style="margin-top:8px">
        <li><div class="qa__row"><span>${esc(t("pfEmail"))}</span><span class="qa__v">${esc(p.email)}</span></div></li>
        <li><div class="qa__row"><span>${esc(t("pfRole"))}</span><span class="qa__v">${esc(t("roleCareTeam"))}</span></div></li>
      </ul>
      <div class="pform__actions" style="margin-top:12px"><span id="pwMsg" class="msg"></span><button id="pfChangePw" class="btn btn--ghost btn--sm" type="button">${esc(t("pfChangePw"))}</button></div>
    </div>
    <div class="card" id="orgCard"><div class="microlabel">${esc(t("setOrgTitle"))}</div><p class="muted small" style="margin-top:8px">${esc(t("orgLoading"))}</p></div>
    <div class="card"><div class="microlabel">${esc(t("setRescoreTitle"))}</div>
      <p class="sub" style="margin-top:8px">${esc(t("setRescoreBody"))}</p>
      <div class="pform__actions" style="margin-top:12px"><span id="rescoreMsg" class="msg"></span><button id="rescoreBtn" class="btn btn--ghost btn--sm" data-action="rescore" type="button">${esc(t("setRescoreBtn"))}</button></div>
    </div>
    <div class="card"><div class="microlabel">${esc(t("setPrivacyTitle"))}</div><p class="muted small" style="margin-top:8px">${esc(t("setPrivacyBody"))}</p></div>
    <div class="card"><div class="microlabel">${esc(t("setAboutTitle"))}</div><p class="muted small" style="margin-top:8px">${esc(t("setAboutBody"))}</p></div>
    <button class="btn btn--ghost" data-action="signout" type="button" style="align-self:flex-start">${esc(t("setSignOut"))}</button>
  </div>`;

  $("profileForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const next = {
      ...loadProfile(),
      fullName: $("pf_fullName").value.trim() || PROFILE_DEFAULTS.fullName,
      credentials: $("pf_credentials").value.trim(),
      specialty: $("pf_specialty").value.trim(),
      department: $("pf_department").value.trim(),
      license: $("pf_license").value.trim(),
      phone: $("pf_phone").value.trim(),
    };
    saveProfile(next);
    applyProfile();
    const m = $("pfMsg");
    m.className = "msg msg--ok";
    m.textContent = t("pfSaved");
    setTimeout(() => { const el = $("pfMsg"); if (el) el.textContent = ""; }, 2500);
  });

  $("pfChangePw").addEventListener("click", async () => {
    const m = $("pwMsg");
    if (!isLive()) { m.className = "msg"; m.textContent = t("pfPwDev"); return; }
    $("pfChangePw").disabled = true;
    try {
      await requestPasswordReset(p.email);
      m.className = "msg msg--ok";
      m.textContent = t("pfPwSent");
    } catch {
      m.className = "msg msg--err";
      m.textContent = t("resetSendErr");
    } finally {
      $("pfChangePw").disabled = false;
    }
  });

  loadOrg();
}

// Org self-management: read-only overview (name, members, aggregate counts — no PHI) + rename. Member
// management (which grants PHI access) is deliberately NOT here — it needs an org-admin role + migration.
async function loadOrg() {
  const card = $("orgCard");
  if (!card) return;
  const fail = () => { card.innerHTML = `<div class="microlabel">${esc(t("setOrgTitle"))}</div><p class="muted small" style="margin-top:8px">${esc(t("orgUnavailable"))}</p>`; };
  let org;
  try {
    const res = await api("/clinic/org");
    if (!res.ok) return void fail();
    org = await res.json();
  } catch { return void fail(); }
  const members = (org.members || [])
    .map((m) => `<li><div class="qa__row"><span>${esc(m.displayName || m.clinicianId)}</span><span class="qa__v mono">${esc(m.clinicianId)}</span></div></li>`)
    .join("");
  card.innerHTML = `<div class="microlabel">${esc(t("setOrgTitle"))}</div>
    <p class="sub" style="margin-top:4px">${esc(t("setOrgSub"))}</p>
    <div class="pform__grid" style="margin-top:8px">
      <label class="field"><span>${esc(t("orgName"))}</span><input id="orgNameInput" value="${esc(org.name || "")}" maxlength="120" autocomplete="off" /></label>
    </div>
    <div class="pform__actions"><span id="orgMsg" class="msg"></span><button id="orgSave" class="btn btn--primary btn--sm" type="button">${esc(t("orgSave"))}</button></div>
    <ul class="qa" style="margin-top:12px">
      <li><div class="qa__row"><span>${esc(t("orgPatients"))}</span><span class="qa__v mono">${esc(org.patientCount)}</span></div></li>
      <li><div class="qa__row"><span>${esc(t("orgScreenings"))}</span><span class="qa__v mono">${esc(org.screeningCount)}</span></div></li>
    </ul>
    <div class="microlabel" style="margin-top:12px">${esc(t("orgMembers", { n: (org.members || []).length }))}</div>
    <ul class="qa" style="margin-top:6px">${members || `<li><span class="muted small">—</span></li>`}</ul>`;
  const saveBtn = $("orgSave");
  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      const name = $("orgNameInput").value.trim();
      const m = $("orgMsg");
      if (!name) return;
      saveBtn.disabled = true;
      try {
        const res = await api("/clinic/org", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ name }) });
        if (res.ok) { m.className = "msg msg--ok"; m.textContent = t("orgSaved"); }
        else { m.className = "msg msg--err"; m.textContent = t("orgSaveErr"); }
      } catch { m.className = "msg msg--err"; m.textContent = t("orgSaveErr"); }
      finally { saveBtn.disabled = false; setTimeout(() => { const el = $("orgMsg"); if (el) el.textContent = ""; }, 2500); }
    });
  }
}

const VIEW_TITLE = { dashboard: "navDashboard", patients: "patientsTitle", reports: "navReports", settings: "navSettings" };
function renderView(animate = true) {
  $("pageTitle").textContent = t(VIEW_TITLE[view] || "patientsTitle");
  const subKey = view === "dashboard" ? "ovSub" : view === "patients" ? "dashSub" : view === "reports" ? "repSub" : "";
  $("pageSub").textContent = subKey ? t(subKey) : "";
  $("pageSub").hidden = !subKey;
  $("headActions").hidden = view !== "patients";
  // Reports has its own greeting header, so hide the page title/sub block there (greeting = top of page).
  const head = $("pageTitle").closest(".head");
  if (head) head.hidden = view === "reports";
  if (view === "dashboard") renderOverview(animate);
  else if (view === "patients") renderList(animate);
  else if (view === "reports") renderReports(animate);
  else renderSettings();
}
function syncNav() {
  document.querySelectorAll(".side__nav [data-nav]").forEach((el) => {
    const on = el.getAttribute("data-nav") === view;
    if (el.classList.contains("subitem")) el.classList.toggle("subitem--on", on);
    else el.classList.toggle("navitem--on", on);
  });
}
function setView(v) {
  view = v;
  syncNav();
  detail.hidden = true;
  currentDetail = null;
  currentPatient = null;
  dashboard.hidden = false;
  renderView();
}

// ---- Detail / analysis ----
async function showDetail(id) {
  dashboard.hidden = true;
  detail.hidden = false;
  const body = $("detailBody");
  body.innerHTML = `<p class="muted">${esc(t("detRiskEstimate"))}…</p>`;
  try {
    const res = await api(`/clinic/screenings/${encodeURIComponent(id)}`);
    if (!res.ok) {
      body.innerHTML = emptyCard(t("errLoadTitle"), esc(t("errLoadBody", { code: res.status })));
      return;
    }
    currentDetail = await res.json();
    body.innerHTML = renderDetail(currentDetail);
    animateDetail();
  } catch {
    body.innerHTML = emptyCard(t("errReachTitle"), esc(t("errReachBody")));
  }
}

// ---- Patient timeline page (trend + visit selector + the selected visit's analysis) ----
async function showPatient(id) {
  dashboard.hidden = true;
  detail.hidden = false;
  currentDetail = null;
  const body = $("detailBody");
  body.innerHTML = `<p class="muted">${esc(t("detRiskEstimate"))}…</p>`;
  try {
    const res = await api(`/clinic/patients/${encodeURIComponent(id)}`);
    if (!res.ok) { body.innerHTML = emptyCard(t("errLoadTitle"), esc(t("errLoadBody", { code: res.status }))); return; }
    currentPatient = await res.json();
    const completed = (currentPatient.screenings || []).filter((s) => s.status === "completed");
    selectedVisitId = completed.length ? completed[completed.length - 1].id : null;
    renderPatient();
    animateDetail();
    // The AD8 items populate the (collapsed) informant form inline. Load them WITHOUT blocking the
    // patient render — on first view they may not be cached yet, so fetch and re-render once when they
    // arrive, only if we're still on this patient (best-effort; the form shows an "unavailable" note otherwise).
    if (!ad8Content) {
      ensureAd8Content().then((c) => {
        if (c && !detail.hidden && currentPatient && currentPatient.id === id) {
          // The AD8 form data arrived after the first render. renderPatient() rebuilds the whole detail
          // body, which detaches the nodes the first animateDetail() was counting up — so we must re-run
          // the animation on the fresh nodes, or every number (gauge %, component scores) stays stuck at
          // 0 on the FIRST view of a patient (it only "fixed itself" on a second click because ad8Content
          // was cached by then and this re-render never happened).
          renderPatient();
          animateDetail();
        }
      });
    }
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    body.innerHTML = emptyCard(t("errReachTitle"), esc(t("errReachBody")));
  }
}

// A tiny inline sparkline for a numeric series (latest point highlighted).
function sparkline(values) {
  const vals = values.filter((v) => v != null);
  if (vals.length < 2) return `<span class="spark spark--flat"></span>`;
  const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
  const n = values.length;
  const pts = values.map((v, i) => {
    const x = (i / (n - 1)) * 100;
    const y = v == null ? 50 : 26 - ((v - min) / span) * 22 - 2;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const lastY = 26 - ((values[n - 1] - min) / span) * 22 - 2;
  const topPct = (lastY / 26) * 100;
  return `<span class="spark"><svg viewBox="0 0 100 26" preserveAspectRatio="none" aria-hidden="true">
    <polyline points="${pts.join(" ")}" fill="none" stroke="var(--primary)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"></polyline>
  </svg><i class="spark__dot" style="left:98%;top:${topPct.toFixed(1)}%"></i></span>`;
}

function trendRow(labelKey, series, fmtVal) {
  const baseline = series.find((v) => v != null);
  const latest = [...series].reverse().find((v) => v != null);
  return `<div class="trow2">
    <div class="trow2__label">${esc(t(labelKey))}</div>
    <div class="trow2__spark">${sparkline(series)}</div>
    <div class="trow2__vals"><span class="mono">${baseline != null ? esc(fmtVal(baseline)) : "—"}</span><span class="trow2__arrow">→</span><span class="mono trow2__latest">${latest != null ? esc(fmtVal(latest)) : "—"}</span></div>
  </div>`;
}

// Print-only letterhead: identifies the report's author (clinician profile) + the patient block +
// date, so a printed/PDF'd summary is a self-identifying clinical document. Shown only in print.
function printLetterhead(pt) {
  const p = loadProfile();
  const who = (p.fullName || "Clinician") + (p.credentials ? ", " + p.credentials : "");
  const lic = p.license ? ` · ${esc(t("licenseLbl"))} ${esc(p.license)}` : "";
  // Author + date + report title only. Patient identity lives in the .dhead banner just below — keeping it
  // out of the letterhead avoids the duplicated name/MRN/DOB block the previous PDF showed.
  return `<div class="printonly letterhead">
    <div class="lh__row"><span class="lh__clinic">${esc(who)}</span><span class="lh__date">${esc(fmtDate(new Date().toISOString()))}</span></div>
    <div class="lh__title">${esc(t("printReportTitle"))}${lic}</div>
  </div>`;
}

// Risk RANGE across screenings (min–max, not an average) — an animated bar from lowest to highest
// with the latest marked. A wide spread is flagged as inconsistent elsewhere.
function rangeCard(pt) {
  const rr = pt.riskRange;
  if (!rr) return "";
  const span = Math.max(0, rr.max - rr.min);
  const color = rr.inconsistent ? "var(--risk-some)" : "var(--risk-low)";
  // When every screening is the same value (min === max), the two end labels sit on top of each other
  // (e.g. "0%0%") — show a single label instead.
  const tag = (v) => `<span class="mono" data-count="${v}" data-count-suffix="%">0%</span>`;
  const tags = rr.min === rr.max
    ? `<span class="rangebar__tag rangebar__tag--min" style="left:${rr.min}%">${tag(rr.min)}</span>`
    : `<span class="rangebar__tag rangebar__tag--min" style="left:${rr.min}%">${tag(rr.min)}</span>` +
      `<span class="rangebar__tag rangebar__tag--max" style="left:${rr.max}%">${tag(rr.max)}</span>`;
  return `<div class="card">
    <div class="section">${esc(t("rangeTitle"))}</div>
    <p class="sub" style="margin-top:6px">${esc(t("rangeSub", { n: rr.count }))}</p>
    <div class="rangebar__tags">${tags}</div>
    <div class="rangebar">
      <div class="rangebar__fill" style="left:${rr.min}%;width:0;background:${color}" data-grow="w:${span}"></div>
    </div>
    <div class="rangebar__axis">
      <span class="mono muted">0%</span>
      <span class="muted small">${esc(t("rangeLatestLbl"))} <span class="mono" data-count="${rr.latest}" data-count-suffix="%">0%</span></span>
      <span class="mono muted">100%</span>
    </div>
  </div>`;
}

function renderPatient() {
  const pt = currentPatient;
  if (!pt) return;
  const sList = (pt.screenings || []).slice().sort((a, b) => new Date(b.completedAt || b.createdAt) - new Date(a.completedAt || a.createdAt));
  const completedDesc = sList.filter((s) => s.status === "completed");
  const sel = (pt.screenings || []).find((s) => s.id === selectedVisitId) || completedDesc[0] || null;

  // Trend (oldest -> newest), ≥2 completed visits needed.
  const tr = pt.trend || [];
  const trendCardHtml = tr.length >= 2
    ? `<div class="card">
        <div class="section">${esc(t("trendTitle"))}</div>
        <p class="sub" style="margin-top:6px">${esc(t("trendSub", { n: tr.length }))}</p>
        <div class="trends">
          ${trendRow("detMemory", tr.map((v) => v.totalRecall), (v) => `${v}/${tr[0].recallMax || 5}`)}
          ${trendRow("detFluency", tr.map((v) => v.fluencyCount), (v) => `${v}`)}
          ${trendRow("trendRisk", tr.map((v) => v.postPct), (v) => `${v}%`)}
        </div>
      </div>`
    : `<div class="card"><div class="section">${esc(t("trendTitle"))}</div><p class="muted small" style="margin-top:8px">${esc(t("trendNeedMore"))}</p></div>`;

  const decline = pt.decline && pt.decline.confirmed
    ? `<div class="card caution"><span class="caution__ico" aria-hidden="true">!</span><div><div class="caution__t">${esc(t("declineTitle"))}</div><div class="caution__b">${esc(t(pt.decline.metric === "recall" ? "declineRecall" : "declineRisk"))}</div></div></div>`
    : "";
  // (D) Confident rule-out banner: stable across screenings -> reassure, keep monitoring, no visit.
  const stable = pt.stableRuleOut
    ? `<div class="card stable"><span class="stable__ico" aria-hidden="true">✓</span><div><div class="caution__t">${esc(t("stableTitle"))}</div><div class="caution__b">${esc(t("stableBody", { n: pt.stableCount }))}</div></div></div>`
    : "";
  // Inconsistent-screenings caution: wide risk spread across visits -> interpret with caution / re-test.
  const inconsistent = pt.riskRange && pt.riskRange.inconsistent
    ? `<div class="card caution"><span class="caution__ico" aria-hidden="true">!</span><div><div class="caution__t">${esc(t("rangeInconsistentTitle"))}</div><div class="caution__b">${esc(t("rangeInconsistentBody"))}</div></div></div>`
    : "";

  // Visit selector chips (most recent first).
  const chips = completedDesc.map((s) =>
    `<button class="vchip${s.id === (sel && sel.id) ? " vchip--on" : ""}" type="button" data-visit="${esc(s.id)}">${fmtDate(s.completedAt)}</button>`,
  ).join("");
  const pending = sList[0] && sList[0].status === "invited";

  const analysis = sel
    ? analysisCards({ ...sel, patientLabel: pt.label, patientDob: pt.dob })
    : `<div class="card"><p class="muted small">${esc(t("noVisitYet"))}</p></div>`;

  $("detailBody").innerHTML = `
    ${printLetterhead(pt)}
    <div class="dhead">
      <div class="who">
        <div class="ptile ptile--lg">${initials(pt.label)}</div>
        <div>
          <h1 class="h1">${esc(pt.label)}</h1>
          <p class="dmeta">${pt.mrn ? esc(mrnText(pt.mrn)) + " · " : ""}${esc(t("detBorn"))} ${fmtDate(pt.dob)} · ${esc(t("screeningsN", { n: pt.screeningCount }))}</p>
        </div>
      </div>
      <div class="dhead__actions">
        ${dueBadge(pt)}
        ${pt.disposition ? `<span class="chip ${pt.disposition === "reassured" ? "chip--done" : "chip--wait"}">${esc(t(pt.disposition === "reassured" ? "dispReassured" : "dispInvited"))}</span>` : ""}
        <button class="btn btn--ghost btn--sm" data-disp="reassured" data-disp-id="${esc(pt.id)}" type="button">${esc(t("dispReassure"))}</button>
        <button class="btn btn--ghost btn--sm" data-disp="invited" data-disp-id="${esc(pt.id)}" type="button">${esc(t("dispInvite"))}</button>
        <button class="btn btn--ghost btn--sm" data-screen="${esc(pt.id)}" type="button">${esc(t("screenAgain"))}</button>
        <button class="btn btn--primary btn--sm" data-print="1" type="button">${esc(t("printPdf"))}</button>
        <button class="btn btn--primary btn--sm" data-fhir="${esc(pt.id)}" type="button">${esc(t("exportFhir"))}</button>
      </div>
    </div>

    ${safetyCard(sel)}
    ${stable}
    ${decline}
    ${inconsistent}

    ${analysis}

    ${informantCard(pt, sel)}

    ${workupCard(pt, sel)}

    <div class="card">
      <div class="section">${esc(t("visitsTitle"))}</div>
      <div class="vchips">${chips || `<span class="muted small">${esc(t("noVisitYet"))}</span>`}${pending ? `<span class="vchip vchip--pending">${esc(t("duePending"))}</span>` : ""}</div>
    </div>

    ${trendCardHtml}
    ${rangeCard(pt)}
  `;
}

// Patient's questionnaire answers, mapped to localized labels — with a per-response educational note
// (what the signal does and doesn't tell us) so the clinician can see the areas of struggle and why
// each one bears on cognitive risk. Notes are NON-DIAGNOSTIC decision support; PLACEHOLDER copy
// pending clinical sign-off.
function qaPanel(s) {
  const a = s && s.answers;
  if (!a || typeof a !== "object") return "";
  const r = s.result || {};
  const NR = t("vNR");
  const MAP = {
    sex: { F: "vFemale", M: "vMale", other: "vSexOther" },
    memoryConcern: { none: "vNone", mild: "vMild", definite: "vMarked" },
    familyHistory: { yes: "vYes", no: "vNo" },
    functionalDifficulty: { none: "vNoDiff", one: "vOneArea", multi: "vSeveral" },
    hearing: { ok: "vHearOk", untreated: "vHearReduced" },
  };
  const val = (field, raw) => (MAP[field] && MAP[field][raw] ? t(MAP[field][raw]) : NR);
  const conditions = Array.isArray(a.conditions) && a.conditions.length
    ? a.conditions.map((c) => (c === "hypertension" ? t("vHtn") : c === "diabetes" ? t("vDiabetes") : String(c))).join(", ")
    : t("vNone");
  const joinOr = (arr) => (Array.isArray(arr) && arr.filter((w) => w && String(w).trim()).length
    ? arr.filter((w) => w && String(w).trim()).map(String).join(", ")
    : "—");
  const phq = (v) => (typeof v === "number" ? `${v}/3` : NR);

  const hasCardio = Array.isArray(a.conditions) && a.conditions.some((c) => c === "hypertension" || c === "diabetes");
  // Low-education note: the server computes this flag from the config education reference (audit M15) so
  // the cutoff never lives as a magic number in client JS.
  const eduLow = !!(s.demographicFlags && s.demographicFlags.lowEducation);
  const memPattern = r.memory && r.memory.pattern;
  const fluBand = r.fluency && r.fluency.band;
  const note = (k) => (k ? t(k) : "");

  // Backward compatibility: pre-FWT records carried recalledWords; new ones carry freeRecall/delayedCued.
  const freeWords = Array.isArray(a.freeRecall) ? joinOr(a.freeRecall) : Array.isArray(a.recalledWords) ? joinOr(a.recalledWords) : NR;
  const cuedWords = Array.isArray(a.delayedCued) ? joinOr(a.delayedCued) : NR;

  const rows = [
    { k: t("qaSex"), v: val("sex", a.sex) },
    { k: t("qaEducation"), v: typeof a.educationYears === "number" ? String(a.educationYears) : NR, note: note(eduLow ? "noteEduLow" : null) },
    { k: t("qaMemory"), v: val("memoryConcern", a.memoryConcern), note: note(a.memoryConcern === "definite" ? "noteMemDefinite" : a.memoryConcern === "mild" ? "noteMemMild" : null) },
    { k: t("qaFamily"), v: val("familyHistory", a.familyHistory), note: note(a.familyHistory === "yes" ? "noteFamYes" : null) },
    { k: t("qaFunctional"), v: val("functionalDifficulty", a.functionalDifficulty), note: note(a.functionalDifficulty === "multi" ? "noteFuncMulti" : a.functionalDifficulty === "one" ? "noteFuncOne" : null) },
    { k: t("qaConditions"), v: conditions, note: note(hasCardio ? "noteCardio" : null) },
    { k: t("qaHearing"), v: val("hearing", a.hearing), note: note(a.hearing === "untreated" ? "noteHearBad" : null) },
    { k: t("qaPhqInterest"), v: phq(a.phq2LittleInterest) },
    { k: t("qaPhqLow"), v: phq(a.phq2Down), note: note(r.mood && r.mood.positive ? "notePhqPos" : null) },
    { k: t("qaFreeRecall"), v: freeWords, note: note(memPattern === "storage" ? "noteMemStorage" : memPattern === "retrieval" ? "noteMemRetrieval" : null) },
    { k: t("qaCuedRecall"), v: cuedWords },
    { k: t("qaFluency"), v: joinOr(a.fluencyAnimals), note: note(fluBand === "below" ? "noteFluBelow" : fluBand === "borderline" ? "noteFluBorder" : null) },
  ];
  const lis = rows
    .map((row) => `<li><div class="qa__row"><span>${esc(row.k)}</span><span class="qa__v">${esc(String(row.v))}</span></div>${row.note ? `<div class="qa__note">${esc(row.note)}</div>` : ""}</li>`)
    .join("");
  return `<div class="card disclose"><div class="section">${esc(t("qaTitle"))}</div>
    <p class="sub" style="margin-top:6px">${esc(t("qaSub"))}</p>
    <p class="sub" style="margin-top:2px">${esc(t("qaNotesDisclaimer"))}</p>
    <div class="disclose__foot">
      <button type="button" class="disclosure" data-disclosure aria-expanded="false"
        data-label-expand="${esc(t("qaExpand"))}" data-label-collapse="${esc(t("qaCollapse"))}">
        <span class="disclosure__txt">${esc(t("qaExpand"))}</span><span class="disclosure__chev" aria-hidden="true">▾</span>
      </button>
    </div>
    <div class="collapsible"><div class="collapsible__inner">
      <ul class="qa">${lis}</ul>
    </div></div></div>`;
}

// The analysis cards for a single screening (no patient header — reused by the single-screening view
// and embedded under the patient timeline header).
// Decision-oriented recommendation card (does this person need to come in?). Uses the engine's
// `recommendation` + rule-out reasons when present; falls back to the tier-band action otherwise.
function recoCard(r, b) {
  const map = {
    retest: "reco_retest", reassure_monitor: "reco_reassure_monitor", reassure_mood: "reco_reassure_mood",
    primary_care: "reco_primary_care", clinical_review: "reco_clinical_review",
  };
  const clsMap = { retest: "some", reassure_monitor: "low", reassure_mood: "low", primary_care: "some", clinical_review: "elevated" };
  const key = map[r.recommendation];
  const cls = clsMap[r.recommendation] || b.cls;
  const label = key ? t(key + "_t") : b.action;
  const hint = key ? t(key + "_s") : t("detDecisionSupport");
  const reasons = [];
  if (r.moodLikelyExplanation) reasons.push(t("reasonMood"));
  if (r.worriedWell && r.worriedWell.isPattern) reasons.push(t("reasonWorriedWell"));
  if (r.validity && r.validity.quality === "low") reasons.push(t("reasonLowQuality"));
  return `<div class="card reco reco--${cls}">
    <div class="microlabel">${esc(t("detRecommend"))}</div>
    <div class="reco__action">${esc(label)}</div>
    <div class="reco__hint">${esc(hint)}</div>
    ${reasons.length ? `<ul class="reco__reasons">${reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
  </div>`;
}

// Rule-based safety flags fired on this screening (deterministic; NOT diagnostic). Shown prominently
// because a fired flag means the patient was routed to help and it must reach the clinician handoff.
function safetyCard(sel) {
  const safety = sel && sel.result && sel.result.safety;
  const flags = safety && Array.isArray(safety.flags) ? safety.flags : [];
  if (!flags.length) return "";
  const cats = [...new Set(flags.map((f) => f.category))];
  const badges = cats.map((c) => `<span class="sflag sflag--${esc(c)}">${esc(t("safetyCat_" + c))}</span>`).join("");
  const urgent = flags.some((f) => f.stopIntake);
  return `<div class="card safetycard${urgent ? " safetycard--urgent" : ""}" role="note">
    <div class="section">${esc(t("safetyCardTitle"))}</div>
    <p class="sub" style="margin-top:6px">${esc(t("safetyCardSub"))}</p>
    <div class="sflags">${badges}</div>
  </div>`;
}

// Self-vs-informant awareness discrepancy (brief v3): the informant reports concerns the patient does
// not. A caution AGAINST over-reassurance for the clinician — NOT a diagnosis, NOT fused into the tier.
// Appears only once an informant AD8 has been recorded (reducedInsight becomes true); reads only data
// the engine already computed on result.insightDiscrepancy.
function insightCard(r) {
  const d = r && r.insightDiscrepancy;
  if (!d || !d.reducedInsight) return "";
  return `<div class="card caution" role="note"><span class="caution__ico" aria-hidden="true">!</span><div><div class="caution__t">${esc(t("insightDiscrepTitle"))}</div><div class="caution__b">${esc(t("insightDiscrepBody"))}</div></div></div>`;
}

// Informant AD8 (an informant-interview instrument the CLINICIAN records — not a patient self-item).
// SUPPLEMENTARY: shown to the clinician, NOT fused into the tier. The saved result rides on the latest
// screening's result.informant.ad8; the entry form loads the item content lazily from GET /instruments.
let ad8Content = null;
async function ensureAd8Content() {
  if (ad8Content) return ad8Content;
  try {
    const res = await api("/instruments");
    // GET /instruments returns { instruments: { ad8: {...}, ... } } — read the ad8 entry under that.
    if (res.ok) { const j = await res.json(); ad8Content = (j.instruments && j.instruments.ad8) || null; }
  } catch { /* ignore */ }
  return ad8Content;
}
function ad8FormHtml(pid, saved) {
  const c = ad8Content;
  if (!c || !Array.isArray(c.items)) return `<p class="muted small">${esc(t("ad8Unavailable"))}</p>`;
  const resp = saved && Array.isArray(saved.responses) ? saved.responses : [];
  const rows = c.items
    .map((it, i) => `<label class="ad8row"><input type="checkbox" data-ad8-item="${i}"${resp[i] ? " checked" : ""} /> <span>${esc(it)}</span></label>`)
    .join("");
  return `<p class="muted small" style="margin-top:10px">${esc(c.instruction || "")}</p>
    <div class="ad8rows">${rows}</div>
    <div class="disclose__foot" style="margin-top:10px">
      <button class="btn btn--primary btn--sm" data-ad8-save="${esc(pid)}" type="button">${esc(t("ad8Save"))}</button>
    </div>`;
}
// Clinical workup (clinician-entered): reversible-cause bloods (3-state), an imaging REPORT reference
// (never analyzed), and a coarse outcome (= the calibration label). SUPPLEMENTARY; collapsed by default
// so it never clutters the primary read — a one-line chip summary, with the entry form behind the toggle.
const WK_BLOODS = ["b12", "folate", "tsh", "glucose", "sodium", "calcium"];
function workupSummary(w) {
  const bloods = (w && w.bloods) || {};
  const chips = WK_BLOODS.filter((k) => bloods[k]).map((k) =>
    `<span class="wkchip wkchip--${bloods[k] === "abnormal" ? "bad" : "ok"}">${esc(t("wk_" + k))} ${bloods[k] === "abnormal" ? "⚠" : "✓"}</span>`).join("");
  const img = w && w.imaging && (w.imaging.type || w.imaging.note)
    ? `<span class="wkchip">${esc(w.imaging.type || t("wkImaging"))}${w.imaging.note ? ": " + esc(String(w.imaging.note).slice(0, 40)) : ""}</span>` : "";
  const dx = w && w.outcome ? `<span class="wkchip wkchip--dx">${esc(t("wkOut_" + w.outcome))}</span>` : "";
  const all = chips + img + dx;
  return all ? `<div class="wkchips">${all}</div>` : `<p class="muted small">${esc(t("wkNone"))}</p>`;
}
function workupFormHtml(pid, w) {
  const bloods = (w && w.bloods) || {};
  const img = (w && w.imaging) || {};
  const outcome = (w && w.outcome) || "";
  const bloodRow = (k) => {
    const v = bloods[k] || "";
    const tog = (val, label) => `<button type="button" class="wktog${v === val ? " wktog--on" : ""}" data-wk-blood="${k}" data-wk-val="${val}">${esc(label)}</button>`;
    return `<div class="wkrow"><span class="wkrow__l">${esc(t("wk_" + k))}</span><div class="wktogs">${tog("normal", t("wkNormal"))}${tog("abnormal", t("wkAbnormal"))}${tog("", t("wkNotDone"))}</div></div>`;
  };
  const typeOpt = (val) => `<option value="${val}" ${img.type === val ? "selected" : ""}>${val || t("wkNotDone")}</option>`;
  const outOpt = (val) => `<option value="${val}" ${outcome === val ? "selected" : ""}>${esc(val ? t("wkOut_" + val) : t("wkOutNone"))}</option>`;
  return `
    <div class="microlabel" style="margin-top:14px">${esc(t("wkBloods"))}</div>
    <div class="wkbloods">${WK_BLOODS.map(bloodRow).join("")}</div>
    <div class="microlabel" style="margin-top:14px">${esc(t("wkImagingSec"))}</div>
    <div class="wkimg"><select id="wkImgType" class="wksel">${["", "MRI", "CT", "PET"].map(typeOpt).join("")}</select><input id="wkImgNote" class="wkinput" placeholder="${esc(t("wkImgNotePh"))}" value="${esc(img.note || "")}" maxlength="500" /></div>
    <div class="microlabel" style="margin-top:14px">${esc(t("wkOutcome"))}</div>
    <select id="wkOutcome" class="wksel" style="margin-top:8px">${["", "no_impairment", "mci", "dementia", "reversible", "pending"].map(outOpt).join("")}</select>
    <div class="disclose__foot" style="margin-top:12px"><span id="wkMsg" class="msg"></span><button class="btn btn--primary btn--sm" data-workup-save="${esc(pid)}" type="button">${esc(t("wkSave"))}</button></div>`;
}
// Both are `.disclose` cards (same expand/collapse chevron as the Q&A + "how we read this" cards): the
// summary stays visible; the entry form lives in the collapsible region and toggles open/closed.
function workupCard(pt, sel) {
  const w = sel && sel.result && sel.result.workup;
  const openLabel = t(w ? "wkEdit" : "wkRecord");
  return `<div class="card disclose" id="workupCard">
    <div class="section">${esc(t("wkTitle"))}</div>
    <p class="sub" style="margin-top:6px">${esc(t("wkSub"))}</p>
    ${workupSummary(w)}
    <div class="disclose__foot" style="margin-top:12px">
      <button type="button" class="disclosure" data-disclosure aria-expanded="false"
        data-label-expand="${esc(openLabel)}" data-label-collapse="${esc(t("wkHide"))}">
        <span class="disclosure__txt">${esc(openLabel)}</span><span class="disclosure__chev" aria-hidden="true">▾</span>
      </button>
    </div>
    <div class="collapsible collapsible--entry"><div class="collapsible__inner">${workupFormHtml(pt.id, w)}</div></div>
  </div>`;
}
function informantCard(pt, sel) {
  const saved = sel && sel.result && sel.result.informant && sel.result.informant.ad8;
  const savedHtml = saved
    ? `<div class="ad8saved"><span class="mono ad8saved__score">${esc(saved.score)}/8</span>
         <span class="chip ${saved.positive ? "chip--wait" : "chip--done"}">${esc(t(saved.positive ? "ad8Positive" : "ad8Negative"))}</span>
         <span class="muted small">${esc(t("ad8Lr", { n: saved.lr }))}${saved.recordedAt ? " · " + esc(fmtDate(saved.recordedAt)) : ""}</span></div>`
    : `<p class="muted small">${esc(t("ad8None"))}</p>`;
  const openLabel = t(saved ? "ad8Update" : "ad8Record");
  return `<div class="card disclose" id="informantCard">
    <div class="section">${esc(t("ad8Title"))}</div>
    <p class="sub" style="margin-top:6px">${esc(t("ad8Sub"))}</p>
    ${savedHtml}
    <div class="disclose__foot" style="margin-top:12px">
      <button type="button" class="disclosure" data-disclosure aria-expanded="false"
        data-label-expand="${esc(openLabel)}" data-label-collapse="${esc(t("ad8Hide"))}">
        <span class="disclosure__txt">${esc(openLabel)}</span><span class="disclosure__chev" aria-hidden="true">▾</span>
      </button>
    </div>
    <div class="collapsible collapsible--entry"><div class="collapsible__inner">${ad8FormHtml(pt.id, saved)}</div></div>
  </div>`;
}

// Cognitive-profile LEAN chart (clinician-only decision support) — sits in the model-risk card's empty
// space. Shows which pattern the impairment resembles (cortical-amnestic vs subcortical/dysexecutive) with
// an explicit low/moderate confidence. NEVER a diagnosis, subtype, or stage (Brief constraints 2 + 5).
function profileChart(cp) {
  const lean = cp.lean;
  let body;
  if (lean) {
    const pos = Math.max(0, Math.min(100, lean.position * 100));
    body = `<div class="lean">
        <div class="lean__poles"><span class="amn">${esc(t("profPoleAmn"))}</span><span class="dys">${esc(t("profPoleDys"))}</span></div>
        <div class="lean__track">
          <div class="lean__marker" data-left="${pos.toFixed(0)}%" style="left:50%"></div>
        </div>
        <div class="lean__scale"><span>${esc(t("profScaleAmn"))}</span><span>${esc(t("profScaleMid"))}</span><span>${esc(t("profScaleDys"))}</span></div>
        <div class="lean__read"><span class="lean__verdict">${esc(t("profLean_" + lean.label))}</span><span class="lean__conf">${esc(t("profConf_" + lean.confidence))}</span></div>
      </div>`;
  } else {
    body = `<p class="reco__hint" style="margin-top:14px">${esc(t("profNoLean"))}</p>`;
  }
  return `<div class="profile">
      <div class="profile__head"><span class="microlabel">${esc(t("profTitle"))}</span><span class="pill pill--ph">${esc(t("profPlaceholder"))}</span></div>
      ${body}
      <p class="reco__hint" style="margin-top:12px">${esc(t("profChartHint"))}</p>
    </div>`;
}

// The collapsible domain detail under the model-risk card: per-domain impairment bars + interpretation +
// the deliberate no-stage note + the NACC basis. Reuses the app's [data-disclosure] toggle mechanism.
function profileDetail(cp) {
  const poleClass = { amnestic: "amn", dysexecutive: "dys", nonspecific: "neu" };
  const poleFill = { amnestic: "var(--amnestic)", dysexecutive: "var(--dysexec)", nonspecific: "var(--pole-neutral)" };
  const rows = (cp.domains || []).map((d) => {
    const w = Math.max(0, Math.min(100, (d.z / 3) * 100));
    return `<div class="prow">
        <div class="prow__l"><div class="prow__name">${esc(t("profDomain_" + d.key))}</div><div class="prow__tag ${poleClass[d.pole]}">${esc(t("profPole_" + d.pole))}</div></div>
        <div class="prow__bar"><div class="prow__fill" data-grow="w:${w.toFixed(0)}" style="width:0; background:${poleFill[d.pole]}"></div></div>
        <div class="prow__r"><span class="prow__z mono" data-count="${d.z.toFixed(1)}" data-count-dec="1">0.0</span><span class="sev sev--${d.severity}" title="${esc(t("profSev_" + d.severity))}" aria-label="${esc(t("profSev_" + d.severity))}"></span></div>
      </div>`;
  }).join("");
  // A slim toggle LINE; the domain detail expands in a card BELOW it (like the demo). Reuses the app's
  // [data-disclosure] mechanism: it toggles `.open` on the enclosing `.disclose` + the inner `.collapsible`.
  return `<div class="disclose profdisc">
      <button type="button" class="disclosure disclosure--line" data-disclosure aria-expanded="false"
        data-label-expand="${esc(t("profDetailExpand"))}" data-label-collapse="${esc(t("profDetailCollapse"))}">
        <span class="disclosure__chev" aria-hidden="true">▾</span>
        <span class="disclosure__txt">${esc(t("profDetailExpand"))}</span>
        <span class="profhint">${esc(t("profDetailHint"))}</span>
      </button>
      <div class="collapsible"><div class="collapsible__inner">
        <div class="card profbody">
          <div class="prof">
            <div class="prof__hd"><span>${esc(t("profColDomain"))}</span><span>${esc(t("profColImpair"))}</span><span>${esc(t("profColZ"))}</span></div>
            ${rows}
          </div>
          <div class="interp">
            <p><strong>${esc(t("profInterpWhatT"))}</strong> ${esc(t("profInterpWhat"))}</p>
            <p><strong>${esc(t("profInterpHowT"))}</strong> ${esc(t("profInterpHow"))}</p>
          </div>
          <div class="nostage"><div><div class="nostage__t">${esc(t("profNoStageT"))}</div><div class="nostage__b">${esc(t("profNoStage"))}</div></div></div>
          <div class="prov">${esc(t("profBasis"))}</div>
        </div>
      </div></div>
    </div>`;
}

function analysisCards(s) {
  const r = s.result || {};
  const b = bandOf(r.tier);
  const tr = r.trace || {};
  const p = Math.round((Number(r.postTestProb) || 0) * 100);
  const factors = (tr.factors || [])
    .map((f) => `<li><span>${esc(f.label)}</span><span class="mono" data-count="${f.multiplier}" data-count-prefix="×" data-count-dec="${decOf(f.multiplier)}">×0</span></li>`).join("");
  const signals = (tr.signals || [])
    .map((g) => `<li><span>${esc(g.label)}</span><span class="mono" data-count="${g.lr}" data-count-prefix="×" data-count-dec="${decOf(g.lr)}">×0</span></li>`).join("");
  // Count-up span for a percent value (or em-dash when missing).
  const pctSpan = (v) => (v != null ? `<span class="mono" data-count="${v}" data-count-dec="${decOf(v)}" data-count-suffix="%">0%</span>` : `<span class="mono">—</span>`);
  const ageBand = tr.ageBand || "—";

  // ---- Component scores (the primary clinical read) ----
  const tiles = [];
  const mem = r.memory;
  if (mem) {
    const patternKey = { intact: "memIntact", retrieval: "memRetrieval", storage: "memStorage" }[mem.pattern];
    const enc = typeof mem.encoding === "number" ? ` · ${esc(t("detMemEncoded", { n: mem.encoding }))}` : "";
    // FCSRT-style discriminating features (Priority 2) — a compact sub-line; guarded so pre-P2 screenings
    // (without the new fields) still render.
    const fparts = [];
    if (typeof mem.cuedRecovery === "number") fparts.push(t("detMemCued", { n: mem.cuedRecovery }));
    if (typeof mem.cueingIndex === "number") fparts.push(t("detMemCueIdx", { n: mem.cueingIndex }));
    if (typeof mem.intrusions === "number") fparts.push(t("detMemIntr", { n: mem.intrusions }));
    if (typeof mem.recognitionMinusRecall === "number") fparts.push(t("detMemRecogGap", { n: mem.recognitionMinusRecall }));
    const fcsrt = fparts.length ? `<div class="dstat__h dstat__fcsrt">${esc(fparts.join(" · "))}</div>` : "";
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detMemory"))}</div><div class="dstat__v"><span data-count="${mem.totalRecall}">0</span>/${mem.max}</div><div class="dstat__h">${esc(t(patternKey))} · ${esc(t("detMemFree", { n: mem.freeRecall }))}${enc}</div>${fcsrt}</div>`);
  } else if (r.recall) {
    // Backward compatibility with screenings scored before the Five-Word Test.
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detRecall"))}</div><div class="dstat__v"><span data-count="${r.recall.correct}">0</span>/${r.recall.total}</div><div class="dstat__h">${esc(t("detRecallHint"))}</div></div>`);
  }
  // Recognition trial (memory recognition) + clock drawing — the multi-domain additions. Each is a
  // per-domain SCORE; the fusion multiplier it produces shows in the "how we read this" breakdown below.
  const dom = r.domains || {};
  const recog = dom.memory && dom.memory.recognition;
  if (recog) {
    const patKey = { storage: "recogStorage", retrieval: "recogRetrieval" }[dom.memory.fusionPattern] || null;
    const patLabel = patKey ? " · " + t(patKey) : "";
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detRecognition"))}</div><div class="dstat__v"><span data-count="${recog.hits}">0</span>/${recog.max}</div><div class="dstat__h">${esc(t("recogFalse", { n: recog.falseAlarms }))}${esc(patLabel)}</div></div>`);
  }
  const vis = dom.visuospatial;
  if (vis) {
    const outKey = !vis.attempted ? "clockNA" : vis.fusionOutcome === "pos" ? "clockConcern" : "clockOk";
    // Placeholder clock scoring only distinguishes attempted vs degenerate/not-attempted — it does NOT
    // grade number placement or hand accuracy (deferred vision model). Label it as supplementary; the
    // raw stroke count is capture metadata (kept in the CSV), not a clinical readout.
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detClock"))}</div><div class="dstat__v">${esc(t(outKey))}</div><div class="dstat__h">${esc(t("clockNote"))}</div></div>`);
  }
  // Processing speed (SDMT-style) — the vascular/subcortical/mixed detector a memory test can't see.
  const ps = dom.processingSpeed;
  if (ps) {
    const outKey = ps.fusionOutcome == null ? "speedNA" : ps.fusionOutcome === "pos" ? "speedSlow" : "speedOk";
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detSpeed"))}</div><div class="dstat__v"><span data-count="${ps.correct}">0</span></div><div class="dstat__h">${esc(t("speedExpected", { n: ps.expected }))} · ${esc(t(outKey))}</div></div>`);
  }
  // Trail Making (executive / set-shifting) — SUPPLEMENTARY: captured + scored, but NOT fused into the tier.
  const ex = dom.executive;
  if (ex) {
    const outKey = ex.fusionOutcome == null ? "trailNA" : ex.fusionOutcome === "pos" ? "trailSlow" : "trailOk";
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detTrail"))}</div><div class="dstat__v"><span data-count="${ex.bSeconds ?? 0}" data-count-suffix="s">0s</span></div><div class="dstat__h">${esc(t("trailExpected", { n: ex.expectedBSeconds }))} · ${esc(t(outKey))} · ${esc(t("trailSuppl"))}</div></div>`);
  }
  const flu = r.fluency;
  if (flu) {
    const bandKey = { within: "fluencyWithin", borderline: "fluencyBorderline", below: "fluencyBelow" }[flu.band];
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detFluency"))}</div><div class="dstat__v"><span data-count="${flu.count}">0</span></div><div class="dstat__h">${esc(t(bandKey))} · ${esc(t("fluencyExpected", { n: flu.expectedMean }))}</div></div>`);
  }
  if (r.mood) {
    tiles.push(`<div class="dstat"><div class="microlabel">${esc(t("detMood"))}</div><div class="dstat__v">${r.mood.positive ? "PHQ-2 +" : "PHQ-2 −"}</div><div class="dstat__h">PHQ-2 ${r.mood.phq2}/6</div></div>`);
  }

  // Under-55 caution: dementia base rates are very low here, so a positive screen is far more likely
  // to be a false positive. Surfaced as a banner, not a gate (clinician decides). The server computes
  // the flag from the age-band floor (audit M15) so the 55 boundary isn't a client magic number.
  const ageCaution = s.demographicFlags && s.demographicFlags.ageCaution
    ? `<div class="card caution"><span class="caution__ico" aria-hidden="true">!</span><div><div class="caution__t">${esc(t("detAgeCautionTitle"))}</div><div class="caution__b">${esc(t("detAgeCaution"))}</div></div></div>`
    : "";

  return `
    <div class="card est${r.cognitiveProfile ? " est--duo" : ""}">
      <div class="est__main">
        <div class="est__fig">${gaugeArc(r.postTestProb, b.color)}</div>
        <div class="est__body">
          <div class="microlabel">${esc(t("detEstTitle"))}</div>
          <div class="est__line"><span class="riskband riskband--${b.cls}">${esc(b.label)}</span><span class="est__age">${esc(t("detAge"))}: ${esc(ageBand)}</span></div>
          <p class="reco__hint" style="margin-top:8px">${esc(t("detEstSupporting"))}</p>
        </div>
      </div>
      ${r.cognitiveProfile ? `<div class="est__div"></div>${profileChart(r.cognitiveProfile)}` : ""}
    </div>

    ${r.cognitiveProfile ? profileDetail(r.cognitiveProfile) : ""}

    ${ageCaution}

    <div class="card">
      <div class="section">${esc(t("detComponentsTitle"))}</div>
      <p class="sub" style="margin-top:6px">${esc(t("detComponentsSub"))}</p>
      <div class="statrow statrow--cog" style="margin-top:14px">${tiles.join("")}</div>
    </div>

    ${recoCard(r, b)}

    ${insightCard(r)}

    <div class="card disclose disclose--bar">
      <div class="section">${esc(t("detHowTitle"))}</div>
      <p class="sub" style="margin-top:6px">${esc(t("detHowSub"))}</p>
      <div class="collapsible"><div class="collapsible__inner">
        <div class="bd">
          <div class="bd__step"><span>${esc(t("detBaseline"))}</span>${pctSpan(tr.baselinePercent)}</div>
          ${factors ? `<div class="bd__h">${esc(t("detRiskFactors"))}</div><ul class="bd__list">${factors}</ul>` : ""}
          <div class="bd__step"><span>${esc(t("detPreEst"))}</span>${pctSpan(tr.preTestPercent)}</div>
          ${signals ? `<div class="bd__h">${esc(t("detSignals"))}</div><ul class="bd__list">${signals}</ul>` : ""}
        </div>
      </div></div>
      <div class="disclose__foot">
        <button type="button" class="disclosure" data-disclosure aria-expanded="false"
          data-label-expand="${esc(t("detHowExpand"))}" data-label-collapse="${esc(t("detHowCollapse"))}">
          <span class="disclosure__txt">${esc(t("detHowExpand"))}</span><span class="disclosure__chev" aria-hidden="true">▾</span>
        </button>
        <div class="bd__step bd__step--final disclose__bar"><span>${esc(t("detPostEst"))}</span>${pctSpan(tr.postTestPercent != null ? tr.postTestPercent : p)}</div>
      </div>
    </div>

    ${qaPanel(s)}

    <p class="muted small">${esc(t("detPlaceholder"))}</p>
  `;
}

// Single-screening view (header + cards) — used when opening a screening directly (e.g. from Recent).
function renderDetail(s) {
  const b = bandOf((s.result || {}).tier);
  return `
    <div class="dhead">
      <div class="who">
        <div class="ptile ptile--lg">${initials(s.patientLabel)}</div>
        <div>
          <h1 class="h1">${esc(s.patientLabel)}</h1>
          <p class="dmeta">${esc(t("detBorn"))} ${fmtDate(s.patientDob)} · ${esc(t("detScreened"))} ${fmtDate(s.completedAt)}</p>
        </div>
      </div>
      <div class="dhead__actions">
        <span class="riskband riskband--${b.cls}">${esc(b.label)}</span>
        <button class="btn btn--primary btn--sm" data-print="1" type="button">${esc(t("printPdf"))}</button>
      </div>
    </div>
    ${safetyCard(s)}
    ${analysisCards(s)}`;
}

// ---- New screening ----
function openModal() {
  $("newForm").reset();
  $("dobError").hidden = true;
  $("modalError").textContent = "";
  $("newForm").hidden = false;
  $("linkBox").hidden = true;
  modal.hidden = false;
  $("patientLabel").focus();
}
function closeModal() {
  modal.hidden = true;
}
// Show a secure link in the modal's link box (used by re-invite "Screen again").
function showLink(url) {
  $("newForm").hidden = true;
  $("linkBox").hidden = false;
  $("linkInput").value = url;
  modal.hidden = false;
}

// ---- Retest-cadence override ----
let intervalPatientId = null;
function openInterval(p) {
  intervalPatientId = p.id;
  $("intervalTitle").textContent = `${t("cadenceTitle")} — ${p.label}`;
  const due = p.nextDue ? fmtDate(p.nextDue) : "—";
  const months = p.intervalDays ? Math.round(p.intervalDays / 30) : null;
  $("intervalSub").textContent = p.dueStatus === "awaiting_first"
    ? t("cadenceAwaiting")
    : t("cadenceCurrent", { date: due, n: months ?? "?" });
  document.querySelectorAll("#ivopts .ivopt").forEach((el) => {
    const v = el.getAttribute("data-ivset");
    const on = (p.intervalOverride == null && v === "default") || String(p.intervalOverride) === v;
    el.classList.toggle("ivopt--on", on);
  });
  $("intervalModal").hidden = false;
}
async function applyInterval(value) {
  if (!intervalPatientId) return;
  const intervalDays = value === "default" ? null : Number(value);
  try {
    const res = await api(`/clinic/patients/${encodeURIComponent(intervalPatientId)}/interval`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ intervalDays }),
    });
    if (res.ok) {
      $("intervalModal").hidden = true;
      if (!detail.hidden && currentPatient) await showPatient(currentPatient.id);
      else await load();
    }
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
  }
}
$("intervalCancel").addEventListener("click", () => { $("intervalModal").hidden = true; });
$("intervalModal").addEventListener("click", (e) => {
  if (e.target === $("intervalModal")) { $("intervalModal").hidden = true; return; }
  const opt = e.target.closest("[data-ivset]");
  if (opt) void applyInterval(opt.getAttribute("data-ivset"));
});
$("dueFilter").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-due]");
  if (!btn) return;
  dueFilter = btn.getAttribute("data-due");
  calDayKey = null; // the All/Due toggle clears any calendar-day filter
  document.querySelectorAll("#dueFilter .trseg__b").forEach((el) => el.classList.toggle("trseg__b--on", el.getAttribute("data-due") === dueFilter));
  renderList(false);
});

// Parse a typed day/month/year string (dd/mm/yyyy, Spanish order) into an ISO date for the API.
function parseDob(s) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(s).trim());
  if (!m) return null;
  const d = +m[1], mo = +m[2], y = +m[3];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (y < 1900 || dt.getTime() > Date.now()) return null;
  return `${m[3]}-${m[2]}-${m[1]}`; // ISO yyyy-mm-dd
}
// Auto-format the DOB field as the user types: 8 digits -> dd/mm/yyyy.
$("patientDob").addEventListener("input", (e) => {
  const v = e.target.value.replace(/\D/g, "").slice(0, 8);
  e.target.value = v.length > 4 ? `${v.slice(0, 2)}/${v.slice(2, 4)}/${v.slice(4)}` : v.length > 2 ? `${v.slice(0, 2)}/${v.slice(2)}` : v;
  $("dobError").hidden = true;
});

$("newForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const patientLabel = $("patientLabel").value.trim();
  if (!patientLabel) return;
  let patientDob = null;
  const dobRaw = $("patientDob").value.trim();
  if (dobRaw) {
    patientDob = parseDob(dobRaw);
    if (!patientDob) { $("dobError").hidden = false; $("patientDob").focus(); return; }
  }
  $("dobError").hidden = true;
  $("modalError").textContent = "";
  const mrn = $("patientMrn") ? $("patientMrn").value.trim() : "";
  $("modalCreate").disabled = true;
  try {
    const res = await api("/clinic/screenings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ patientLabel, patientDob, mrn: mrn || undefined }),
    });
    if (!res.ok) throw new Error();
    const { path } = await res.json();
    $("linkInput").value = screenLink(path);
    $("newForm").hidden = true;
    $("linkBox").hidden = false;
    void load();
  } catch {
    $("modalError").textContent = t("createFailed"); // surface the failure instead of silently sitting
  } finally {
    $("modalCreate").disabled = false;
  }
});

$("copyLink").addEventListener("click", async () => {
  const v = $("linkInput").value;
  try {
    await navigator.clipboard.writeText(v);
    $("copyLink").textContent = t("btnCopied");
    setTimeout(() => ($("copyLink").textContent = t("copy")), 1500);
  } catch {
    $("linkInput").select();
  }
});

// ---- Delete selected patients (with confirmation) ----
// Generic "are you sure?" confirm. Sets the modal copy + OK label/style, stores the callback to run.
let pendingConfirm = null;
function askConfirm({ title, body, okLabel, danger, onConfirm }) {
  $("confirmTitle").textContent = title;
  $("confirmBody").textContent = body;
  const ok = $("confirmOk");
  ok.textContent = okLabel;
  ok.classList.toggle("btn--danger", !!danger);
  ok.classList.toggle("btn--primary", !danger);
  pendingConfirm = onConfirm;
  $("confirmModal").hidden = false;
  ok.focus();
}
function openConfirmDelete() {
  if (!selected.size) return;
  askConfirm({ title: t("confirmDelTitle"), body: t("confirmDelBody", { n: selected.size }), okLabel: t("confirmDelOk"), danger: true, onConfirm: performDelete });
}
function closeConfirm() { $("confirmModal").hidden = true; }
async function performDelete() {
  const ids = [...selected];
  closeConfirm();
  if (!ids.length) return;
  try {
    const res = await api("/clinic/patients/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ids }),
    });
    if (!res.ok) throw new Error();
    selected.clear();
    await load(); // reload + re-render the list
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    $("list").innerHTML = emptyCard(t("errReachTitle"), esc(t("errReachBody")));
  }
}
$("confirmCancel").addEventListener("click", closeConfirm);
$("confirmOk").addEventListener("click", () => {
  const fn = pendingConfirm;
  pendingConfirm = null;
  closeConfirm();
  if (fn) void fn();
});
$("confirmModal").addEventListener("click", (e) => { if (e.target === $("confirmModal")) closeConfirm(); });

$("newBtn").addEventListener("click", openModal);
$("modalCancel").addEventListener("click", closeModal);
$("modalDone").addEventListener("click", closeModal);
// "Download data set" opens a small chooser: the pre-organized Excel workbook or the raw CSV.
function closeExportModal() { $("exportModal").hidden = true; }
$("exportBtn").addEventListener("click", () => { $("exportModal").hidden = false; const b = $("exportXlsxBtn"); if (b) b.focus(); });
$("exportCancel").addEventListener("click", closeExportModal);
$("exportCsvBtn").addEventListener("click", () => { closeExportModal(); void exportCsv(); });
$("exportXlsxBtn").addEventListener("click", () => { closeExportModal(); void exportXlsx(); });
$("search").addEventListener("input", (e) => {
  query = e.target.value;
  renderList(false);
});
$("detailBody").addEventListener("click", async (e) => {
  if (e.target.closest("[data-print]")) return void window.print();
  // Expand/collapse disclosure (How-the-estimate / Questionnaire responses). One toggle drives the whole
  // group: the breakdown reveals (smooth height), and — for the How card — the button collapses to zero
  // width while the summary bar grows to full width (and back). The bar is also a toggle when expanded.
  const disc = e.target.closest("[data-disclosure]");
  if (disc) {
    const group = disc.closest(".disclose");
    if (group) {
      const open = !group.classList.contains("open");
      group.classList.toggle("open", open);
      group.querySelectorAll("[data-disclosure]").forEach((b) => b.setAttribute("aria-expanded", String(open)));
      const btn = group.querySelector(".disclosure");
      const txt = group.querySelector(".disclosure__txt");
      if (btn && txt) txt.textContent = btn.getAttribute(open ? "data-label-collapse" : "data-label-expand");
      const region = group.querySelector(".collapsible");
      if (region) {
        region.classList.toggle("open", open);
        // Count-ups inside a collapsed region never intersect the viewport, so run them on reveal.
        if (open) region.querySelectorAll(ANIM_SEL).forEach(animateEl);
      }
    }
    return;
  }
  // Record the clinician's disposition (reassured / invited) — confirm first, then reload the patient.
  const disp = e.target.closest("[data-disp]");
  if (disp) {
    const id = disp.getAttribute("data-disp-id");
    const disposition = disp.getAttribute("data-disp");
    askConfirm({
      title: t("confirmTitleGeneric"),
      body: t(disposition === "reassured" ? "confirmReassureBody" : "confirmInviteBody"),
      okLabel: t("okConfirm"),
      onConfirm: async () => {
        try {
          const res = await api(`/clinic/patients/${encodeURIComponent(id)}/disposition`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ disposition }),
          });
          if (res.ok) await showPatient(id);
        } catch { /* ignore */ }
      },
    });
    return;
  }
  // Informant AD8: the entry form is inline in the card's collapsible (the disclosure toggle opens it);
  // this just saves the recorded responses.
  const ad8Save = e.target.closest("[data-ad8-save]");
  if (ad8Save) {
    const pid = ad8Save.getAttribute("data-ad8-save");
    const responses = Array.from(document.querySelectorAll("[data-ad8-item]"))
      .sort((a, b) => Number(a.getAttribute("data-ad8-item")) - Number(b.getAttribute("data-ad8-item")))
      .map((el) => el.checked);
    try {
      const res = await api(`/clinic/patients/${encodeURIComponent(pid)}/ad8`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ responses }),
      });
      if (res.ok) await showPatient(pid);
    } catch { /* ignore */ }
    return;
  }
  // Clinical workup: the entry form is inline in the card's collapsible (the disclosure toggle opens it);
  // handle a blood-status toggle or a save.
  const wkb = e.target.closest("[data-wk-blood]");
  if (wkb) {
    const togs = wkb.closest(".wktogs");
    if (togs) togs.querySelectorAll("[data-wk-blood]").forEach((x) => x.classList.remove("wktog--on"));
    wkb.classList.add("wktog--on");
    return;
  }
  const wkSave = e.target.closest("[data-workup-save]");
  if (wkSave) {
    const pid = wkSave.getAttribute("data-workup-save");
    const bloods = {};
    document.querySelectorAll("#workupForm .wkrow").forEach((row) => {
      const anyBtn = row.querySelector("[data-wk-blood]");
      const on = row.querySelector(".wktog--on");
      if (anyBtn) bloods[anyBtn.getAttribute("data-wk-blood")] = on ? on.getAttribute("data-wk-val") : "";
    });
    const imaging = { type: ($("wkImgType") || {}).value || "", date: "", note: (($("wkImgNote") || {}).value || "").trim() };
    const outcome = ($("wkOutcome") || {}).value || "";
    try {
      const res = await api(`/clinic/patients/${encodeURIComponent(pid)}/workup`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ bloods, imaging, outcome }),
      });
      if (res.ok) await showPatient(pid);
    } catch { /* ignore */ }
    return;
  }
  // Export a FHIR bundle (Patient + DiagnosticReport + Observations) — download as .json.
  const fhir = e.target.closest("[data-fhir]");
  if (fhir) {
    try {
      const res = await api(`/clinic/patients/${encodeURIComponent(fhir.getAttribute("data-fhir"))}/fhir`);
      if (!res.ok) return;
      const blob = new Blob([JSON.stringify(await res.json(), null, 2)], { type: "application/fhir+json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `screening-fhir-${fhir.getAttribute("data-fhir")}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch { /* ignore */ }
    return;
  }
  // Switch which visit's analysis is shown.
  const visit = e.target.closest("[data-visit]");
  if (visit) { selectedVisitId = visit.getAttribute("data-visit"); renderPatient(); animateDetail(); return; }
  // Due badge -> cadence override modal (patient page header).
  const iv = e.target.closest("[data-interval]");
  if (iv) { if (currentPatient) openInterval(currentPatient); return; }
  // Re-invite from the patient page — confirm first.
  const screen = e.target.closest("[data-screen]");
  if (screen) {
    const id = screen.getAttribute("data-screen");
    askConfirm({
      title: t("confirmTitleGeneric"),
      body: t("confirmScreenBody"),
      okLabel: t("okConfirm"),
      onConfirm: async () => {
        try {
          const res = await api(`/clinic/patients/${encodeURIComponent(id)}/screen`, { method: "POST" });
          if (res.ok) showLink(screenLink((await res.json()).path));
        } catch (err) {
          if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
        }
      },
    });
  }
});

// Event delegation for the dynamic table.
$("list").addEventListener("click", async (e) => {
  const navlink = e.target.closest("[data-nav-link]");
  if (navlink) return void setView(navlink.getAttribute("data-nav-link"));
  if (e.target.closest("[data-action='signout']")) {
    logout();
    showSignin();
    return;
  }
  // Backfill the cognitive profile onto existing screenings (Settings → maintenance).
  const resc = e.target.closest("[data-action='rescore']");
  if (resc) {
    const msg = $("rescoreMsg");
    resc.disabled = true;
    if (msg) { msg.textContent = t("rescoreRunning"); msg.className = "msg"; }
    try {
      const res = await api("/clinic/screenings/rescore", { method: "POST" });
      if (res.ok) {
        const d = await res.json();
        if (msg) { msg.textContent = t("rescoreDone", { n: d.withProfile, total: d.rescored }); msg.className = "msg msg--ok"; }
      } else if (msg) { msg.textContent = t("rescoreErr"); msg.className = "msg msg--err"; }
    } catch { if (msg) { msg.textContent = t("rescoreErr"); msg.className = "msg msg--err"; } }
    resc.disabled = false;
    return;
  }
  const range = e.target.closest("[data-range]");
  if (range) {
    trendRange = Number(range.getAttribute("data-range"));
    document.querySelectorAll("#list .rp-range__b").forEach((b) => b.classList.toggle("rp-range__b--on", Number(b.getAttribute("data-range")) === trendRange));
    refreshTrend();
    return;
  }
  // Calendar month navigation.
  const calNav = e.target.closest("[data-cal]");
  if (calNav) {
    const base = calMonth || new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    calMonth = new Date(base.getFullYear(), base.getMonth() + (calNav.getAttribute("data-cal") === "next" ? 1 : -1), 1);
    renderList(false);
    return;
  }
  // Calendar day: toggle the "due on this day" list filter.
  const calDay = e.target.closest("[data-cal-day]");
  if (calDay) { const k = calDay.getAttribute("data-cal-day"); calDayKey = calDayKey === k ? null : k; renderList(false); return; }
  if (e.target.closest("[data-cal-clear]")) { calDayKey = null; renderList(false); return; }
  if (e.target.closest("#cancelSelBtn")) { selected.clear(); renderList(false); return; }
  if (e.target.closest("#delBtn")) return void openConfirmDelete();
  // Due badge -> cadence override modal.
  const iv = e.target.closest("[data-interval]");
  if (iv) {
    const p = allPatients.find((x) => x.id === iv.getAttribute("data-interval"));
    if (p) openInterval(p);
    return;
  }
  // Re-invite: mint a fresh screening link for an existing patient — confirm first.
  const screen = e.target.closest("[data-screen]");
  if (screen) {
    const id = screen.getAttribute("data-screen");
    askConfirm({
      title: t("confirmTitleGeneric"),
      body: t("confirmScreenBody"),
      okLabel: t("okConfirm"),
      onConfirm: async () => {
        try {
          const res = await api(`/clinic/patients/${encodeURIComponent(id)}/screen`, { method: "POST" });
          if (res.ok) showLink(screenLink((await res.json()).path));
        } catch (err) {
          if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
        }
      },
    });
    return;
  }
  // Row selection (checkbox) — toggle without opening the detail.
  const cb = e.target.closest("[data-select]");
  if (cb) {
    const id = cb.getAttribute("data-select");
    if (cb.checked) selected.add(id);
    else selected.delete(id);
    updateSelBar();
    return;
  }
  const link = e.target.closest("[data-link]");
  if (link) {
    const url = link.getAttribute("data-link");
    try {
      await navigator.clipboard.writeText(url);
      link.textContent = t("btnCopied");
      setTimeout(() => (link.textContent = t("btnCopyLink")), 1500);
    } catch {
      window.prompt(t("btnCopyLink"), url);
    }
    return;
  }
  // Recent-screenings row (Overview) opens that single screening's analysis.
  const viewEl = e.target.closest("[data-view]");
  if (viewEl) return void showDetail(viewEl.getAttribute("data-view"));
  // A patient row opens that patient's timeline page.
  const patEl = e.target.closest("[data-patient]");
  if (patEl) showPatient(patEl.getAttribute("data-patient"));
});

$("backBtn").addEventListener("click", () => {
  detail.hidden = true;
  currentDetail = null;
  currentPatient = null;
  dashboard.hidden = false;
  void load();
});

// ---- Language ----
function setSigninNote() {
  $("signinNote").textContent = isLive() ? t("noteSecure") : t("noteDev");
}
function applyLang() {
  applyStatic();
  setSigninNote();
  if (!dashboard.hidden) renderView(false);
  if (!detail.hidden && currentPatient) { renderPatient(); settle($("detailBody"), false); }
  else if (!detail.hidden && currentDetail) {
    $("detailBody").innerHTML = renderDetail(currentDetail);
    settle($("detailBody"), false);
  }
}
document.querySelector(".side__nav").addEventListener("click", (e) => {
  if (e.target.closest("[data-nav-action='add']")) return void openModal();
  const item = e.target.closest("[data-nav]");
  if (item) setView(item.getAttribute("data-nav"));
});
$("gearBtn").addEventListener("click", () => setView("settings"));
document.querySelector(".topbar__profile")?.addEventListener("click", () => setView("settings"));

// ---- Collapsible sidebar ----
function setSidebar(collapsed) {
  app.classList.toggle("side-collapsed", collapsed);
  localStorage.setItem("dp_side_collapsed", collapsed ? "1" : "0");
}
$("sideToggle").addEventListener("click", () => setSidebar(true));
$("sideOpen").addEventListener("click", () => setSidebar(false));

// ---- Dark mode ----
function applyTheme(theme) {
  document.documentElement.setAttribute("data-theme", theme === "dark" ? "dark" : "light");
}
function initTheme() {
  applyTheme(localStorage.getItem("dp_theme") || "light");
}
$("themeBtn").addEventListener("click", () => {
  const next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
  localStorage.setItem("dp_theme", next);
  applyTheme(next);
});
$("viewToggle").addEventListener("click", (e) => {
  const btn = e.target.closest("[data-listmode]");
  if (!btn) return;
  listMode = btn.getAttribute("data-listmode");
  document.querySelectorAll("#viewToggle .vt").forEach((el) => el.classList.toggle("vt--on", el.getAttribute("data-listmode") === listMode));
  renderList(true); // re-animate on switching list/grid (it's a deliberate view change, not typing)
});
function buildLangSelect() {
  const sel = $("lang");
  sel.innerHTML = LANGS.map((l) => `<option value="${l.code}">${l.label}</option>`).join("");
  sel.value = getLang();
  sel.addEventListener("change", () => {
    setLang(sel.value);
    applyLang();
  });
}

// ---- Auth views ----
// --- Inactivity auto-logout (shared clinical workstations must auto-lock) ---
let idleSession = null;
let idleTick = 0;
function stopIdle() {
  if (idleSession) { idleSession.stop(); idleSession = null; }
  clearInterval(idleTick);
  const o = $("idleModal");
  if (o) o.hidden = true;
}
function startIdle() {
  if (!isLive()) return; // dev-shim mode has no real session to lock
  stopIdle();
  idleSession = startIdleLogout(
    () => { // locked: clear session, return to sign-in with an explanation
      stopIdle();
      showSignin();
      const note = $("loginError");
      if (note) note.textContent = t("idleSignedOut");
    },
    (warnMs) => { // warn: show a countdown the clinician can dismiss to stay signed in
      const o = $("idleModal");
      if (!o) return;
      let sec = Math.round(warnMs / 1000);
      const paint = () => { $("idleBody").textContent = t("idleWarnBody", { sec }); };
      paint();
      o.hidden = false;
      const stay = $("idleStay"); if (stay) stay.focus(); // move focus into the alertdialog
      clearInterval(idleTick);
      idleTick = setInterval(() => { sec -= 1; if (sec > 0) paint(); else clearInterval(idleTick); }, 1000);
    },
  );
}
const idleStayBtn = $("idleStay");
if (idleStayBtn) {
  idleStayBtn.addEventListener("click", () => {
    const o = $("idleModal");
    if (o) o.hidden = true;
    clearInterval(idleTick);
    if (idleSession) idleSession.reset();
  });
}

function showSignin() {
  stopIdle();
  app.hidden = true;
  reset.hidden = true;
  $("mfa").hidden = true;
  signin.hidden = false;
  $("loginView").hidden = false;
  $("forgotView").hidden = true;
  $("forgotLink").hidden = !isLive();
  { const s = $("ssoBtn"); if (s) s.hidden = !isLive(); } // enterprise SSO only in live mode
  $("email").focus();
}
function showApp() {
  signin.hidden = true;
  reset.hidden = true;
  $("mfa").hidden = true;
  app.hidden = false;
  detail.hidden = true;
  currentDetail = null;
  dashboard.hidden = false;
  view = "patients";
  selected.clear();
  app.classList.toggle("side-collapsed", localStorage.getItem("dp_side_collapsed") === "1");
  applyProfile();
  syncNav();
  startIdle();
  // Record the login in the audit trail (best-effort; never blocks the UI).
  api("/me/session", { method: "POST" }).catch(() => {});
  // Load this clinician's server-side profile so the top bar shows the CURRENT user (not the last).
  refreshProfile().then(applyProfile).catch(() => {});
  void load();
}
function showReset(rec) {
  recoveryAccess = rec.accessToken;
  signin.hidden = true;
  app.hidden = true;
  reset.hidden = false;
  $("newPassword").focus();
}

// --- Two-factor (MFA) step-up: a password-only session (aal1) must reach aal2 before any PHI is shown. ---
let mfaFactorId = null;
async function showMfa(step) {
  stopIdle();
  signin.hidden = true;
  reset.hidden = true;
  app.hidden = true;
  $("mfa").hidden = false;
  $("mfaError").textContent = "";
  $("mfaCode").value = "";
  mfaFactorId = null;
  if (step === "enroll") {
    $("mfaSub").textContent = t("mfaEnrollSub");
    $("mfaEnroll").hidden = false;
    try {
      const { factorId, qrSvg, secret, uri } = await enrollMfa();
      mfaFactorId = factorId;
      // qrSvg is a trusted SVG (or data URI) from our own Supabase project.
      $("mfaQr").innerHTML = qrSvg.startsWith("data:") ? `<img src="${qrSvg}" alt="Authenticator QR code">` : qrSvg;
      $("mfaSecret").textContent = secret;
      // On a phone, tapping the otpauth:// link hands off directly to the installed authenticator app.
      const openEl = $("mfaOpen");
      if (uri) { openEl.href = uri; openEl.hidden = false; } else openEl.hidden = true;
    } catch (err) {
      $("mfaError").textContent = (err && err.message) || t("mfaFailed");
    }
  } else {
    $("mfaSub").textContent = t("mfaChallengeSub");
    $("mfaEnroll").hidden = true;
    mfaFactorId = await verifiedFactorId();
  }
  $("mfaCode").focus();
}
// After a valid password (or SSO / stored session): decide whether MFA is still owed before the app opens.
async function proceedAfterAuth() {
  if (!isLive()) { showApp(); return; } // dev shim has no MFA
  const step = await mfaStep();
  if (step === "none") showApp();
  else await showMfa(step);
}

$("forgotLink").addEventListener("click", () => {
  $("loginView").hidden = true;
  $("forgotView").hidden = false;
  $("forgotEmail").value = $("email").value;
  $("forgotEmail").focus();
});
$("forgotBack").addEventListener("click", () => {
  $("forgotView").hidden = true;
  $("loginView").hidden = false;
});
$("forgotForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const m = $("forgotMsg");
  m.className = "msg";
  m.textContent = "";
  $("forgotBtn").disabled = true;
  try {
    await requestPasswordReset($("forgotEmail").value.trim());
    m.className = "msg msg--ok";
    m.textContent = t("resetSent");
  } catch {
    m.className = "msg msg--err";
    m.textContent = t("resetSendErr");
  } finally {
    $("forgotBtn").disabled = false;
  }
});
$("resetForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const m = $("resetMsg");
  m.className = "msg";
  const p1 = $("newPassword").value;
  const p2 = $("newPassword2").value;
  if (p1.length < 8) { m.className = "msg msg--err"; m.textContent = t("pwShort"); return; }
  if (p1 !== p2) { m.className = "msg msg--err"; m.textContent = t("pwMismatch"); return; }
  $("resetBtn").disabled = true;
  try {
    await setPassword(recoveryAccess, p1);
    history.replaceState(null, "", window.location.pathname);
    m.className = "msg msg--ok";
    m.textContent = t("pwUpdated");
    setTimeout(showSignin, 1300);
  } catch {
    m.className = "msg msg--err";
    m.textContent = t("pwUpdateErr");
  } finally {
    $("resetBtn").disabled = false;
  }
});

$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("loginError").textContent = "";
  $("loginBtn").disabled = true;
  try {
    await login($("email").value.trim(), $("password").value);
    $("password").value = "";
    await proceedAfterAuth(); // password is only aal1 — step up to MFA if required
  } catch (err) {
    $("loginError").textContent = (err && err.message) || t("loginFailed");
  } finally {
    $("loginBtn").disabled = false;
  }
});

// Two-factor: verify the 6-digit code -> the session becomes aal2 and the app opens.
$("mfaForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("mfaError").textContent = "";
  $("mfaBtn").disabled = true;
  try {
    if (!mfaFactorId) mfaFactorId = await verifiedFactorId();
    if (!mfaFactorId) throw new Error(t("mfaNoFactor"));
    const challengeId = await challengeMfa(mfaFactorId);
    await verifyMfa(mfaFactorId, challengeId, $("mfaCode").value);
    $("mfaCode").value = "";
    showApp();
  } catch (err) {
    $("mfaError").textContent = (err && err.message) || t("mfaFailed");
  } finally {
    $("mfaBtn").disabled = false;
  }
});
$("mfaSignout").addEventListener("click", () => {
  logout();
  showSignin();
});

const ssoBtnEl = $("ssoBtn");
if (ssoBtnEl) {
  ssoBtnEl.addEventListener("click", async () => {
    $("loginError").textContent = "";
    try {
      await ssoSignIn($("email").value.trim()); // redirects to the IdP on success
    } catch (err) {
      $("loginError").textContent = (err && err.message) || t("loginFailed");
    }
  });
}

$("logout").addEventListener("click", () => {
  logout();
  showSignin();
});

// --- Modal accessibility: Escape-to-close + focus-trap on whichever modal is open (WCAG 2.1.2/2.4.3) ---
function openModalEl() {
  return [modal, $("confirmModal"), $("exportModal"), $("intervalModal"), $("idleModal")].find((m) => m && !m.hidden) || null;
}
document.addEventListener("keydown", (e) => {
  const m = openModalEl();
  if (!m) return;
  if (e.key === "Escape") {
    const closer = m.querySelector("#modalCancel, #confirmCancel, #exportCancel, #intervalCancel, #idleStay, #modalDone");
    if (closer) closer.click();
    else m.hidden = true;
    e.preventDefault();
  } else if (e.key === "Tab") {
    const f = [...m.querySelectorAll("button, input, select, textarea, a[href]")].filter((el) => !el.hidden && el.offsetParent !== null);
    if (!f.length) return;
    const first = f[0];
    const last = f[f.length - 1];
    if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
    else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
  }
});

async function init() {
  initTheme();
  await loadConfig();
  buildLangSelect();
  applyStatic();
  setSigninNote();
  const rec = recoveryToken();
  if (rec && isLive()) {
    showReset(rec);
    return;
  }
  // Returning from an enterprise SSO redirect -> the session is in the URL hash.
  if (isLive() && sessionFromHash()) {
    await proceedAfterAuth();
    return;
  }
  if (isLive()) {
    if (isLoggedIn()) await proceedAfterAuth(); // a stored aal1 session still owes MFA
    else showSignin();
  } else {
    showApp(); // dev shim
  }
}

void init();
