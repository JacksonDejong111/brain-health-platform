// Patient questionnaire — a clean, multi-step clinical form (no chatbot). Token-gated, no login.
// Loads the screening by ?token=, collects structured answers, submits them; the server scores
// them with the deterministic engine and posts the result to the clinician. Dependency-free.
// Fully localized via i18n.js (EN/ES/FR/DE) with a live language switcher.
//
// Memory task = Dubois Five-Word Test: encode 5 words WITH category cues -> immediate cued recall
// (controlled encoding) -> [other questions + a timed fluency task fill the delay] -> delayed FREE
// recall -> delayed CUED recall (category given). The server scores it deterministically and derives
// the storage-vs-retrieval pattern; fluency is a supplementary signal.

import { t, getLang, setLang, LANGS, applyStatic } from "./i18n.js";

const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.search).get("token") || "";
const FLUENCY_SECONDS = 60;

// Persist progress per token so an in-tab interruption (accidental reload, navigation, device sleep)
// doesn't lose answers. Only the collected ANSWERS + step are saved (never the transient memory-test
// words, which come from the server), so resuming can't leak the word list. Cleared on successful submit.
// SHARED-DEVICE PRIVACY (audit H5): progress lives in sessionStorage — scoped to THIS tab session and
// dropped automatically when the tab/window closes — so a prior patient's PHI answers cannot linger for
// the next user on a shared/clinic device. Any OTHER token's leftover progress is purged on load too.
const PKEY = token ? "dp_screen_" + token : null;
const PROGRESS_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours (placeholder in-session resume window)
function saveProgress() {
  if (!PKEY) return;
  try {
    sessionStorage.setItem(PKEY, JSON.stringify({ i: state.i, stage: state.stage, answers: state.answers, consent: state.consent, fluencyDone: state.fluencyDone, speedDone: state.speedDone, trailDone: state.trailDone, encodeEndAt: state.encodeEndAt, savedAt: Date.now() }));
  } catch { /* storage blocked */ }
}
function clearProgress() {
  if (!PKEY) return;
  try { sessionStorage.removeItem(PKEY); } catch { /* storage blocked */ }
}
// Remove any screening progress for OTHER tokens (a prior patient on a shared device) left in this tab
// session, so only the current token's own in-progress answers can exist.
function purgeOtherProgress() {
  try {
    for (const k of Object.keys(sessionStorage)) {
      if (k.startsWith("dp_screen_") && k !== PKEY) sessionStorage.removeItem(k);
    }
  } catch { /* storage blocked */ }
}

const state = {
  wordsByLang: {},
  catsByLang: {},
  recognitionByLang: {}, // targets + distractors, shuffled per language (memory recognition trial)
  namingByLang: {}, // { en:[{prompt,image?}], ... } — confrontation/responsive naming prompts (answers stripped server-side)
  speedSpec: null, // { symbols, key, timeLimitSeconds } — SDMT-style processing-speed task
  trailSpec: null, // { width, height, a:{targets,order}, b:{targets,order} } — Trail Making Test layout
  clockSpec: null, // { h, m } — clock-drawing target time (varies per screening)
  answers: {
    conditions: [],
    immediateCued: ["", "", "", "", ""],
    freeRecall: ["", "", "", "", ""],
    delayedCued: ["", "", "", "", ""],
    recognition: [], // words the patient recognizes from the mixed list
    fluencyAnimals: [],
    speed: { responses: [], elapsedMs: 0 }, // processing-speed task responses (engine scores them)
    latencies: {}, // per-task response timing (Priority 3): { immediate|free|cued|recognition: { elapsedMs, firstResponseMs } }
  },
  i: 0,
  stage: 1, // 1 = stage-1 core (everyone); 2 = the fuller battery (only if stage 1 isn't a clear rule-out)
  fluencyDone: false,
  speedDone: false,
  trailDone: false,
  // A timed task shows its instructions with a "Begin" button first; the timer starts only on Begin, so
  // reading the instructions never eats into the clock. Not persisted — a reload re-shows the ready screen.
  fluencyStarted: false,
  speedStarted: false,
  trailStarted: false,
  freeRecallStart: 0, // timestamp when the delayed free-recall step opened (for lookup-timing validity)
  encodeEndAt: 0, // timestamp when encoding finished (leaving immediate recall) — for the delay measure
  timing: {}, // per-task { shownAt, firstAt } for the response-latency capture (Priority 3)
  consent: { accepted: false, secondaryUse: false, audioRecording: false },
  consentCopy: null, // versioned GDPR copy from the server (clinic = controller); PLACEHOLDER
};

// Clock-drawing capture (visuospatial + executive). Stroke-level: each stroke is a list of {x,y,t}
// points; the server derives features + a placeholder outcome and stores the raw strokes for a future
// vision-based scorer. Lives outside `state` so the transient in-progress path isn't persisted.
let clockState = { strokes: [], drawing: false, cur: null, t0: null };

// Steps reference i18n keys, never literal copy. Word/category lists come from the server.
// Two-stage flow. STAGE 1 (everyone, ~4-5 min): warm-up -> encode+immediate -> quick risk/safety/mood
// (the delay) -> verbal fluency (fills the delay + a non-memory signal) -> delayed recall. Then the
// engine scores stage 1: a clear rule-out finishes here; anything else continues to STAGE 2 (the
// demanding tasks most people skip — processing speed, trail, clock). Steps tagged `stage: 2` are the
// stage-2 battery; everything else is the stage-1 core. Order is a MEASUREMENT choice, not cosmetic:
// the encode->recall gap must stay filled with interference, so the delay tasks live between them.
// Related questions share a screen (kind:"group") so the flow is shorter without dropping any signal —
// the engine sees the exact same keys. Grouped controls do NOT auto-advance; the user answers all of a
// screen's questions, then taps Continue (gated until the required ones are answered).
let STEPS = [
  { kind: "consent" },
  // Warm-up: two easy, stable facts on one screen (eases an older person in; also normed on).
  { kind: "group", titleKey: "aboutYouTitle", items: [
    { kind: "single", key: "sex", titleKey: "sexTitle", options: [{ v: "F", k: "sexF" }, { v: "M", k: "sexM" }, { v: "other", k: "sexOther" }] },
    { kind: "number", key: "educationYears", titleKey: "eduTitle", helpKey: "eduHelp", min: 0, max: 30, required: true },
  ] },
  // Memory: encode 5 words with category cues, then confirm they were learned (immediate cued recall).
  { kind: "fwtEncode" },
  { kind: "fwtImmediate", titleKey: "fwtImmediateTitle" },
  // Delay window — quick risk/safety/mood questions fill the gap before delayed recall (the encode->recall
  // gap must stay filled with interference, so these live between the two).
  { kind: "group", titleKey: "historyTitle", items: [
    { kind: "single", key: "memoryConcern", titleKey: "memTitle", options: [{ v: "none", k: "memNone" }, { v: "mild", k: "memMild" }, { v: "definite", k: "memDefinite" }] },
    { kind: "single", key: "familyHistory", titleKey: "famTitle", options: [{ v: "yes", k: "famYes" }, { v: "no", k: "famNo" }] },
  ] },
  { kind: "single", key: "functionalDifficulty", titleKey: "funcTitle", options: [{ v: "none", k: "funcNone" }, { v: "one", k: "funcOne" }, { v: "multi", k: "funcMulti" }] },
  { kind: "group", titleKey: "moodTitle", items: [
    { kind: "scale", key: "phq2LittleInterest", titleKey: "phqInterest" },
    { kind: "scale", key: "phq2Down", titleKey: "phqDown" },
  ] },
  // Rule-based safety items (deterministic; wording PLACEHOLDER pending clinical sign-off). Each item is
  // gated by a server config flag (state.safetyItems); the group filter drops a gated-off item, and the
  // whole group if it empties (so this is code-free to withhold, same as before).
  { kind: "group", titleKey: "safetyTitle", items: [
    { kind: "single", key: "acuteOnset", titleKey: "onsetTitle", helpKey: "onsetHelp", gated: "acuteOnset", options: [{ v: "no", k: "sNo" }, { v: "yes", k: "sYes" }] },
    { kind: "single", key: "operatingConcern", titleKey: "drivingTitle", helpKey: "drivingHelp", gated: "driving", options: [{ v: "no", k: "sNo" }, { v: "yes", k: "sYes" }] },
  ] },
  { kind: "group", titleKey: "healthTitle", items: [
    { kind: "multi", key: "conditions", titleKey: "condTitle", helpKey: "condHelp", options: [{ v: "hypertension", k: "condHtn" }, { v: "diabetes", k: "condDm" }] },
    { kind: "single", key: "hearing", titleKey: "hearTitle", options: [{ v: "ok", k: "hearOk" }, { v: "untreated", k: "hearBad" }] },
  ] },
  // Self-harm screen — GATED OFF until crisis-specialist sign-off (server flag self_harm_item_enabled).
  // Kept standalone (it's off, so filtered out); its sensitivity warrants its own screen if ever enabled.
  { kind: "single", key: "selfHarm", titleKey: "selfHarmTitle", helpKey: "selfHarmHelp", gated: "selfHarm", options: [{ v: "no", k: "sNo" }, { v: "yes", k: "sYes" }] },
  // Verbal fluency: fills the delay AND provides a non-memory (semantic/executive) signal in the core.
  { kind: "fluency", titleKey: "fluencyTitle" },
  // Delayed recall — the load-bearing memory signal.
  { kind: "fwtFree", titleKey: "fwtFreeTitle" },
  { kind: "fwtCued", titleKey: "fwtCuedTitle" },
  // ---- Stage-1 core ends here. If it isn't a clear rule-out, the fuller battery (stage 2) follows. ----
  { kind: "stage2intro", stage: 2 },
  // Recognition only adds information when recall was WEAK (it's a storage-vs-retrieval feature used only
  // when recall is positive), so it's deferred to stage 2 — the clear rule-outs it wouldn't change skip it.
  { kind: "fwtRecognition", titleKey: "recognitionTitle", stage: 2 },
  { kind: "speed", titleKey: "speedTitle", stage: 2 },
  { kind: "trail", titleKey: "trailTitle", stage: 2 },
  { kind: "clock", titleKey: "clockTitle", stage: 2 },
  // Naming (confrontation/responsive, anomia) — supplementary, NOT fused. Removed at init when the active
  // language has no localized items (scaffold ships English only).
  { kind: "naming", titleKey: "namingTitle", helpKey: "namingHelp", stage: 2 },
];
// Index of the first stage-2 step (recomputed against the gated-filtered STEPS). Steps before it are the
// stage-1 core; the step just before it is where we score stage 1 and decide whether to continue.
const stage2Start = () => STEPS.findIndex((s) => s.stage === 2);
const SCALE = [{ v: 0, k: "scale0" }, { v: 1, k: "scale1" }, { v: 2, k: "scale2" }, { v: 3, k: "scale3" }];

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const head = (step) => `<h1 class="h1">${esc(t(step.titleKey))}</h1>${step.helpKey ? `<p class="muted">${esc(t(step.helpKey))}</p>` : ""}`;

