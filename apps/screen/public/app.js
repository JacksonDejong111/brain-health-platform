// Patient questionnaire — a clean, multi-step clinical form (no chatbot). Token-gated, no login.
// Loads the screening by ?token=, collects structured answers, submits them; the server scores
// them with the deterministic engine and posts the result to the clinician. Dependency-free.

const $ = (id) => document.getElementById(id);
const token = new URLSearchParams(location.search).get("token") || "";

const state = { words: [], answers: { conditions: [], recalledWords: ["", "", ""] }, i: 0 };

// Step definitions. The word list is shown early (step "words") and asked again late ("recall"),
// with several steps between — a natural delay for a memory task.
const STEPS = [
  { kind: "intro" },
  { kind: "words" },
  {
    kind: "single", key: "sex", title: "What is your sex?",
    options: [{ v: "F", l: "Female" }, { v: "M", l: "Male" }, { v: "other", l: "Other / prefer not to say" }],
  },
  { kind: "number", key: "educationYears", title: "How many years of school did you complete?", help: "A rough number is fine (e.g. 12 for high school, 16 for a college degree).", min: 0, max: 30 },
  {
    kind: "single", key: "memoryConcern", title: "Have you noticed changes in your memory or thinking?",
    options: [
      { v: "none", l: "No, not really" },
      { v: "mild", l: "Yes, mild or occasional" },
      { v: "definite", l: "Yes, clear and noticeable" },
    ],
  },
  {
    kind: "single", key: "familyHistory", title: "Does a parent or sibling have dementia or Alzheimer's?",
    options: [{ v: "yes", l: "Yes" }, { v: "no", l: "No / not sure" }],
  },
  {
    kind: "single", key: "functionalDifficulty", title: "Trouble with everyday tasks (finances, medications, appointments)?",
    options: [
      { v: "none", l: "No difficulty" },
      { v: "one", l: "Difficulty with one of these" },
      { v: "multi", l: "Difficulty with several" },
    ],
  },
  {
    kind: "multi", key: "conditions", title: "Do you have any of these conditions?", help: "Select all that apply.",
    options: [{ v: "hypertension", l: "High blood pressure" }, { v: "diabetes", l: "Diabetes" }],
  },
  {
    kind: "single", key: "hearing", title: "How is your hearing?",
    options: [{ v: "ok", l: "Fine, or corrected with aids" }, { v: "untreated", l: "Reduced and not using aids" }],
  },
  {
    kind: "scale", key: "phq2LittleInterest", title: "Over the last 2 weeks, how often have you had little interest or pleasure in doing things?",
  },
  {
    kind: "scale", key: "phq2Down", title: "Over the last 2 weeks, how often have you felt down, depressed, or hopeless?",
  },
  { kind: "recall", title: "Earlier we showed you three words. Please type the ones you remember." },
];
const SCALE = [{ v: 0, l: "Not at all" }, { v: 1, l: "Several days" }, { v: 2, l: "More than half the days" }, { v: 3, l: "Nearly every day" }];

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function render() {
  const step = STEPS[state.i];
  const body = $("stepBody");
  $("bar").style.width = `${Math.round((state.i / STEPS.length) * 100)}%`;
  $("backBtn").hidden = state.i === 0;

  if (step.kind === "intro") {
    body.innerHTML = `
      <h1 class="h1">Hello${state.label ? ", " + esc(state.label) : ""}</h1>
      <p class="lead">This is a short, confidential cognitive screening for your care team. It takes about five minutes. There are no right or wrong answers.</p>
      <ul class="ticks"><li>Answer at your own pace</li><li>Your clinician reviews it with you</li><li>Screening only — never a diagnosis</li></ul>`;
    $("nextBtn").textContent = "Begin";
    return;
  }
  if (step.kind === "words") {
    body.innerHTML = `
      <h1 class="h1">A quick memory task</h1>
      <p class="lead">Take a moment to remember these three words. We'll ask you for them a little later.</p>
      <div class="words">${state.words.map((w) => `<span class="word">${esc(w)}</span>`).join("")}</div>
      <p class="muted small">When you're ready, continue. The words will be hidden.</p>`;
    $("nextBtn").textContent = "I've got them";
    return;
  }
  if (step.kind === "single") {
    const cur = state.answers[step.key];
    body.innerHTML = head(step) + `<div class="opts">${step.options
      .map((o) => `<button type="button" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${esc(o.v)}">${esc(o.l)}</button>`)
      .join("")}</div>`;
    $("nextBtn").textContent = "Continue";
    return;
  }
  if (step.kind === "scale") {
    const cur = state.answers[step.key];
    body.innerHTML = head(step) + `<div class="opts">${SCALE
      .map((o) => `<button type="button" class="opt ${cur === o.v ? "opt--on" : ""}" data-pick="${o.v}">${esc(o.l)}</button>`)
      .join("")}</div>`;
    $("nextBtn").textContent = "Continue";
    return;
  }
  if (step.kind === "multi") {
    const cur = state.answers[step.key] || [];
    body.innerHTML = head(step) + `<div class="opts">${step.options
      .map((o) => `<button type="button" class="opt ${cur.includes(o.v) ? "opt--on" : ""}" data-toggle="${esc(o.v)}">${esc(o.l)}</button>`)
      .join("")}</div><button type="button" class="opt opt--none ${cur.length === 0 ? "opt--on" : ""}" data-none="1">None of these</button>`;
    $("nextBtn").textContent = "Continue";
    return;
  }
  if (step.kind === "number") {
    body.innerHTML = head(step) + `<input id="numInput" class="bigInput" type="number" inputmode="numeric" min="${step.min}" max="${step.max}" value="${state.answers[step.key] ?? ""}" />`;
    $("nextBtn").textContent = "Continue";
    return;
  }
  if (step.kind === "recall") {
    const w = state.answers.recalledWords;
    body.innerHTML = head(step) + `<div class="recall">
      <input class="bigInput" data-recall="0" placeholder="First word" value="${esc(w[0])}" autocomplete="off" />
      <input class="bigInput" data-recall="1" placeholder="Second word" value="${esc(w[1])}" autocomplete="off" />
      <input class="bigInput" data-recall="2" placeholder="Third word" value="${esc(w[2])}" autocomplete="off" />
      <p class="muted small">If you can't remember one, leave it blank.</p></div>`;
    $("nextBtn").textContent = "Submit";
    return;
  }
}

