// Patient questionnaire — a clean, multi-step clinical form (no chatbot). Token-gated, no login.
// Loads the screening by ?token=, collects structured answers, submits them; the server scores
// them with the deterministic engine and posts the result to the clinician. Dependency-free.
// Fully localized via i18n.js (EN/ES/FR/DE) with a live language switcher.

import { t, getLang, setLang, LANGS, applyStatic } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.search).get("token") || "";

const state = { wordsByLang: {}, answers: { conditions: [], recalledWords: ["", "", ""] }, i: 0 };

// Steps reference i18n keys, never literal copy. Word list (shown then recalled) comes from the server.
const STEPS = [
  { kind: "intro" },
  { kind: "words" },
  { kind: "single", key: "sex", titleKey: "sexTitle", options: [{ v: "F", k: "sexF" }, { v: "M", k: "sexM" }, { v: "other", k: "sexOther" }] },
  { kind: "number", key: "educationYears", titleKey: "eduTitle", helpKey: "eduHelp", min: 0, max: 30 },
  { kind: "single", key: "memoryConcern", titleKey: "memTitle", options: [{ v: "none", k: "memNone" }, { v: "mild", k: "memMild" }, { v: "definite", k: "memDefinite" }] },
  { kind: "single", key: "familyHistory", titleKey: "famTitle", options: [{ v: "yes", k: "famYes" }, { v: "no", k: "famNo" }] },
  { kind: "single", key: "functionalDifficulty", titleKey: "funcTitle", options: [{ v: "none", k: "funcNone" }, { v: "one", k: "funcOne" }, { v: "multi", k: "funcMulti" }] },
  { kind: "multi", key: "conditions", titleKey: "condTitle", helpKey: "condHelp", options: [{ v: "hypertension", k: "condHtn" }, { v: "diabetes", k: "condDm" }] },
  { kind: "single", key: "hearing", titleKey: "hearTitle", options: [{ v: "ok", k: "hearOk" }, { v: "untreated", k: "hearBad" }] },
  { kind: "scale", key: "phq2LittleInterest", titleKey: "phqInterest" },
  { kind: "scale", key: "phq2Down", titleKey: "phqDown" },
  { kind: "recall", titleKey: "recallTitle" },
];
const SCALE = [{ v: 0, k: "scale0" }, { v: 1, k: "scale1" }, { v: 2, k: "scale2" }, { v: 3, k: "scale3" }];

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const head = (step) => `<h1 class="h1">${esc(t(step.titleKey))}</h1>${step.helpKey ? `<p class="muted">${esc(t(step.helpKey))}</p>` : ""}`;

function nextLabel(step) {
  if (step.kind === "intro") return t("begin");
  if (step.kind === "words") return t("gotThem");
  if (step.kind === "recall") return t("submit");
  return t("continue");
}