// A grouped screen renders several sub-questions. Each control carries data-gkey so the SHARED click
// handlers write to the right answer key without auto-advancing (unlike a standalone single/scale, which
// advances on tap). Continue is gated (in render) until the required sub-answers are given.
function groupItemHtml(item) {
  const g = esc(item.key);
  const label = `<div class="gitem__q">${esc(t(item.titleKey))}</div>${item.helpKey ? `<p class="muted small">${esc(t(item.helpKey))}</p>` : ""}`;
  let control = "";
  if (item.kind === "single") {
    const cur = state.answers[item.key];
    control = `<div class="opts" role="radiogroup" aria-label="${esc(t(item.titleKey))}">${item.options
      .map((o) => `<button type="button" role="radio" aria-checked="${cur === o.v}" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${esc(o.v)}" data-gkey="${g}">${esc(t(o.k))}</button>`)
      .join("")}</div>`;
  } else if (item.kind === "scale") {
    const cur = state.answers[item.key];
    control = `<div class="opts" role="radiogroup" aria-label="${esc(t(item.titleKey))}">${SCALE
      .map((o) => `<button type="button" role="radio" aria-checked="${cur === o.v}" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${o.v}" data-gkey="${g}">${esc(t(o.k))}</button>`)
      .join("")}</div>`;
  } else if (item.kind === "multi") {
    const cur = state.answers[item.key] || [];
    control = `<div class="opts" role="group" aria-label="${esc(t(item.titleKey))}">${item.options
      .map((o) => `<button type="button" aria-pressed="${cur.includes(o.v)}" class="opt ${cur.includes(o.v) ? "opt--on" : ""}" data-toggle="${esc(o.v)}" data-gkey="${g}">${esc(t(o.k))}</button>`)
      .join("")}</div><button type="button" aria-pressed="${cur.length === 0}" class="opt opt--none ${cur.length === 0 ? "opt--on" : ""}" data-none="1" data-gkey="${g}">${esc(t("none"))}</button>`;
  } else if (item.kind === "number") {
    control = `<input class="bigInput" type="number" inputmode="numeric" min="${item.min}" max="${item.max}" data-gnum="${g}" value="${esc(state.answers[item.key] ?? "")}" />`;
  }
  return `<div class="gitem">${label}${control}</div>`;
}
// Required sub-answers = single/scale (these were mandatory via auto-advance when standalone). Number and
// multi stay optional (they have sensible defaults: null / none).
function groupComplete(step) {
  return (step.items || []).every((it) => {
    if (it.kind === "single") { const v = state.answers[it.key]; return v !== undefined && v !== null && v !== ""; }
    if (it.kind === "scale") return typeof state.answers[it.key] === "number";
    if (it.kind === "number" && it.required) return typeof state.answers[it.key] === "number" && !Number.isNaN(state.answers[it.key]);
    return true;
  });
}
const wordsFor = (map) => map[getLang()] || map.en || [];
const cats = () => wordsFor(state.catsByLang);

// Five inputs, each labelled with its category cue — used for both cued-recall steps.
function cuedFields(kind, values) {
  return cats()
    .map((c, i) => `<label class="fld"><span class="fld__l">${esc(c)}</span><input class="bigInput" data-${kind}="${i}" value="${esc(values[i] || "")}" autocomplete="off" /></label>`)
    .join("");
}

let fluencyTimer = null;
function stopFluencyTimer() {
  if (fluencyTimer) {
    clearInterval(fluencyTimer);
    fluencyTimer = null;
  }
}

let speedTimer = null;
function stopSpeedTimer() {
  if (speedTimer) {
    clearInterval(speedTimer);
    speedTimer = null;
  }
}

// Trail Making has no countdown (it ends when the targets are tapped), but since Continue is disabled during
// a timed task, a patient who cannot finish would be stuck — so a generous safety cap auto-advances it. This
// is a UX safeguard only; the ENGINE still scores from whatever taps were captured (partial-attempt aware).
const TRAIL_CAP_SECONDS = 120;
let trailTimer = null;
function stopTrailTimer() {
  if (trailTimer) {
    clearTimeout(trailTimer);
    trailTimer = null;
  }
}
function startTrailCap() {
  stopTrailTimer();
  trailTimer = setTimeout(() => {
    if (!state.trailDone) { state.trailDone = true; commitTrail(); render(); }
  }, TRAIL_CAP_SECONDS * 1000);
}

function nextLabel(step) {
  if (step.kind === "fwtEncode") return t("gotThem");
  if (state.i === STEPS.length - 1) return t("submit"); // the last step submits
  return t("continue");
}

// The memory + timed tasks are forward-only for VALIDITY: you must not be able to go back and re-study
// the encoded words, or re-enter/redo a timed task. So Back is blocked on a task step (can't leave one
// backward) and when the previous step is a task (can't step back INTO one — e.g. across the encode->delay
// boundary). The plain questionnaire questions before/after remain freely correctable.
const TASK_KINDS = new Set(["fwtEncode", "fwtImmediate", "fwtFree", "fwtCued", "fwtRecognition", "fluency", "speed", "trail", "clock", "naming"]);
function canGoBack() {
  if (state.i <= 0) return false;
  if (TASK_KINDS.has(STEPS[state.i].kind)) return false;
  const prev = STEPS[state.i - 1];
  return !(prev && TASK_KINDS.has(prev.kind));
}

// Response-latency capture (Priority 3): note when a recall/recognition task is first SHOWN and when the
// first response arrives, so captureCurrent can store time-on-task + time-to-first-response.
const TIMED_STEPS = new Set(["fwtImmediate", "fwtFree", "fwtCued", "fwtRecognition"]);
const LAT_KEY = { fwtImmediate: "immediate", fwtFree: "free", fwtCued: "cued", fwtRecognition: "recognition" };
function markShown(kind) { if (TIMED_STEPS.has(kind) && !state.timing[kind]) state.timing[kind] = { shownAt: Date.now(), firstAt: 0 }; }
function markFirstResponse(kind) { const tk = state.timing[kind]; if (tk && !tk.firstAt) tk.firstAt = Date.now(); }

function render() {
  const step = STEPS[state.i];
  markShown(step.kind); // start the latency clock the first time this recall/recognition task is shown
  const body = $("stepBody");
  if (step.kind !== "fluency") stopFluencyTimer();
  if (step.kind !== "speed") stopSpeedTimer();
  if (step.kind !== "trail") stopTrailTimer();
  const flowLen = state.stage === 2 ? STEPS.length : stage2Start();
  $("bar").style.width = `${Math.round((state.i / flowLen) * 100)}%`;
  // Plain "Step X of Y" throughout — a concrete count is far less anxiety-provoking than a vague "just a
  // few more" for this population, and it stays consistent with the bar. Y updates LIVE if the fuller
  // battery (stage 2) is added after the stage-1 gate; most people rule out and finish within stage 1.
  const sl = $("stepLabel");
  if (sl) sl.textContent = t("stepOf", { n: state.i + 1, total: flowLen });
  updateListenBtn(); // keep the read-aloud button visible/labeled for the current step
  $("backBtn").hidden = !canGoBack();
  $("backBtn").textContent = t("back");
  $("nextBtn").textContent = nextLabel(step);
  $("nextBtn").disabled = false;

  if (step.kind === "consent") {
    const c = state.consentCopy && state.consentCopy.byLang ? state.consentCopy.byLang[getLang()] || state.consentCopy.byLang.en : null;
    if (!c) { body.innerHTML = `<p class="lead">${esc(t("introLead"))}</p>`; $("nextBtn").disabled = false; return; }
    // Plain-language summary up top (Priority 5); the full legal detail is KEPT but moved into an expander
    // so the screen isn't a wall of text. Audio opt-in only when offered AND the browser can record.
    const summaryLines = Array.isArray(c.summary) ? c.summary.filter(Boolean) : [];
    const checkboxes = `<label class="consent"><input type="checkbox" data-consent="required" ${state.consent.accepted ? "checked" : ""} /> <span>${esc(c.requiredLabel)}</span></label>
      <label class="consent consent--opt"><input type="checkbox" data-consent="secondary" ${state.consent.secondaryUse ? "checked" : ""} /> <span>${esc(c.secondaryLabel)}</span></label>`
      + (c.audioLabel && canRecordAudio() ? `<label class="consent consent--opt"><input type="checkbox" data-consent="audio" ${state.consent.audioRecording ? "checked" : ""} /> <span>${esc(c.audioLabel)}</span></label>` : "");
    body.innerHTML = summaryLines.length
      ? `<h1 class="h1">${esc(c.title)}</h1>
        <ul class="csummary">${summaryLines.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>
        <details class="legal">
          <summary class="legal__toggle">${esc(t("consentDetails"))}</summary>
          <div class="legal__body">
            <p class="muted">${esc(c.intro)}</p>
            <p class="muted">${esc(c.purpose)}</p>
            <p class="muted small">${esc(c.dataUse)}</p>
            <p class="muted small">${esc(c.rights)}</p>
          </div>
        </details>
        ${checkboxes}`
      : `<h1 class="h1">${esc(c.title)}</h1>
        <p class="lead">${esc(c.intro)}</p>
        <p class="muted">${esc(c.purpose)}</p>
        <p class="muted small">${esc(c.dataUse)}</p>
        <p class="muted small">${esc(c.rights)}</p>
        ${checkboxes}`;
    $("nextBtn").disabled = !state.consent.accepted;
    return;
  }
  if (step.kind === "stage2intro") {
    body.innerHTML = `
      <div class="center">
        <h1 class="h1">${esc(t("stage2Title"))}</h1>
        <p class="lead">${esc(t("stage2Lead"))}</p>
      </div>`;
    return;
  }
  if (step.kind === "fwtEncode") {
    const w = wordsFor(state.wordsByLang);
    const c = cats();
    body.innerHTML = `
      <h1 class="h1">${esc(t("fwtEncodeTitle"))}</h1>
      <p class="lead">${esc(t("fwtEncodeLead"))}</p>
      <div class="pairs">${w.map((word, i) => `<div class="pair"><span class="pair__w">${esc(word)}</span><span class="pair__c">${esc(c[i] || "")}</span></div>`).join("")}</div>
      <p class="muted small">${esc(t("fwtEncodeHint"))}</p>`;
    return;
  }
  if (step.kind === "fwtImmediate") {
    body.innerHTML = head(step) + `<p class="lead">${esc(t("fwtImmediateLead"))}</p>${voicePromptHtml()}<div class="recall">${cuedFields("immediate", state.answers.immediateCued)}</div>`;
    return;
  }
  if (step.kind === "single") {
    const cur = state.answers[step.key];
    body.innerHTML = head(step) + `<div class="opts" role="radiogroup" aria-label="${esc(t(step.titleKey))}">${step.options
      .map((o) => `<button type="button" role="radio" aria-checked="${cur === o.v}" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${esc(o.v)}">${esc(t(o.k))}</button>`)
      .join("")}</div>`;
    return;
  }
  if (step.kind === "scale") {
    const cur = state.answers[step.key];
    body.innerHTML = head(step) + `<div class="opts" role="radiogroup" aria-label="${esc(t(step.titleKey))}">${SCALE
      .map((o) => `<button type="button" role="radio" aria-checked="${cur === o.v}" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${o.v}">${esc(t(o.k))}</button>`)
      .join("")}</div>`;
    return;
  }
  if (step.kind === "multi") {
    const cur = state.answers[step.key] || [];
    body.innerHTML = head(step) + `<div class="opts" role="group" aria-label="${esc(t(step.titleKey))}">${step.options
      .map((o) => `<button type="button" aria-pressed="${cur.includes(o.v)}" class="opt ${cur.includes(o.v) ? "opt--on" : ""}" data-toggle="${esc(o.v)}">${esc(t(o.k))}</button>`)
      .join("")}</div><button type="button" aria-pressed="${cur.length === 0}" class="opt opt--none ${cur.length === 0 ? "opt--on" : ""}" data-none="1">${esc(t("none"))}</button>`;
    return;
  }
  if (step.kind === "number") {
    body.innerHTML = head(step) + `<input id="numInput" class="bigInput" type="number" inputmode="numeric" min="${step.min}" max="${step.max}" value="${esc(state.answers[step.key] ?? "")}" />`;
    return;
  }
  if (step.kind === "group") {
    body.innerHTML = head(step) + step.items.map(groupItemHtml).join("");
    $("nextBtn").disabled = !groupComplete(step); // can't continue until the required sub-answers are given
    return;
  }
  if (step.kind === "fluency") {
    renderFluency(body);
    return;
  }
  if (step.kind === "speed") {
    renderSpeed(body);
    return;
  }
  if (step.kind === "trail") {
    renderTrail(body);
    return;
  }
  if (step.kind === "naming") {
    renderNaming(body);
    return;
  }
  if (step.kind === "fwtFree") {
    if (!state.freeRecallStart) state.freeRecallStart = Date.now(); // start the lookup-timing clock
    // Free recall is order-INDEPENDENT, so a single "say them all" box is far better for voice than five
    // boxes you'd have to tap between (and it naturally captures extra words = intrusions, for Priority 2).
    // Scoring is unchanged: it already consumes an array of words and matches them against the targets.
    const cur = (state.answers.freeRecall || []).filter(Boolean).join(", ");
    body.innerHTML = head(step) + `<p class="lead">${esc(t("fwtFreeLead"))}</p>
      ${voicePromptHtml()}
      <textarea id="freeBox" class="bigArea" aria-label="${esc(t("fwtFreeTitle"))}" placeholder="${esc(t("fwtFreePlaceholder"))}" autocomplete="off">${esc(cur)}</textarea>
      <p class="muted small">${esc(t("fwtFreeHint"))}</p>`;
    const box = $("freeBox");
    if (box) box.addEventListener("input", () => { state.answers.freeRecall = parseFluency(box.value); markFirstResponse("fwtFree"); });
    return;
  }
  if (step.kind === "fwtCued") {
    body.innerHTML = head(step) + `<p class="lead">${esc(t("fwtCuedLead"))}</p>${voicePromptHtml()}<div class="recall">${cuedFields("cued", state.answers.delayedCued)}</div><p class="muted small">${esc(t("fwtCuedHint"))}</p>`;
    return;
  }
  if (step.kind === "fwtRecognition") {
    const opts = wordsFor(state.recognitionByLang);
    const sel = new Set(state.answers.recognition || []);
    body.innerHTML = head(step) + `<p class="lead">${esc(t("recognitionLead"))}</p>
      <div class="opts opts--wrap" role="group" aria-label="${esc(t("recognitionTitle"))}">${opts
        .map((w) => `<button type="button" aria-pressed="${sel.has(w)}" class="opt opt--chip ${sel.has(w) ? "opt--on" : ""}" data-recog="${esc(w)}">${esc(w)}</button>`)
        .join("")}</div>
      <p class="muted small" aria-live="polite">${esc(t("recognitionCount", { n: sel.size }))}</p>
      <p class="muted small">${esc(t("recognitionHint"))}</p>`;
    return;
  }
  if (step.kind === "clock") {
    // The target time varies per screening (anti-practice); the server sends it in the spec. Shown in
    // 24-hour (military) time, zero-padded.
    const ct = state.clockSpec && typeof state.clockSpec.h === "number" ? state.clockSpec : { h: 11, m: 10 };
    const clockTimeStr = `${String(ct.h).padStart(2, "0")}:${String(ct.m).padStart(2, "0")}`;
    body.innerHTML = head(step) + `<p class="lead">${esc(t("clockLead", { time: clockTimeStr }))}</p>
      <div class="clockwrap"><canvas id="clockCanvas" class="clockcanvas" width="300" height="300" role="img" aria-label="${esc(t("clockTitle"))}"></canvas></div>
      <button type="button" id="clockClear" class="opt opt--none">${esc(t("clockClear"))}</button>
      <p class="muted small">${esc(t("clockHint"))}</p>`;
    setupClock($("clockCanvas"));
    return;
  }
}

// ---- Clock-drawing task (canvas + stroke-level capture) ----
function setupClock(canvas) {
  if (!canvas) return;
  const ctx = canvas.getContext("2d");
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = "#0f172a";
  // Restore any previously-drawn strokes (resume / Back-then-forward within the session).
  const existing = state.answers.clock && Array.isArray(state.answers.clock.strokes) ? state.answers.clock.strokes : [];
  clockState = { strokes: existing.map((s) => s.slice()), drawing: false, cur: null, t0: null };
  redrawClock(ctx);

  const point = (e) => {
    const r = canvas.getBoundingClientRect();
    return {
      x: Math.round((e.clientX - r.left) * (canvas.width / r.width)),
      y: Math.round((e.clientY - r.top) * (canvas.height / r.height)),
    };
  };
  const stamp = () => {
    if (clockState.t0 == null) clockState.t0 = performance.now();
    return Math.round(performance.now() - clockState.t0);
  };
  canvas.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    clockState.drawing = true;
    const p = point(e);
    clockState.cur = [{ ...p, t: stamp() }];
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!clockState.drawing) return;
    const p = point(e);
    clockState.cur.push({ ...p, t: stamp() });
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
  });
  const endStroke = () => {
    if (!clockState.drawing) return;
    clockState.drawing = false;
    if (clockState.cur && clockState.cur.length) clockState.strokes.push(clockState.cur);
    clockState.cur = null;
    captureClock();
  };
  canvas.addEventListener("pointerup", endStroke);
  canvas.addEventListener("pointercancel", endStroke);
  canvas.addEventListener("pointerleave", endStroke);

  const clearBtn = $("clockClear");
  if (clearBtn) {
    clearBtn.addEventListener("click", () => {
      clockState.strokes = [];
      clockState.cur = null;
      state.answers.clock = undefined;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      saveProgress();
    });
  }
}
function redrawClock(ctx) {
  ctx.clearRect(0, 0, 300, 300);
  for (const s of clockState.strokes) {
    if (!s.length) continue;
    ctx.beginPath();
    ctx.moveTo(s[0].x, s[0].y);
    for (let i = 1; i < s.length; i++) ctx.lineTo(s[i].x, s[i].y);
    ctx.stroke();
  }
}
function captureClock() {
  const canvas = $("clockCanvas");
  if (!clockState.strokes.length) { state.answers.clock = undefined; saveProgress(); return; }
  state.answers.clock = {
    strokes: clockState.strokes,
    width: canvas ? canvas.width : 300,
    height: canvas ? canvas.height : 300,
    elapsedMs: clockState.t0 == null ? 0 : Math.round(performance.now() - clockState.t0),
  };
  saveProgress();
}

// ---- Trail Making Test (executive / set-shifting): tap 1->2->... (A), then 1->A->2->B->... (B). The
// client captures the RAW tap sequence (id + timestamp); the ENGINE validates order + times it. ----
let trailState = { round: "a", aTaps: [], bTaps: [], t0: null };
function trailReached(taps, order) {
  let e = 0;
  for (const tp of taps) if (e < order.length && tp && tp.id === order[e]) e++;
  return e;
}
function commitTrail() {
  const last = (arr) => (arr.length ? arr[arr.length - 1].t : 0);
  state.answers.trail = {
    a: { taps: trailState.aTaps, elapsedMs: last(trailState.aTaps) },
    b: { taps: trailState.bTaps, elapsedMs: last(trailState.bTaps) },
  };
  saveProgress();
}
function renderTrail(body) {
  const spec = state.trailSpec;
  if (!spec || !spec.a || !spec.b) {
    body.innerHTML = `<h1 class="h1">${esc(t("trailTitle"))}</h1><p class="lead">${esc(t("trailUnavailable"))}</p>`;
    return;
  }
  // Restore captured taps (resume / Back-then-forward) so the board reflects prior progress.
  if (state.answers.trail) {
    if (state.answers.trail.a && Array.isArray(state.answers.trail.a.taps)) trailState.aTaps = state.answers.trail.a.taps;
    if (state.answers.trail.b && Array.isArray(state.answers.trail.b.taps)) trailState.bTaps = state.answers.trail.b.taps;
  }
  const aDone = trailReached(trailState.aTaps, spec.a.order) >= spec.a.order.length;
  const bDone = trailReached(trailState.bTaps, spec.b.order) >= spec.b.order.length;
  if (aDone && bDone) state.trailDone = true;
  $("nextBtn").disabled = !state.trailDone; // no skipping a timed task
  if (state.trailDone) {
    stopTrailTimer();
    body.innerHTML = `<h1 class="h1">${esc(t("trailTitle"))}</h1><p class="lead">${esc(t("trailDoneMsg"))}</p>`;
    return;
  }
  if (!state.trailStarted) {
    renderTaskReady(body, "trailTitle", "trailLeadA", () => { state.trailStarted = true; startTrailCap(); render(); });
    return;
  }
  trailState.round = aDone ? "b" : "a";
  const round = trailState.round;
  const rspec = spec[round];
  const order = rspec.order;
  const reached = trailReached(round === "a" ? trailState.aTaps : trailState.bTaps, order);
  const nodes = rspec.targets
    .map((tg) => {
      const idx = order.indexOf(tg.id);
      // Mark completed nodes, and give ONLY the very first node a "start here" ring (before any tap).
      // We deliberately do NOT highlight the next-expected node as you go: finding the next number is the
      // executive/visual-search demand the Trail Making Test measures — highlighting it would erase it.
      const cls = idx < reached ? " trailnode--done" : reached === 0 && idx === 0 ? " trailnode--next" : "";
      // Percentage positions (not px) so the board scales to any phone/tablet width without clipping.
      return `<button type="button" class="trailnode${cls}" data-trail="${esc(tg.id)}" style="left:${((tg.x / spec.width) * 100).toFixed(2)}%;top:${((tg.y / spec.height) * 100).toFixed(2)}%">${esc(tg.id)}</button>`;
    })
    .join("");
  body.innerHTML = `<h1 class="h1">${esc(t("trailTitle"))}</h1>
    <p class="lead">${esc(round === "a" ? t("trailLeadA") : t("trailLeadB"))}</p>
    <div class="trailboard" style="width:min(${spec.width}px, 100%);aspect-ratio:${spec.width} / ${spec.height}" role="group" aria-label="${esc(t("trailTitle"))}">${nodes}</div>
    <p class="muted small" aria-live="polite">${esc(t("trailProgress", { n: reached, total: order.length }))}</p>`;
}
function handleTrailTap(id) {
  const spec = state.trailSpec;
  if (!spec) return;
  const round = trailState.round;
  const order = spec[round].order;
  const taps = round === "a" ? trailState.aTaps : trailState.bTaps;
  if (trailState.t0 == null) trailState.t0 = performance.now();
  taps.push({ id, t: Math.round(performance.now() - trailState.t0) });
  commitTrail();
  if (trailReached(taps, order) >= order.length) {
    if (round === "a") { trailState.round = "b"; trailState.t0 = null; } // fresh timer for TMT-B
    else state.trailDone = true;
  }
  render();
}

// ---- Voice input (Web Speech API): a small OPTIONAL mic that dictates into whatever text field has the
// cursor (like phone dictation). Feature-detected; TYPING is always the fallback, and the ENGINE scores
// the resulting TEXT unchanged, so voice never touches the calculation. Best on Chrome/Android; the
// button simply doesn't appear where recognition is unsupported. Needs https (Railway) + mic permission. ----
const SpeechRec = (typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null;
const VOICE_LANG = { en: "en-US", es: "es-ES", fr: "fr-FR", de: "de-DE" };
// Edge EXPOSES webkitSpeechRecognition (it's Chromium) but its speech backend returns "network" — it's
// broken by design. So treat Edge as "no live speech" and jump straight to record-and-transcribe (Whisper),
// instead of making the user wait ~3s for it to fail. Matches Edg / Edge / EdgA / EdgiOS.
const IS_EDGE = typeof navigator !== "undefined" && /\bedg/i.test(navigator.userAgent || "");
const voiceSupported = () => !!SpeechRec && !IS_EDGE;
const isTextField = (el) => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !["checkbox", "radio", "button"].includes(el.type)));
let lastField = null; // last text field focused, so the mic can target it even after the button is tapped
let activeRec = null;
let voiceActive = false;
let voiceUnavailable = false; // set once the browser's speech service fails (e.g. Edge returns "network")
// The field to dictate into: the focused text field, else the last one focused (if still on screen),
// else the first text field on the current step — so recognized speech always lands somewhere valid
// even if starting the mic blurred the input.
function activeField() {
  if (isTextField(document.activeElement)) return document.activeElement;
  if (lastField && document.body.contains(lastField)) return lastField;
  const body = $("stepBody");
  return body ? body.querySelector("textarea, input:not([type=checkbox]):not([type=radio])") : null;
}

function stopVoice() {
  voiceActive = false;
  if (activeRec) { const r = activeRec; activeRec = null; try { r.onend = null; r.stop(); } catch { /* ignore */ } }
  document.querySelectorAll(".micbtn--on").forEach((b) => b.classList.remove("micbtn--on"));
  voiceVizStop(); // stop the timer/visualizer (no-op when the small inline mic is in use)
  stopAndUploadAudio(); // end the parallel recording (if any) and upload it (no-op when none)
}
// The browser's speech service failed (Edge's online recognizer commonly returns "network"; or the mic
// is blocked). Stop, don't loop, and swap the mic for a "please type" hint — voice is a best-effort assist.
function voiceFailed() {
  voiceUnavailable = true;
  stopVoice();
  // Prefer switching to record-and-transcribe (Whisper) over forcing typing, when the browser can record.
  // Skip the fluency step — a re-render would reset its countdown — and there just show the type hint.
  const step = STEPS[state.i];
  if (canRecordAudio() && step && step.kind !== "fluency") { render(); return; }
  document.querySelectorAll(".microw").forEach((w) => {
    const b = w.querySelector(".micbtn");
    if (b) { b.disabled = true; b.classList.remove("micbtn--on"); }
    if (!w.querySelector(".michint")) {
      const h = document.createElement("span");
      h.className = "michint";
      h.textContent = t("voiceUnavailable");
      w.appendChild(h);
    }
  });
  // Don't leave the "tap the mic / or type" prompt contradicting the "please type" hint.
  document.querySelectorAll(".voicelead__txt, .voicelead__or").forEach((el) => { el.style.display = "none"; });
}
// Insert recognized text at the field's cursor (dictation-style), space-padded; then fire `input` so any
// listener (the fluency counter) + the captured state stay in sync.
function insertAtCursor(field, text) {
  if (!field || !text) return;
  const val = field.value || "";
  const start = typeof field.selectionStart === "number" ? field.selectionStart : val.length;
  const end = typeof field.selectionEnd === "number" ? field.selectionEnd : val.length;
  const before = val.slice(0, start);
  const piece = (before && !/\s$/.test(before) ? " " : "") + text;
  field.value = before + piece + val.slice(end);
  const caret = start + piece.length;
  try { field.setSelectionRange(caret, caret); } catch { /* not all inputs support selection */ }
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
// The per-category recall boxes (immediate + cued) — a fixed row of one-word inputs.
const isRecallBoxEl = (el) => !!el && (el.hasAttribute("data-immediate") || el.hasAttribute("data-cued"));
function recallBoxes(sel) {
  const body = $("stepBody");
  return body
    ? Array.from(body.querySelectorAll(`[data-${sel}]`)).sort((a, b) => Number(a.getAttribute(`data-${sel}`)) - Number(b.getAttribute(`data-${sel}`)))
    : [];
}
function firstEmptyRecallBox() {
  for (const sel of ["immediate", "cued"]) {
    const boxes = recallBoxes(sel);
    if (boxes.length) return boxes.find((b) => !b.value.trim()) || boxes[0];
  }
  return null;
}
/** Voice for the category boxes: REPLACE the active box with the spoken word, then advance focus to the
 *  next box so the next word fills the next box; stop once the last box is filled. */
function fillRecallBoxes(sel, activeField, words) {
  const boxes = recallBoxes(sel);
  let idx = boxes.indexOf(activeField);
  if (idx < 0) idx = 0;
  for (const w of words) {
    if (idx >= boxes.length) break;
    boxes[idx].value = w; // replace, so re-recording into a filled box overwrites it
    boxes[idx].dispatchEvent(new Event("input", { bubbles: true }));
    idx++;
  }
  if (idx < boxes.length) { boxes[idx].focus(); lastField = boxes[idx]; }
  else stopVoice(); // last box filled -> auto-stop
}
// Format recognized speech for the target field: drop the trailing period/punctuation the recognizer adds.
// Word-list boxes (fluency + free recall) collect a comma-separated stream; the per-category recall boxes
// take one word and advance; anything else inserts at the cursor.
function insertVoiceText(field, raw) {
  if (!field) return;
  const cleaned = String(raw).trim().replace(/[.,;:!?\s]+$/g, "").trim();
  if (!cleaned) return;
  const recallSel = field.hasAttribute("data-immediate") ? "immediate" : field.hasAttribute("data-cued") ? "cued" : null;
  if (field.id === "fluencyBox" || field.id === "freeBox") {
    const items = cleaned.split(/[\s,]+/).filter(Boolean);
    if (items.length) insertAtCursor(field, items.join(", ") + ", ");
  } else if (recallSel) {
    fillRecallBoxes(recallSel, field, cleaned.split(/\s+/).filter(Boolean));
  } else {
    insertAtCursor(field, cleaned);
  }
}
function startVoice() {
  if (!SpeechRec) return false;
  stopVoice();
  const rec = new SpeechRec();
  rec.lang = VOICE_LANG[getLang()] || "en-US";
  rec.continuous = true;
  rec.interimResults = true; // more reliable on Chromium/Edge
  rec.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) insertVoiceText(activeField(), String((r[0] && r[0].transcript) || ""));
    }
  };
  rec.onerror = (ev) => {
    const err = ev && ev.error;
    // no-speech / aborted are transient (a pause) -> let onend restart so a silence doesn't end things.
    // Everything else is fatal here: permission denied, no mic, or the speech SERVICE is unreachable
    // (Edge's online recognizer commonly returns "network"). Stop + mark unavailable so we don't loop.
    if (err && err !== "no-speech" && err !== "aborted") voiceFailed();
  };
  rec.onend = () => {
    if (!voiceActive || activeRec !== rec || voiceUnavailable) return;
    // Small delay before restart: an immediate rec.start() in onend races the teardown on some browsers.
    setTimeout(() => { if (voiceActive && activeRec === rec && !voiceUnavailable) { try { rec.start(); } catch { /* stay on */ } } }, 200);
  };
  activeRec = rec;
  voiceActive = true;
  try {
    rec.start();
    startAudioCapture(currentTaskLabel()); // consented, best-effort parallel audio recording for this task
    return true;
  } catch { stopVoice(); return false; }
}
// One small round mic icon (only where speech is supported).
const voiceBtnHtml = () =>
  !voiceSupported()
    ? ""
    : voiceUnavailable
      ? `<div class="microw"><span class="michint">${esc(t("voiceUnavailable"))}</span></div>`
      : `<div class="microw"><button type="button" class="micbtn" data-voice aria-label="${esc(t("voiceSpeak"))}" title="${esc(t("voiceSpeak"))}"><svg viewBox="0 0 24 24" class="micbtn__ico" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0"/><path d="M12 17v4"/></svg></button></div>`;

// PROMINENT voice-first control (Priority 1). Three modes so voice works ACROSS browsers, not just Chrome:
//   "speech"  — live Web Speech dictation (Chrome, iOS Safari): words appear as you talk.
//   "record"  — record-and-transcribe (Edge, Firefox — where Web Speech is broken): tap to record, tap
//               again, and the clip is transcribed by our OWN self-hosted Whisper -> text.
//   "none"    — no mic at all -> just type.
// The typed input below always stays usable, and any failure degrades to typing.
const MIC_SVG = `<svg viewBox="0 0 24 24" class="micbtn__ico" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M6 11a6 6 0 0 0 12 0"/><path d="M12 17v4"/></svg>`;
// AIVoiceInput look: the button holds BOTH the mic glyph and a spinning square; CSS shows the square only
// while `.micbtn--on`, so the existing recording-state class toggles drive the swap with no extra JS. The
// timer + visualizer are cosmetic — they read elapsed time, never the transcript the engine scores.
const VOICE_BARS = 48;
const micButtonInner = () => `${MIC_SVG}<span class="micbtn__spin" aria-hidden="true"></span>`;
const voiceBarsHtml = () => `<div class="voicebars" id="voiceBars" aria-hidden="true">${"<i></i>".repeat(VOICE_BARS)}</div>`;
function voiceMode() {
  if (voiceSupported() && !voiceUnavailable) return "speech";
  if (canRecordAudio() && !recordUnavailable) return "record";
  return "none";
}
function rtStatusText() {
  return rtState === "recording" ? t("voiceRecording") : rtState === "transcribing" ? t("voiceTranscribing") : t("voiceRecordHint");
}
function voicePromptHtml() {
  const mode = voiceMode();
  if (mode === "none") return `<p class="voicetype">${esc(t("voiceTypeHint"))}</p>`;
  if (mode === "record") {
    return `<div class="voicelead${rtState === "recording" ? " is-on" : ""}">
      <div class="microw"><button type="button" class="micbtn micbtn--lg${rtState === "recording" ? " micbtn--on" : ""}" data-record aria-label="${esc(t("voiceRecord"))}" ${rtState === "transcribing" ? "disabled" : ""}>${micButtonInner()}</button></div>
      <span class="voicetime" id="voiceTime">00:00</span>
      ${voiceBarsHtml()}
      <span class="voicelead__txt" id="rtStatus">${esc(rtStatusText())}</span>
      <span class="voicelead__or">${esc(t("voiceOrType"))}</span>
    </div>`;
  }
  return `<div class="voicelead">
    <div class="microw"><button type="button" class="micbtn micbtn--lg" data-voice aria-label="${esc(t("voiceSpeak"))}" title="${esc(t("voiceSpeak"))}">${micButtonInner()}</button></div>
    <span class="voicetime" id="voiceTime">00:00</span>
    ${voiceBarsHtml()}
    <span class="voicelead__txt">${esc(t("voicePrimary"))}</span>
    <span class="voicelead__or">${esc(t("voiceOrType"))}</span>
  </div>`;
}
// Timer + visualizer controller (cosmetic). Bound to whichever .voicelead is on screen; started/stopped at
// the SAME transitions that toggle .micbtn--on, so speech-dictation and record-and-transcribe both drive it.
let voiceTimerId = null, voiceVizId = null, voiceSeconds = 0;
const fmtVoiceTime = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
const reduceMotion = () => !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
function voiceVizStart() {
  const lead = $("stepBody") && $("stepBody").querySelector(".voicelead");
  if (!lead) return; // small inline mic (no voicelead) — nothing to animate
  lead.classList.add("is-on");
  const timeEl = lead.querySelector("#voiceTime");
  const bars = Array.from(lead.querySelectorAll(".voicebars i"));
  voiceSeconds = 0;
  if (timeEl) timeEl.textContent = fmtVoiceTime(0);
  clearInterval(voiceTimerId); clearInterval(voiceVizId);
  voiceTimerId = setInterval(() => { voiceSeconds++; if (timeEl) timeEl.textContent = fmtVoiceTime(voiceSeconds); }, 1000);
  if (!reduceMotion() && bars.length) {
    const rand = () => bars.forEach((b) => { b.style.height = (4 + Math.random() * 16).toFixed(1) + "px"; });
    rand();
    voiceVizId = setInterval(rand, 420);
  }
}
function voiceVizStop() {
  clearInterval(voiceTimerId); clearInterval(voiceVizId); voiceTimerId = voiceVizId = null;
  const lead = $("stepBody") && $("stepBody").querySelector(".voicelead");
  if (!lead) return;
  lead.classList.remove("is-on");
  const timeEl = lead.querySelector("#voiceTime");
  if (timeEl) timeEl.textContent = fmtVoiceTime(0);
  lead.querySelectorAll(".voicebars i").forEach((b) => { b.style.height = ""; });
}

// ---- Consented audio capture (Priority 1). Records the patient's SPEECH during the spoken tasks and
// uploads it for future speech analysis (we do NOT analyze it now). Gated on the explicit audio opt-in.
// Web Speech API doesn't expose the audio, so we run a PARALLEL MediaRecorder — strictly best-effort: any
// failure (mic denied, unsupported, contention with the recognizer) is swallowed and never affects the
// transcript that actually feeds the deterministic scorer. Audio is health data behind the firewall. ----
const canRecordAudio = () =>
  typeof window !== "undefined" && typeof window.MediaRecorder !== "undefined" && !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
let audioRec = null, audioStream = null, audioChunks = [], audioTask = null, audioWanted = false;
// Record-and-transcribe fallback state (the "record" voice mode for Edge/Firefox).
let rtRec = null, rtStream = null, rtChunks = [], rtState = "idle", recordUnavailable = false;
const TASK_AUDIO_LABEL = { fwtFree: "free_recall", fwtCued: "cued_recall", fwtImmediate: "immediate_recall", fluency: "fluency", naming: "naming" };
const currentTaskLabel = () => TASK_AUDIO_LABEL[(STEPS[state.i] && STEPS[state.i].kind) || ""] || null;
function releaseAudio() {
  if (audioStream) { try { audioStream.getTracks().forEach((tr) => tr.stop()); } catch { /* ignore */ } audioStream = null; }
  audioRec = null;
}
function startAudioCapture(task) {
  if (audioWanted || !task || !canRecordAudio() || !state.consent.audioRecording) return;
  audioWanted = true; audioTask = task; audioChunks = [];
  navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
    if (!audioWanted) { stream.getTracks().forEach((tr) => tr.stop()); return; } // stopped before the mic opened
    audioStream = stream;
    try {
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data && e.data.size) audioChunks.push(e.data); };
      rec.onstop = uploadAudio;
      audioRec = rec;
      rec.start();
    } catch { audioWanted = false; releaseAudio(); }
  }).catch(() => { audioWanted = false; }); // mic denied / in use -> silently skip; transcript still works
}
function stopAndUploadAudio() {
  if (!audioWanted) return;
  audioWanted = false;
  if (audioRec && audioRec.state !== "inactive") { try { audioRec.stop(); return; } catch { /* fall through to manual upload */ } }
  releaseAudio();
  uploadAudio();
}
function uploadAudio() {
  const chunks = audioChunks, task = audioTask;
  audioChunks = []; audioTask = null;
  releaseAudio();
  if (!chunks.length || !task || !token) return;
  const blob = new Blob(chunks, { type: (chunks[0] && chunks[0].type) || "audio/webm" });
  if (blob.size < 800) return; // ignore an essentially-empty clip
  // Best-effort, fire-and-forget: a failed upload must never affect the screening result.
  try {
    fetch(`/screening/${encodeURIComponent(token)}/audio?task=${encodeURIComponent(task)}`, {
      method: "POST", headers: { "content-type": blob.type }, body: blob,
    }).catch(() => {});
  } catch { /* ignore */ }
}