const head = (step) => `<h1 class="h1">${esc(step.title)}</h1>${step.help ? `<p class="muted">${esc(step.help)}</p>` : ""}`;

// Capture inputs that aren't button-picks (number, recall) before navigating.
function captureCurrent() {
  const step = STEPS[state.i];
  if (step.kind === "number") {
    const v = $("numInput").value;
    state.answers[step.key] = v === "" ? undefined : Number(v);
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
  $("nextBtn").textContent = "Submitting…";
  try {
    const res = await fetch(`/screening/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(state.answers),
    });
    if (!res.ok) throw new Error();
    thanks();
  } catch {
    $("nextBtn").disabled = false;
    $("nextBtn").textContent = "Submit";
    alert("Sorry — something went wrong submitting. Please try again.");
  }
}

function thanks() {
  $("bar").style.width = "100%";
  $("backBtn").hidden = true;
  $("nextBtn").hidden = true;
  $("stepBody").innerHTML = `
    <div class="center">
      <div class="check" aria-hidden="true">✓</div>
      <h1 class="h1">All done — thank you</h1>
      <p class="lead">Your responses have been sent to your care team. They'll review them with you at your appointment. You can close this page.</p>
    </div>`;
}

async function init() {
  if (!token) return void show("invalid");
  try {
    const res = await fetch(`/screening/${encodeURIComponent(token)}`);
    if (!res.ok) return void show("invalid");
    const data = await res.json();
    if (data.status === "completed") return void show("invalid");
    state.words = Array.isArray(data.words) ? data.words : [];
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