function render() {
  const step = STEPS[state.i];
  const body = $("stepBody");
  $("bar").style.width = `${Math.round((state.i / STEPS.length) * 100)}%`;
  $("backBtn").hidden = state.i === 0;
  $("backBtn").textContent = t("back");
  $("nextBtn").textContent = nextLabel(step);

  if (step.kind === "intro") {
    body.innerHTML = `
      <h1 class="h1">${t("hello")}${state.label ? ", " + esc(state.label) : ""}</h1>
      <p class="lead">${esc(t("introLead"))}</p>
      <ul class="ticks"><li>${esc(t("tick1"))}</li><li>${esc(t("tick2"))}</li><li>${esc(t("tick3"))}</li></ul>`;
    return;
  }
  if (step.kind === "words") {
    body.innerHTML = `
      <h1 class="h1">${esc(t("wordsTitle"))}</h1>
      <p class="lead">${esc(t("wordsLead"))}</p>
      <div class="words">${(state.wordsByLang[getLang()] || state.wordsByLang.en || []).map((w) => `<span class="word">${esc(w)}</span>`).join("")}</div>
      <p class="muted small">${esc(t("wordsHint"))}</p>`;
    return;
  }
  if (step.kind === "single") {
    const cur = state.answers[step.key];
    body.innerHTML = head(step) + `<div class="opts">${step.options
      .map((o) => `<button type="button" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${esc(o.v)}">${esc(t(o.k))}</button>`)
      .join("")}</div>`;
    return;
  }
  if (step.kind === "scale") {
    const cur = state.answers[step.key];
    body.innerHTML = head(step) + `<div class="opts">${SCALE
      .map((o) => `<button type="button" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${o.v}">${esc(t(o.k))}</button>`)
      .join("")}</div>`;
    return;
  }
  if (step.kind === "multi") {
    const cur = state.answers[step.key] || [];
    body.innerHTML = head(step) + `<div class="opts">${step.options
      .map((o) => `<button type="button" class="opt ${cur.includes(o.v) ? "opt--on" : ""}" data-toggle="${esc(o.v)}">${esc(t(o.k))}</button>`)
      .join("")}</div><button type="button" class="opt opt--none ${cur.length === 0 ? "opt--on" : ""}" data-none="1">${esc(t("none"))}</button>`;
    return;
  }
  if (step.kind === "number") {
    body.innerHTML = head(step) + `<input id="numInput" class="bigInput" type="number" inputmode="numeric" min="${step.min}" max="${step.max}" value="${state.answers[step.key] ?? ""}" />`;
    return;
  }
  if (step.kind === "recall") {
    const w = state.answers.recalledWords;
    body.innerHTML = head(step) + `<div class="recall">
      <input class="bigInput" data-recall="0" placeholder="${esc(t("recall1"))}" value="${esc(w[0])}" autocomplete="off" />
      <input class="bigInput" data-recall="1" placeholder="${esc(t("recall2"))}" value="${esc(w[1])}" autocomplete="off" />
      <input class="bigInput" data-recall="2" placeholder="${esc(t("recall3"))}" value="${esc(w[2])}" autocomplete="off" />
      <p class="muted small">${esc(t("recallHint"))}</p></div>`;
    return;
  }
}

// Capture inputs that aren't button-picks (number, recall) before navigating or re-rendering.
function captureCurrent() {
  const step = STEPS[state.i];
  if (step.kind === "number") {
    const el = $("numInput");
    if (el) state.answers[step.key] = el.value === "" ? undefined : Number(el.value);
  }
  if (step.kind === "recall") {
    state.answers.recalledWords = ["0", "1", "2"].map((i) => {
      const el = document.querySelector(`[data-recall="${i}"]`);
      return el ? el.value.trim() : "";
    });
  }
}

$("stepBody").addEventListener("click", (e) => {
  const step = STEPS[state.i];
  const pick = e.target.closest("[data-pick]");
  if (pick) {
    const raw = pick.getAttribute("data-pick");
    state.answers[step.key] = step.kind === "scale" ? Number(raw) : raw;
    next();
    return;
  }
  const toggle = e.target.closest("[data-toggle]");
  if (toggle) {
    const v = toggle.getAttribute("data-toggle");
    const arr = new Set(state.answers[step.key] || []);
    arr.has(v) ? arr.delete(v) : arr.add(v);
    state.answers[step.key] = [...arr];
    render();
    return;
  }
  if (e.target.closest("[data-none]")) {
    state.answers[step.key] = [];
    render();
  }
});

function next() {
  captureCurrent();
  if (state.i < STEPS.length - 1) {
    state.i++;
    render();
  } else {
    submit();
  }
}
function back() {
  captureCurrent();
  if (state.i > 0) {
    state.i--;
    render();
  }
}
$("nextBtn").addEventListener("click", next);
$("backBtn").addEventListener("click", back);

async function submit() {
  $("nextBtn").disabled = true;
  $("nextBtn").textContent = t("submitting");
  try {
    const res = await fetch(`/screening/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...state.answers, lang: getLang() }),
    });
    if (!res.ok) throw new Error();
    thanks();
  } catch {
    $("nextBtn").disabled = false;
    $("nextBtn").textContent = t("submit");
    alert(t("submitError"));
  }
}

function thanks() {
  $("bar").style.width = "100%";
  $("backBtn").hidden = true;
  $("nextBtn").hidden = true;
  $("stepBody").innerHTML = `
    <div class="center">
      <div class="check" aria-hidden="true">✓</div>
      <h1 class="h1">${esc(t("doneTitle"))}</h1>
      <p class="lead">${esc(t("doneBody"))}</p>
    </div>`;
}

// ---- Language switcher ----
function buildLangSelect() {
  const sel = $("lang");
  sel.innerHTML = LANGS.map((l) => `<option value="${l.code}">${l.label}</option>`).join("");
  sel.value = getLang();
  sel.addEventListener("change", () => {
    if (!$("quiz").hidden) captureCurrent();
    setLang(sel.value);
    applyStatic();
    if (!$("quiz").hidden) render();
  });
}

async function init() {
  buildLangSelect();
  applyStatic();
  if (!token) return void show("invalid");
  try {
    const res = await fetch(`/screening/${encodeURIComponent(token)}`);
    if (!res.ok) return void show("invalid");
    const data = await res.json();
    if (data.status === "completed") return void show("invalid");
    state.wordsByLang = data.words && typeof data.words === "object" ? data.words : {};
    state.label = data.patientLabel;
    show("quiz");
    render();
  } catch {
    show("invalid");
  }
}
function show(which) {
  $("invalid").hidden = which !== "invalid";
  $("quiz").hidden = which !== "quiz";
}

void init();