// ---- Record-and-transcribe (the cross-browser voice fallback). Where Web Speech is broken (Edge) or
// absent (Firefox), the patient taps to record, taps again, and the clip is transcribed by our OWN
// self-hosted Whisper -> text into the field. The transcript feeds the SAME deterministic scorer as
// typing, so it's just an input method. Best-effort: any failure drops back to typing. ----
function releaseRt() {
  stopSilenceDetector();
  if (rtStream) { try { rtStream.getTracks().forEach((tr) => tr.stop()); } catch { /* ignore */ } rtStream = null; }
  rtRec = null;
}
// ---- Auto-stop on silence (for the record fallback only). Edge/Firefox have no live dictation, so we
// record a whole clip and transcribe it — meaning nothing appears until the recording ends. Instead of
// making the patient tap "stop", we watch the mic level and end the clip automatically after a pause, so
// they can just say the word(s) and have the boxes fill. Chrome's live path never uses this. Degrades
// gracefully: if Web Audio is missing or the room is too noisy to detect a pause, the manual stop button
// still works and a hard cap ends a runaway recording. Thresholds are PLACEHOLDERS — tune on real mics. ----
let silenceCtx = null, silenceTimer = null;
const SILENCE_RMS = 0.01;     // mic RMS below this counts as "quiet" (above a typical noise floor ~0.002-0.008)
const SPEECH_RMS = 0.02;      // must exceed this at least once = the patient actually spoke (arms the stop)
const SILENCE_HOLD_MS = 1800; // stop after this much continuous quiet, once they've spoken
const RECORD_MAX_MS = 20000;  // hard cap so a noisy room can't record forever
// Only the short, prompt category-recall steps auto-stop. Fluency (timed 60s) and free delayed recall are
// pause-heavy by design — auto-stopping on a thinking pause would truncate the task — so they keep manual stop.
function autoStopSilenceStep() {
  const k = STEPS[state.i] && STEPS[state.i].kind;
  return k === "fwtImmediate" || k === "fwtCued";
}
function startSilenceDetector(stream) {
  stopSilenceDetector();
  if (!autoStopSilenceStep()) return; // manual stop for pause-heavy tasks
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return; // no Web Audio -> manual stop only
  try {
    const ctx = new AC();
    if (ctx.resume) ctx.resume().catch(() => {}); // ensure it's running so the analyser updates
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
    src.connect(an); // analyser only — NOT connected to destination, so nothing plays back
    const buf = new Float32Array(an.fftSize);
    const startedAt = performance.now();
    let lastLoudAt = startedAt, spoke = false;
    silenceCtx = { ctx, src };
    silenceTimer = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      if (rms > SPEECH_RMS) spoke = true;
      if (rms > SILENCE_RMS) lastLoudAt = now;
      if ((spoke && now - lastLoudAt >= SILENCE_HOLD_MS) || now - startedAt >= RECORD_MAX_MS) {
        stopSilenceDetector();
        stopRecordTranscribe(); // same path as tapping "stop": ends the clip -> transcribe -> fill boxes
      }
    }, 120);
  } catch { stopSilenceDetector(); } // any Web Audio failure -> manual stop only
}
function stopSilenceDetector() {
  if (silenceTimer) { clearInterval(silenceTimer); silenceTimer = null; }
  if (silenceCtx) {
    try { silenceCtx.src.disconnect(); } catch { /* ignore */ }
    try { silenceCtx.ctx.close(); } catch { /* ignore */ }
    silenceCtx = null;
  }
}
function updateRecordUI() {
  const btn = $("stepBody") && $("stepBody").querySelector("[data-record]");
  if (btn) { btn.classList.toggle("micbtn--on", rtState === "recording"); btn.disabled = rtState === "transcribing"; }
  if (rtState === "recording") voiceVizStart(); else voiceVizStop(); // drive the timer/visualizer for record mode
  const status = $("rtStatus");
  if (status) status.textContent = rtStatusText();
}
function startRecordTranscribe() {
  if (rtState !== "idle" || !canRecordAudio()) return;
  navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
    if (rtState !== "idle") { stream.getTracks().forEach((tr) => tr.stop()); return; }
    rtStream = stream; rtChunks = [];
    try {
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data && e.data.size) rtChunks.push(e.data); };
      rec.onstop = () => void finishRecordTranscribe();
      rtRec = rec; rec.start();
      rtState = "recording";
      startSilenceDetector(stream); // end the clip automatically after a pause (record steps that opt in)
      updateRecordUI();
    } catch { releaseRt(); rtState = "idle"; updateRecordUI(); }
  }).catch(() => { recordUnavailable = true; rtState = "idle"; render(); }); // mic denied -> fall back to typing
}
function stopRecordTranscribe() {
  if (rtState !== "recording") return;
  if (rtRec && rtRec.state !== "inactive") { try { rtRec.stop(); } catch { void finishRecordTranscribe(); } }
  else void finishRecordTranscribe();
}
function cancelRecordTranscribe() {
  if (rtState === "idle") return;
  if (rtRec && rtRec.state !== "inactive") { try { rtRec.onstop = null; rtRec.stop(); } catch { /* ignore */ } }
  releaseRt();
  rtChunks = [];
  rtState = "idle";
}
async function finishRecordTranscribe() {
  const chunks = rtChunks; rtChunks = [];
  releaseRt();
  const field = activeField();
  rtState = "transcribing"; updateRecordUI();
  try {
    const blob = new Blob(chunks, { type: (chunks[0] && chunks[0].type) || "audio/webm" });
    if (blob.size >= 800 && token) {
      const store = state.consent.audioRecording ? "1" : "0"; // also keep the clip if the storage opt-in was given
      const url = `/screening/${encodeURIComponent(token)}/transcribe?task=${encodeURIComponent(currentTaskLabel() || "")}&lang=${encodeURIComponent(getLang())}&store=${store}`;
      const res = await fetch(url, { method: "POST", headers: { "content-type": blob.type }, body: blob });
      const j = res.ok ? await res.json().catch(() => ({})) : {};
      // Transcription service isn't reachable -> don't leave the patient recording into a void; switch
      // this browser to typing (the guaranteed fallback) and stop offering the record button.
      if (j && j.available === false) { recordUnavailable = true; rtState = "idle"; render(); return; }
      const text = j && typeof j.text === "string" ? j.text : "";
      if (text && field) insertVoiceText(field, text);
    }
  } catch { /* best-effort: fall back to typing */ }
  rtState = "idle"; updateRecordUI();
}

// ---- Read-aloud (Priority 6): text-to-speech for the current step's instructions + choices, for
// low-vision / low-literacy / cognitively-impaired users. Uses the browser's speechSynthesis, which is
// widely supported (Chrome, Edge, Safari, Firefox) — unlike speech RECOGNITION. Toggles play/stop; the
// button hides itself where TTS isn't available. Never touches scoring — it's a reading aid only. ----
const canReadAloud = () =>
  typeof window !== "undefined" && "speechSynthesis" in window && typeof window.SpeechSynthesisUtterance !== "undefined";
let readingAloud = false;
function collectReadable() {
  const body = $("stepBody");
  if (!body) return "";
  const parts = [];
  body.querySelectorAll("h1, .lead, .csummary li, .muted, .gitem__q, .fld__l, .opt, .pair, .consent > span").forEach((el) => {
    if (el.closest(".legal__body")) return; // skip the collapsed full-legal wall of text
    const txt = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (txt) parts.push(txt);
  });
  return parts.join(". ");
}
function updateListenBtn() {
  const btn = $("listenBtn");
  if (!btn) return;
  btn.hidden = !canReadAloud();
  btn.classList.toggle("listenbtn--on", readingAloud);
  const key = readingAloud ? "listenStop" : "listen";
  btn.setAttribute("aria-label", t(key));
  const lbl = $("listenLbl");
  if (lbl) lbl.textContent = t(key);
}
function stopReadAloud() {
  if (canReadAloud()) { try { window.speechSynthesis.cancel(); } catch { /* ignore */ } }
  readingAloud = false;
  updateListenBtn();
}
function readAloudToggle() {
  if (!canReadAloud()) return;
  if (readingAloud || window.speechSynthesis.speaking) { stopReadAloud(); return; }
  const text = collectReadable();
  if (!text) return;
  const u = new window.SpeechSynthesisUtterance(text);
  u.lang = VOICE_LANG[getLang()] || "en-US";
  u.rate = 0.95; // a touch slower, easier to follow
  u.onend = () => { readingAloud = false; updateListenBtn(); };
  u.onerror = () => { readingAloud = false; updateListenBtn(); };
  try {
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(u);
    readingAloud = true;
    updateListenBtn();
  } catch { readingAloud = false; updateListenBtn(); }
}

// A timed task's READY screen: the instructions + a "Begin" button. The timer/clock only starts when the
// patient taps Begin (onBegin), so reading time never counts against them. Continue stays disabled here.
function renderTaskReady(body, titleKey, leadKey, onBegin) {
  body.innerHTML = `<h1 class="h1">${esc(t(titleKey))}</h1>
    <p class="lead">${esc(t(leadKey))}</p>
    <div class="beginrow"><button type="button" class="beginbtn" id="beginBtn">${esc(t("beginTask"))}</button></div>`;
  const btn = $("beginBtn");
  btn.addEventListener("click", onBegin);
  btn.focus();
}

// ---- Timed category fluency ----
function renderFluency(body) {
  // A timed task cannot be skipped with Continue — it's enabled only once the task has finished.
  $("nextBtn").disabled = !state.fluencyDone;
  if (!state.fluencyDone && !state.fluencyStarted) {
    renderTaskReady(body, "fluencyTitle", "fluencyLead", () => { state.fluencyStarted = true; render(); });
    return;
  }
  if (state.fluencyDone) {
    const list = (state.answers.fluencyAnimals || []).join(", ") || "—";
    body.innerHTML = `<h1 class="h1">${esc(t("fluencyTitle"))}</h1>
      <p class="lead">${esc(t("fluencyOver"))}</p>
      <div class="fluencylist">${esc(list)}</div>
      <p class="muted small">${esc(t("fluencyCount", { n: (state.answers.fluencyAnimals || []).length }))}</p>`;
    return;
  }
  body.innerHTML = `<h1 class="h1">${esc(t("fluencyTitle"))}</h1>
    <p class="lead">${esc(t("fluencyLead"))}</p>
    <div class="timer" role="timer" aria-live="polite" aria-atomic="true"><span id="timerNum" class="timer__num">${FLUENCY_SECONDS}</span> <span class="timer__lbl">${esc(t("fluencySecondsLbl"))}</span></div>
    ${voicePromptHtml()}
    <textarea id="fluencyBox" class="bigArea" aria-label="${esc(t("fluencyTitle"))}" placeholder="${esc(t("fluencyPlaceholder"))}" autocomplete="off"></textarea>
    <p class="muted small" id="fluencyCount" aria-live="polite">${esc(t("fluencyCount", { n: 0 }))}</p>`;
  const box = $("fluencyBox");
  box.focus();
  box.addEventListener("input", () => {
    state.answers.fluencyAnimals = parseFluency(box.value);
    $("fluencyCount").textContent = t("fluencyCount", { n: state.answers.fluencyAnimals.length });
  });
  let left = FLUENCY_SECONDS;
  stopFluencyTimer();
  fluencyTimer = setInterval(() => {
    left -= 1;
    const num = $("timerNum");
    if (num) num.textContent = String(Math.max(0, left));
    if (left <= 0) {
      stopFluencyTimer();
      stopVoice();
      state.answers.fluencyAnimals = parseFluency(box.value);
      state.fluencyDone = true;
      render(); // re-render into the locked summary; patient presses Continue
    }
  }, 1000);
}
function parseFluency(text) {
  const seen = new Set();
  const out = [];
  for (const raw of String(text || "").split(/[\s,]+/)) {
    const w = raw.trim();
    const key = w.toLowerCase();
    if (w && !seen.has(key)) {
      seen.add(key);
      out.push(w);
    }
  }
  return out;
}

// ---- Confrontation / responsive naming (anomia). One text box per shown prompt; answers are POSITIONAL
// (the engine re-derives the same token-seeded order and scores server-side — the client never gets the
// target word). Voice works automatically: the mic dictates into whichever box has the cursor. Not timed;
// not fused into the tier. Removed at init for languages without localized items. ----
function renderNaming(body) {
  const items = (state.namingByLang && state.namingByLang[getLang()]) || [];
  if (items.length === 0) {
    // Language not localized yet — a graceful skip (Continue proceeds; nothing is scored).
    body.innerHTML = head({ titleKey: "namingTitle" }) + `<p class="lead">${esc(t("namingUnavailable"))}</p>`;
    return;
  }
  // Positional answer array, sized to the items and preserving any resumed values.
  const prev = Array.isArray(state.answers.naming) ? state.answers.naming : [];
  state.answers.naming = items.map((_, i) => prev[i] || "");
  const rows = items
    .map(
      (it, i) => `<div class="namingItem">
        ${it.image ? `<img class="namingImg" src="${esc(it.image)}" alt="" />` : ""}
        <label class="namingPrompt" for="naming_${i}">${i + 1}. ${esc(it.prompt)}</label>
        <input id="naming_${i}" class="bigInput" type="text" autocomplete="off" autocorrect="off" spellcheck="false" value="${esc(state.answers.naming[i] || "")}" aria-label="${esc(t("namingItemLabel", { n: i + 1 }))}" />
      </div>`,
    )
    .join("");
  body.innerHTML =
    head({ titleKey: "namingTitle", helpKey: "namingHelp" }) +
    `<p class="lead">${esc(t("namingLead"))}</p>${voicePromptHtml()}<div class="namingList">${rows}</div>`;
  for (let i = 0; i < items.length; i++) {
    const inp = $(`naming_${i}`);
    if (inp) inp.addEventListener("input", () => { state.answers.naming[i] = inp.value.trim(); });
  }
}

// ---- Timed processing-speed task (SDMT-style symbol matching) ----
// The patient sees a symbol->digit legend, then answers each shown symbol with its digit as fast as
// they can. The client records {symbol, answer, t}; the SERVER scores answers against the key. Speeded,
// so it resists unsupervised gaming (you can't fake being faster).
let speedCurrentSymbol = null;
let speedT0 = 0;
function pickSpeedSymbol() {
  const syms = (state.speedSpec && state.speedSpec.symbols) || [];
  if (!syms.length) return "";
  let s = syms[Math.floor(Math.random() * syms.length)];
  if (syms.length > 1) while (s === speedCurrentSymbol) s = syms[Math.floor(Math.random() * syms.length)];
  speedCurrentSymbol = s;
  return s;
}
function renderSpeed(body) {
  const spec = state.speedSpec;
  if (!spec || !Array.isArray(spec.symbols) || !spec.symbols.length) {
    // Older server / dev fallback: no spec -> skip gracefully (the step just explains and continues).
    body.innerHTML = `<h1 class="h1">${esc(t("speedTitle"))}</h1><p class="lead">${esc(t("speedUnavailable"))}</p>`;
    return;
  }
  $("nextBtn").disabled = !state.speedDone; // no skipping a timed task
  if (!state.speedDone && !state.speedStarted) {
    renderTaskReady(body, "speedTitle", "speedLead", () => { state.speedStarted = true; render(); });
    return;
  }
  if (state.speedDone) {
    body.innerHTML = `<h1 class="h1">${esc(t("speedTitle"))}</h1>
      <p class="lead">${esc(t("speedOver"))}</p>
      <p class="muted small">${esc(t("speedCount", { n: (state.answers.speed.responses || []).length }))}</p>`;
    return;
  }
  const secs = spec.timeLimitSeconds || 60;
  const legend = spec.symbols
    .map((s) => `<div class="skey"><span class="skey__sym">${esc(s)}</span><span class="skey__num">${esc(spec.key[s])}</span></div>`)
    .join("");
  const digits = spec.symbols.map((s) => spec.key[s]).sort((a, b) => a - b);
  const btns = digits.map((d) => `<button type="button" class="digitbtn" data-speed-digit="${esc(d)}">${esc(d)}</button>`).join("");
  body.innerHTML = `<h1 class="h1">${esc(t("speedTitle"))}</h1>
    <p class="lead">${esc(t("speedLead"))}</p>
    <div class="skeyrow" aria-hidden="false">${legend}</div>
    <div class="timer" role="timer" aria-live="off"><span id="speedNum" class="timer__num">${secs}</span> <span class="timer__lbl">${esc(t("fluencySecondsLbl"))}</span></div>
    <div class="speedtarget" id="speedTarget">${esc(pickSpeedSymbol())}</div>
    <div class="digits" role="group" aria-label="${esc(t("speedTitle"))}">${btns}</div>
    <p class="muted small" id="speedCount" aria-live="polite">${esc(t("speedCount", { n: 0 }))}</p>
    <p class="muted small">${esc(t("speedHint"))}</p>`;
  state.answers.speed = { responses: [], elapsedMs: 0 };
  speedT0 = performance.now();
  let left = secs;
  stopSpeedTimer();
  speedTimer = setInterval(() => {
    left -= 1;
    const num = $("speedNum");
    if (num) num.textContent = String(Math.max(0, left));
    if (left <= 0) {
      stopSpeedTimer();
      state.answers.speed.elapsedMs = Math.round(performance.now() - speedT0);
      state.speedDone = true;
      saveProgress();
      render(); // lock into the summary; patient presses Continue
    }
  }, 1000);
}

// Capture text inputs (number, the three FWT recall steps, fluency) before navigating or re-rendering.
function captureCurrent() {
  stopVoice(); // never leave a live mic running across steps
  cancelRecordTranscribe(); // discard any in-progress record-and-transcribe when leaving a step
  const step = STEPS[state.i];
  if (step.kind === "group") {
    // Grouped picks/toggles capture live; only the number sub-inputs need grabbing before we navigate.
    for (const it of step.items || []) {
      if (it.kind === "number") {
        const el = document.querySelector(`[data-gnum="${it.key}"]`);
        if (el) state.answers[it.key] = el.value === "" ? undefined : Number(el.value);
      }
    }
  }
  if (step.kind === "number") {
    const el = $("numInput");
    if (el) state.answers[step.key] = el.value === "" ? undefined : Number(el.value);
  }
  const grab = (sel) => [0, 1, 2, 3, 4].map((i) => {
    const el = document.querySelector(`[data-${sel}="${i}"]`);
    return el ? el.value.trim() : "";
  });
  if (step.kind === "fwtImmediate") state.answers.immediateCued = grab("immediate");
  if (step.kind === "fwtFree") {
    const box = $("freeBox");
    if (box) state.answers.freeRecall = parseFluency(box.value); // single say-them-all box -> word array
    // Record how long the delayed free recall took (lookup-timing validity, unsupervised setting).
    if (state.freeRecallStart) state.answers.freeRecallElapsedMs = Date.now() - state.freeRecallStart;
    // The encode->recall delay: if implausibly short, the "delayed" recall isn't really delayed. Captured
    // for the engine to flag (removes the old patient-paced-delay confound).
    if (state.encodeEndAt && state.freeRecallStart) state.answers.delayMs = state.freeRecallStart - state.encodeEndAt;
  }
  if (step.kind === "fwtCued") state.answers.delayedCued = grab("cued");
  if (step.kind === "clock") captureClock();
  if (step.kind === "speed" && !state.speedDone && speedT0) {
    // Leaving the speed task early (before the timer) — capture elapsed so far.
    state.answers.speed.elapsedMs = Math.round(performance.now() - speedT0);
  }
  if (step.kind === "fluency") {
    const box = $("fluencyBox");
    if (box) state.answers.fluencyAnimals = parseFluency(box.value);
  }
  // Response-latency capture (Priority 3): time-on-task + time-to-first-response for a recall/recognition step.
  const lk = LAT_KEY[step.kind];
  const tk = state.timing[step.kind];
  if (lk && tk) {
    state.answers.latencies = state.answers.latencies || {};
    state.answers.latencies[lk] = { elapsedMs: Date.now() - tk.shownAt, firstResponseMs: tk.firstAt ? tk.firstAt - tk.shownAt : null };
  }
  saveProgress();
}

$("stepBody").addEventListener("click", (e) => {
  const step = STEPS[state.i];
  const pick = e.target.closest("[data-pick]");
  if (pick) {
    const raw = pick.getAttribute("data-pick");
    const gkey = pick.getAttribute("data-gkey"); // set iff this control is inside a grouped screen
    if (gkey) {
      const item = (step.items || []).find((it) => it.key === gkey);
      state.answers[gkey] = item && item.kind === "scale" ? Number(raw) : raw;
      captureCurrent(); // preserve a typed number sub-input (e.g. education) before the re-render wipes it
      render(); // re-highlight + re-evaluate whether Continue can enable; do NOT auto-advance
    } else {
      state.answers[step.key] = step.kind === "scale" ? Number(raw) : raw;
      next(); // a standalone single/scale advances on tap
    }
    return;
  }
  const recog = e.target.closest("[data-recog]");
  if (recog) {
    markFirstResponse("fwtRecognition");
    const w = recog.getAttribute("data-recog");
    const set = new Set(state.answers.recognition || []);
    set.has(w) ? set.delete(w) : set.add(w);
    state.answers.recognition = [...set];
    saveProgress();
    render();
    return;
  }
  const vb = e.target.closest("[data-voice]");
  if (vb) {
    if (voiceActive) { stopVoice(); return; }
    // Pick where voice starts. On the category-box steps: if the patient explicitly focused a box, target
    // it (so re-recording REPLACES that box); otherwise start at the first EMPTY box. Elsewhere, focus the
    // first text field if none is active.
    if (isRecallBoxEl(document.activeElement)) {
      lastField = document.activeElement;
    } else {
      const f = firstEmptyRecallBox() || (!activeField() ? $("stepBody").querySelector("textarea, input:not([type=checkbox]):not([type=radio])") : null);
      if (f) { f.focus(); lastField = f; }
    }
    if (startVoice()) { vb.classList.add("micbtn--on"); voiceVizStart(); }
    return;
  }
  // Record-and-transcribe mode (Edge/Firefox): first tap records, second tap stops -> transcribe.
  const rb = e.target.closest("[data-record]");
  if (rb) {
    if (rtState === "recording") stopRecordTranscribe();
    else if (rtState === "idle") startRecordTranscribe();
    return;
  }
  const tn = e.target.closest("[data-trail]");
  if (tn && !state.trailDone) {
    handleTrailTap(tn.getAttribute("data-trail"));
    return;
  }
  const sd = e.target.closest("[data-speed-digit]");
  if (sd && !state.speedDone) {
    const digit = Number(sd.getAttribute("data-speed-digit"));
    state.answers.speed.responses.push({ symbol: speedCurrentSymbol, answer: digit, t: Math.round(performance.now() - speedT0) });
    const target = $("speedTarget");
    if (target) target.textContent = pickSpeedSymbol();
    const cnt = $("speedCount");
    if (cnt) cnt.textContent = t("speedCount", { n: state.answers.speed.responses.length });
    return;
  }
  const toggle = e.target.closest("[data-toggle]");
  if (toggle) {
    const key = toggle.getAttribute("data-gkey") || step.key;
    const v = toggle.getAttribute("data-toggle");
    const arr = new Set(state.answers[key] || []);
    arr.has(v) ? arr.delete(v) : arr.add(v);
    state.answers[key] = [...arr];
    captureCurrent();
    render();
    return;
  }
  const noneBtn = e.target.closest("[data-none]");
  if (noneBtn) {
    state.answers[noneBtn.getAttribute("data-gkey") || step.key] = [];
    captureCurrent();
    render();
  }
});

// Voice: remember the last text field focused (so the mic targets it), and keep the mic button from
// stealing the cursor from that field when it's tapped.
$("stepBody").addEventListener("focusin", (e) => { if (isTextField(e.target)) lastField = e.target; });
$("stepBody").addEventListener("pointerdown", (e) => { if (e.target.closest("[data-voice],[data-record]")) e.preventDefault(); });

// Live-capture a grouped number sub-input as it's typed, so a REQUIRED one (e.g. education) can enable
// Continue without a re-render (a re-render would drop the caret mid-typing).
$("stepBody").addEventListener("input", (e) => {
  const gnum = e.target.closest("[data-gnum]");
  if (gnum) {
    const step = STEPS[state.i];
    state.answers[gnum.getAttribute("data-gnum")] = gnum.value === "" ? undefined : Number(gnum.value);
    if (step.kind === "group") $("nextBtn").disabled = !groupComplete(step);
    saveProgress();
    return;
  }
  // Immediate / cued recall fields: live-capture the value (so a re-render doesn't drop it) and mark the
  // first-response latency (Priority 3).
  const imm = e.target.closest("[data-immediate]");
  if (imm) { state.answers.immediateCued[Number(imm.getAttribute("data-immediate"))] = imm.value.trim(); markFirstResponse("fwtImmediate"); return; }
  const cud = e.target.closest("[data-cued]");
  if (cud) { state.answers.delayedCued[Number(cud.getAttribute("data-cued"))] = cud.value.trim(); markFirstResponse("fwtCued"); return; }
});

// GDPR consent checkboxes (required + optional secondary use).
$("stepBody").addEventListener("change", (e) => {
  const cb = e.target.closest("[data-consent]");
  if (!cb) return;
  const which = cb.getAttribute("data-consent");
  if (which === "required") {
    state.consent.accepted = cb.checked;
    $("nextBtn").disabled = !cb.checked; // can't proceed without explicit consent
  } else if (which === "audio") {
    state.consent.audioRecording = cb.checked;
  } else {
    state.consent.secondaryUse = cb.checked;
  }
});

// Move focus to the new step's heading so keyboard + screen-reader users are told the question
// changed (WCAG 2.4.3). The fluency step manages its own focus (the timed textarea), so skip it.
function focusHeading() {
  const k = STEPS[state.i].kind;
  if (k === "fluency" || k === "speed") return; // these manage their own focus (timed tasks)
  const h = $("stepBody").querySelector("h1");
  if (h) { h.setAttribute("tabindex", "-1"); h.focus(); }
}
let navLock = false; // guard against a rapid double-tap advancing two steps / double-submitting
// Persist the patient's consent (incl. the audioRecording biometric opt-in) to the server as soon as they
// accept it, BEFORE any spoken task, so audio storage is enforced server-side and not just in client JS (H1).
async function postConsent() {
  if (!token || !state.consent.accepted) return;
  try {
    await fetch(`/screening/${encodeURIComponent(token)}/consent`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ consent: { accepted: true, secondaryUse: !!state.consent.secondaryUse, audioRecording: !!state.consent.audioRecording } }),
    });
  } catch { /* best-effort: the final submit still records the authoritative consent */ }
}
function next() {
  if (navLock) return;
  navLock = true;
  setTimeout(() => { navLock = false; }, 300);
  stopReadAloud(); // don't carry a read-aloud into the next step
  captureCurrent();
  const step = STEPS[state.i];
  if (step.kind === "consent") void postConsent(); // persist consent (incl. audio opt-in) BEFORE tasks (H1)
  if (step.kind === "fwtImmediate") state.encodeEndAt = Date.now(); // encoding confirmed -> the delay starts now
  if (step.kind === "fluency") state.fluencyDone = true; // leaving fluency locks it
  if (step.kind === "speed") state.speedDone = true; // leaving the speed task locks it
  // End of the stage-1 core: score it server-side and decide whether the fuller battery (stage 2) is needed.
  if (state.stage === 1 && state.i === stage2Start() - 1) {
    void gateStage2();
    return;
  }
  if (state.i < STEPS.length - 1) {
    state.i++;
    render();
    focusHeading();
  } else {
    submit();
  }
}
function back() {
  if (!canGoBack()) return; // forward-only across the memory/timed tasks (keyboard-path guard)
  stopReadAloud();
  captureCurrent();
  state.i--;
  render();
  focusHeading();
}
$("nextBtn").addEventListener("click", next);
$("backBtn").addEventListener("click", back);
$("listenBtn").addEventListener("click", readAloudToggle);

// The submission / stage-1-preview body: structured answers, the safety yes/no mapped to booleans,
// and consent. Shared so the preview and the final submit score identical inputs.
function buildBody() {
  return {
    ...state.answers,
    acuteOnset: state.answers.acuteOnset === "yes",
    operatingConcern: state.answers.operatingConcern === "yes",
    selfHarm: state.answers.selfHarm === "yes",
    consent: {
      accepted: state.consent.accepted,
      secondaryUse: state.consent.secondaryUse,
      audioRecording: state.consent.audioRecording,
      version: state.consentCopy ? state.consentCopy.version : undefined,
    },
    lang: getLang(),
  };
}

// End of stage 1: score it server-side (non-completing) and branch. A clear rule-out finishes here (the
// short core most people get); anything else continues to the stage-2 battery. FAIL-SAFE: on any error,
// do the full battery rather than risk skipping it.
async function gateStage2() {
  $("nextBtn").disabled = true;
  $("nextBtn").textContent = t("submitting");
  let needsMore = true;
  try {
    const res = await fetch(`/screening/${encodeURIComponent(token)}/stage1`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(buildBody()),
    });
    if (res.ok) { const d = await res.json().catch(() => ({})); needsMore = !!d.needsMore; }
  } catch { needsMore = true; }
  $("nextBtn").disabled = false;
  $("nextBtn").textContent = t("continue");
  if (!needsMore) { void submit(); return; }
  state.stage = 2;
  state.i = stage2Start();
  saveProgress();
  render();
  focusHeading();
}

async function submit() {
  $("nextBtn").disabled = true;
  $("nextBtn").textContent = t("submitting");
  try {
    const res = await fetch(`/screening/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(buildBody()),
    });
    if (!res.ok) throw new Error();
    const data = await res.json().catch(() => ({}));
    // A fired safety flag routes the patient to help (crisis line / emergency / acknowledgment) instead
    // of the plain thank-you. The message + resources are reviewed copy from the server, never generated.
    if (data && data.safety) return void safetyScreen(data.safety);
    thanks();
  } catch {
    $("nextBtn").disabled = false;
    $("nextBtn").textContent = t("submit");
    alert(t("submitError"));
  }
}

// A safety flag fired: route the patient to help with the reviewed copy + localized resources the server
// returned (self-harm/mood -> crisis line, acute-neuro -> emergency, driving -> acknowledgment). The
// answers were still saved server-side, so the care team sees the flag on the handoff.
function safetyScreen(resp) {
  clearProgress();
  stopFluencyTimer();
  stopSpeedTimer();
  stopTrailTimer();
  $("bar").style.width = "100%";
  $("backBtn").hidden = true;
  $("nextBtn").hidden = true;
  const resources = Array.isArray(resp.resources) ? resp.resources : [];
  const list = resources
    .map((r) => `<li class="res"><strong>${esc(r.label)}</strong> — ${esc(r.contact)}${r.note ? `<div class="muted small">${esc(r.note)}</div>` : ""}</li>`)
    .join("");
  $("stepBody").innerHTML = `
    <div class="center" role="alert">
      <h1 class="h1">${esc(t("safetyHeading"))}</h1>
      <p class="lead">${esc(resp.message || "")}</p>
      ${list ? `<ul class="reslist">${list}</ul>` : ""}
      <p class="muted">${esc(t("safetySaved"))}</p>
    </div>`;
}

function thanks() {
  clearProgress(); // completed — no resume state to keep
  stopFluencyTimer();
  stopSpeedTimer();
  stopTrailTimer();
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

// ---- Essential-storage / privacy notice (dismissible; no tracking cookies) ----
function showCookieNotice() {
  try { if (localStorage.getItem("dementia_cookie_ok") === "1") return; } catch { /* storage blocked */ }
  const c = state.consentCopy && state.consentCopy.byLang ? state.consentCopy.byLang[getLang()] || state.consentCopy.byLang.en : null;
  const bar = $("cookieBar");
  if (!c || !bar) return;
  $("cookieText").textContent = c.cookieNotice;
  $("cookieOk").textContent = c.dismiss;
  bar.hidden = false;
}
const cookieOk = $("cookieOk");
if (cookieOk) {
  cookieOk.addEventListener("click", () => {
    try { localStorage.setItem("dementia_cookie_ok", "1"); } catch { /* storage blocked */ }
    $("cookieBar").hidden = true;
  });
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
    state.catsByLang = data.categories && typeof data.categories === "object" ? data.categories : {};
    state.recognitionByLang = data.recognitionOptions && typeof data.recognitionOptions === "object" ? data.recognitionOptions : {};
    state.speedSpec = data.speed && typeof data.speed === "object" ? data.speed : null;
    state.trailSpec = data.trail && typeof data.trail === "object" ? data.trail : null;
    state.clockSpec = data.clock && typeof data.clock === "object" ? data.clock : null;
    state.namingByLang = data.naming && typeof data.naming === "object" && data.naming.items ? data.naming.items : {};
    // Which rule-based safety items to render (self-harm off until sign-off); drop the gated-off steps.
    state.safetyItems = data.safetyItems && typeof data.safetyItems === "object" ? data.safetyItems : { acuteOnset: true, driving: true, selfHarm: false };
    STEPS = STEPS.filter((s) => !s.gated || state.safetyItems[s.gated]);
    // Naming ships English-only in the scaffold — drop the step when the active language has no localized items.
    const namingItems = state.namingByLang[getLang()];
    if (!Array.isArray(namingItems) || namingItems.length === 0) STEPS = STEPS.filter((s) => s.kind !== "naming");
    // Same gating for items INSIDE a grouped screen (e.g. the safety group); drop a group that empties.
    for (const s of STEPS) {
      if (s.kind === "group" && Array.isArray(s.items)) s.items = s.items.filter((it) => !it.gated || state.safetyItems[it.gated]);
    }
    STEPS = STEPS.filter((s) => s.kind !== "group" || (Array.isArray(s.items) && s.items.length > 0));
    state.consentCopy = data.consent || null;
    // Resume from any saved progress for this token (survives an in-tab reload/navigation). First purge
    // any OTHER patient's leftover progress from this shared-device session (audit H5).
    purgeOtherProgress();
    try {
      const saved = PKEY ? JSON.parse(sessionStorage.getItem(PKEY) || "null") : null;
      // Only resume recent progress; purge stale PHI answers.
      const fresh = saved && typeof saved.savedAt === "number" && Date.now() - saved.savedAt <= PROGRESS_TTL_MS;
      if (saved && !fresh) clearProgress();
      if (saved && fresh && typeof saved.i === "number") {
        state.i = Math.min(Math.max(0, saved.i), STEPS.length - 1);
        state.answers = { ...state.answers, ...(saved.answers || {}) };
        if (saved.consent) state.consent = saved.consent;
        state.stage = saved.stage === 2 ? 2 : 1;
        state.fluencyDone = !!saved.fluencyDone;
        state.speedDone = !!saved.speedDone;
        state.trailDone = !!saved.trailDone;
        state.encodeEndAt = typeof saved.encodeEndAt === "number" ? saved.encodeEndAt : 0;
      }
    } catch { /* ignore malformed saved state */ }
    show("quiz");
    render();
    showCookieNotice();
  } catch {
    show("invalid");
  }
}
function show(which) {
  $("invalid").hidden = which !== "invalid";
  $("quiz").hidden = which !== "quiz";
}

void init();
