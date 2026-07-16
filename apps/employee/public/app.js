// Employee brain-health chat — minimal PWA front door (Brief v2).
// Talks to the same-origin /chat endpoint. The LLM does I/O; the server's deterministic
// engine owns the result (the `decision` field). This client only renders.
//
// Auth: in LIVE mode it gates behind Supabase email/password sign-in and sends a Bearer
// token; in DEV mode (server has no Supabase config) it falls back to the dev shim. All of
// that lives in auth.js — this file just calls authHeaders() and shows/hides the login.

import { authHeaders, isLive, isLoggedIn, loadConfig, login, logout, startIdleLogout,
  mfaStep, enrollMfa, challengeMfa, verifyMfa, verifiedFactorId } from "./auth.js";

const thread = document.getElementById("thread");
const form = document.getElementById("composer");
const input = document.getElementById("input");
const sendBtn = document.getElementById("send");
const loginSection = document.getElementById("login");
const chatSection = document.getElementById("chat");
const welcomeSection = document.getElementById("welcome");
const beginBtn = document.getElementById("begin");
const loginForm = document.getElementById("loginForm");
const loginError = document.getElementById("loginError");
const loginBtn = document.getElementById("loginBtn");
const logoutBtn = document.getElementById("logout");
const note = document.getElementById("note");

let history = [];
let conversationId = null;
let greeted = false;

/**
 * Wrap a same-origin API call with the right auth header. In LIVE mode a missing/expired
 * session (null headers) or a 401 sends the user back to the login screen.
 */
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

function bubble(text, who) {
  const el = document.createElement("div");
  el.className = "msg msg--" + who;
  el.textContent = text;
  thread.appendChild(el);
  thread.scrollTop = thread.scrollHeight;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// Remove dashes from displayed copy (product decision: no em/en dashes anywhere). Cosmetic only.
function normalize(s) {
  return String(s).replace(/\s*[—–]\s*/g, ", ").replace(/\s*--\s*/g, ", ").replace(/,\s*,/g, ",");
}
// Safe display: strip dashes, then HTML-escape.
function clean(s) {
  return escapeHtml(normalize(s));
}
// A triage procedure arrives as an object {label,...}; show its label (defensive vs strings).
function procLabel(p) {
  return p && typeof p === "object" ? p.label || "" : String(p);
}

// Render the engine's triage decision as a structured "next steps" card.
function decisionCard(d) {
  const el = document.createElement("div");
  el.className = "card";
  const parts = [];
  if (d.result && d.result.heading) parts.push(`<h2>${clean(d.result.heading)}</h2>`);
  if (d.gateMessage) parts.push(`<p>${clean(d.gateMessage)}</p>`);
  if (d.result && d.result.body) parts.push(`<p>${clean(d.result.body)}</p>`);
  if (d.result && d.result.nextStep) parts.push(`<p class="next">${clean(d.result.nextStep)}</p>`);
  for (const a of (d.result && d.result.appends) || []) parts.push(`<p>${clean(a)}</p>`);
  if (d.encourage && d.encourage.length) {
    parts.push("<p>Sensible first steps:</p><ul>" + d.encourage.map((p) => `<li>${clean(procLabel(p))}</li>`).join("") + "</ul>");
  }
  if (d.deferForNow && d.deferForNow.length) {
    parts.push(`<p class="defer">Not needed yet. We'll keep an eye on things first: ${d.deferForNow.map((p) => clean(procLabel(p))).join(", ")}.</p>`);
  }
  if (d.routeToClinician) parts.push(`<span class="cta">Talk to a clinician</span>`);
  if (d.distressMicroCopy) parts.push(`<p class="distress">${clean(d.distressMicroCopy)}</p>`);
  if (d.result && d.result.footer) parts.push(`<p class="footer">${clean(d.result.footer)}</p>`);
  el.innerHTML = parts.join("");
  thread.appendChild(el);
  // When the engine routes to a clinician, OFFER (never force) sharing results with them.
  if (d.routeToClinician) el.appendChild(shareControl());
  thread.scrollTop = thread.scrollHeight;
}

// A prominent safety card (Safety-Interrupt Layer). Stop-category responses (self-harm,
// acute neuro) render this in place of the normal flow; non-stop ones (driving, mood) render
// it alongside. Copy + resources come from the server (reviewed placeholders) — never invented here.
function safetyCard(r) {
  const el = document.createElement("div");
  el.className = "safety safety--" + (r.stopIntake ? "stop" : "note");
  const parts = [`<p class="safety__msg">${escapeHtml(r.message)}</p>`];
  if (r.resources && r.resources.length) {
    parts.push(
      '<ul class="safety__resources">' +
        r.resources
          .map((res) => {
            const note = res.note ? ` — ${escapeHtml(res.note)}` : "";
            return `<li><strong>${escapeHtml(res.label)}</strong>: ${escapeHtml(res.contact)}${note}</li>`;
          })
          .join("") +
        "</ul>",
    );
  }
  el.innerHTML = parts.join("");
  thread.appendChild(el);
  thread.scrollTop = thread.scrollHeight;
}

// --- Controlled cognitive task (transient stimulus + timed serial) -------------------------
// The engine scores it (POST /sessions/:id/cognitive); this only administers it under control:
// the recall words are shown briefly then HIDDEN before recall (so they can't be read back), and
// the serial task is TIMED. Replaces the old LLM-improvised, LLM-scored task.
let taskActive = false;
function setComposerEnabled(on) {
  input.disabled = !on;
  sendBtn.disabled = !on;
}

// A "ready?" gate so a timed step never starts before the person chooses to begin.
function confirmReady(message, buttonLabel) {
  return new Promise((resolve) => {
    bubble(message, "bot");
    const card = document.createElement("div");
    card.className = "task task--ready";
    card.innerHTML = `<button type="button" class="task__btn">${escapeHtml(buttonLabel || "I'm ready")}</button>`;
    thread.appendChild(card);
    thread.scrollTop = thread.scrollHeight;
    card.querySelector("button").addEventListener("click", () => {
      card.remove();
      resolve();
    });
  });
}

// Show the words briefly (Mini-Cog registration), then remove them from view before recall.
function showWords(words, lead) {
  return new Promise((resolve) => {
    bubble(lead, "bot");
    const card = document.createElement("div");
    card.className = "task task--words";
    const wordsHtml = words.map((w) => `<span class="task__word">${escapeHtml(w)}</span>`).join("");
    card.innerHTML = `<div class="task__words">${wordsHtml}</div><div class="task__timer"></div><button type="button" class="task__btn">I've got them</button>`;
    thread.appendChild(card);
    thread.scrollTop = thread.scrollHeight;
    const timerEl = card.querySelector(".task__timer");
    let remaining = 6;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(tick);
      card.remove();
      bubble("Okay, the words are hidden now.", "bot");
      resolve();
    };
    timerEl.textContent = `Hiding in ${remaining}s`;
    const tick = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) finish();
      else timerEl.textContent = `Hiding in ${remaining}s`;
    }, 1000);
    card.querySelector("button").addEventListener("click", finish);
  });
}

// Timed serial subtraction (acts as the recall delay/distractor). Captures responses + elapsed.
function runSerial(serial) {
  return new Promise((resolve) => {
    const card = document.createElement("div");
    card.className = "task task--serial";
    // Free-text box so spaces, commas, and minus signs can be typed between the numbers.
    card.innerHTML =
      '<div class="task__timer"></div>' +
      '<div class="task__row"><input class="task__input" type="text" inputmode="numeric" autocomplete="off" placeholder="e.g. 93 86 79 72 65" /><button type="button" class="task__btn">Done</button></div>';
    thread.appendChild(card);
    thread.scrollTop = thread.scrollHeight;
    const timerEl = card.querySelector(".task__timer");
    const inp = card.querySelector("input");
    const startedAt = Date.now();
    let remaining = serial.timeLimitSeconds;
    let done = false;
    const render = () => {
      timerEl.textContent = `${remaining}s left`;
    };
    const finish = () => {
      if (done) return;
      done = true;
      clearInterval(tick);
      // Parse the typed sequence into numbers, splitting on anything that isn't a digit
      // (spaces, commas, minus signs, etc.) — so all three separators are accepted.
      const responses = String(inp.value).split(/\D+/).filter((s) => s.length).map(Number);
      card.remove();
      resolve({ responses, elapsedMs: Date.now() - startedAt });
    };
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        finish();
      }
    });
    card.querySelector("button").addEventListener("click", finish);
    const tick = setInterval(() => {
      remaining -= 1;
      if (remaining <= 0) finish();
      else render();
    }, 1000);
    render();
    inp.focus();
  });
}

// Free recall of the words (Mini-Cog) — words are no longer on screen. Returns the words said.
function askRecall(prompt) {
  return new Promise((resolve) => {
    bubble(prompt, "bot");
    const card = document.createElement("div");
    card.className = "task task--recall";
    card.innerHTML =
      '<div class="task__row"><input class="task__input" type="text" placeholder="Type the words you remember" /><button type="button" class="task__btn">Submit</button></div>';
    thread.appendChild(card);
    thread.scrollTop = thread.scrollHeight;
    const inp = card.querySelector("input");
    const submit = () => {
      const words = String(inp.value).split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
      card.remove();
      resolve(words);
    };
    card.querySelector("button").addEventListener("click", submit);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    inp.focus();
  });
}

function renderTaskResult(data) {
  if (data.recall && typeof data.recall.correct === "number") {
    bubble(`You recalled ${data.recall.correct} of ${data.recall.total} words.`, "bot");
  }
  const decision = data.triage || data.decision;
  if (decision) decisionCard(decision);
  if (data.safety && data.safety.response) safetyCard(data.safety.response);
  if (data.trace) traceCard(data.trace);
}

// The signal trace: a plain, non-diagnostic account of how each answer moved the likelihood.
function traceCard(t) {
  const el = document.createElement("div");
  el.className = "trace";
  const parts = ["<h3>How we read your answers</h3>"];
  parts.push(`<p class="trace__line">Starting point for your age group: <strong>${t.baselinePercent}%</strong></p>`);
  if (t.factors && t.factors.length) {
    parts.push(
      '<ul class="trace__list">' +
        t.factors.map((f) => `<li>${clean(f.label)}<span class="trace__mult">×${f.multiplier}</span></li>`).join("") +
        "</ul>",
    );
    if (t.multiplierCapped) {
      parts.push(`<p class="trace__note">Combined effect capped at ×${t.appliedMultiplier} (correlated factors aren't added up in full).</p>`);
    }
  }
  parts.push(`<p class="trace__line">After what you told us: <strong>${t.preTestPercent}%</strong></p>`);
  if (t.signals && t.signals.length) {
    parts.push(
      '<ul class="trace__list">' +
        t.signals.map((s) => `<li>${clean(s.label)}<span class="trace__mult">×${s.lr}</span></li>`).join("") +
        "</ul>",
    );
  }
  if (t.postTestPercent != null) {
    parts.push(`<p class="trace__line">After the thinking task: <strong>${t.postTestPercent}%</strong></p>`);
  }
  parts.push('<p class="trace__note">This shows how the check-in weighed what you shared. It is not a diagnosis.</p>');
  el.innerHTML = parts.join("");
  thread.appendChild(el);
  thread.scrollTop = thread.scrollHeight;
}

async function runCognitiveTask(task) {
  taskActive = true;
  setComposerEnabled(false);
  const serialIntro = `Next is a quick number task. Starting at ${task.serial.start}, keep subtracting ${task.serial.step}, typing each answer. Once you start you'll have ${task.serial.timeLimitSeconds} seconds. Press "I'm ready" to begin.`;
  try {
    await confirmReady(
      "We'll do a short memory task. In a moment I'll show you three words to remember, then hide them. Press \"I'm ready\" when you'd like to see them.",
    );
    await showWords(task.words, "Here are three words. Try to remember them.");
    await confirmReady(serialIntro);
    const serial1 = await runSerial(task.serial);
    const recalled1 = await askRecall("Now, what were the three words?");
    let res = await api(`/sessions/${task.sessionId}/cognitive`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ formIndex: task.formIndex, recalledWords: recalled1, serial: serial1 }),
    });
    let data = await res.json();

    if (data.outcome === "needs_confirmation") {
      await confirmReady(
        "Thanks. Let's do one more, just to be sure. I'll show you three more words. Press \"I'm ready\" to see them.",
      );
      await showWords(task.confirmatoryWords, "Here are three words. Try to remember them.");
      await confirmReady(serialIntro);
      const serial2 = await runSerial(task.serial);
      const recalled2 = await askRecall("And what were those three words?");
      res = await api(`/sessions/${task.sessionId}/cognitive`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          formIndex: task.formIndex,
          recalledWords: recalled1,
          serial: serial2,
          confirmatoryFormIndex: task.confirmatoryFormIndex,
          confirmatoryRecalledWords: recalled2,
        }),
      });
      data = await res.json();
    }
    renderTaskResult(data);
  } catch (err) {
    if (!(err && (err.message === "auth_required" || err.message === "session_expired"))) {
      bubble("Sorry, the task could not be completed. Please try again.", "bot");
    }
  } finally {
    taskActive = false;
    setComposerEnabled(true);
    input.focus();
  }
}

// Render a constrained-answer control (dropdown / date / number) the bot asked for. On choosing,
// the value is sent back as the next message. The free-text composer stays available too.
function renderInput(spec) {
  const wrap = document.createElement("div");
  wrap.className = "ask";

  if (spec.kind === "select" && Array.isArray(spec.options) && spec.options.length) {
    for (const opt of spec.options) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "ask__opt";
      b.textContent = normalize(opt);
      b.addEventListener("click", () => {
        wrap.remove();
        void send(opt);
      });
      wrap.appendChild(b);
    }
  } else {
    const inp = document.createElement("input");
    inp.className = "ask__input";
    if (spec.kind === "date") inp.type = "date";
    else if (spec.kind === "number") {
      inp.type = "number";
      if (spec.min != null) inp.min = String(spec.min);
      if (spec.max != null) inp.max = String(spec.max);
    } else inp.type = "text";
    if (spec.placeholder) inp.placeholder = spec.placeholder;

    const go = document.createElement("button");
    go.type = "button";
    go.className = "ask__send";
    go.textContent = "Send";
    const submit = () => {
      const v = String(inp.value).trim();
      if (!v) return;
      wrap.remove();
      void send(v);
    };
    go.addEventListener("click", submit);
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      }
    });
    wrap.append(inp, go);
  }

  thread.appendChild(wrap);
  thread.scrollTop = thread.scrollHeight;
}

// A consent control: lets the employee explicitly share results with the care team, and
// withdraw at any time. The server owns which clinician; the employer can never see this.
function shareControl() {
  const wrap = document.createElement("div");
  wrap.className = "share";
  const status = document.createElement("p");
  status.className = "share__status";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "share__btn";

  function render(shared) {
    status.textContent = shared
      ? "You've chosen to share these results with the care team. Only they can see them — never your employer."
      : "Would you like to share these results with the care team so they can review them with you? You can withdraw any time.";
    btn.textContent = shared ? "Withdraw sharing" : "Share with the care team";
    btn.dataset.shared = shared ? "1" : "0";
  }

  btn.addEventListener("click", async () => {
    btn.disabled = true;
    const shared = btn.dataset.shared === "1";
    const url = shared ? "/me/consent/clinician-share/revoke" : "/me/consent/clinician-share";
    try {
      const res = await api(url, { method: "POST" });
      if (res.ok) render(!shared);
      else if (res.status === 503) status.textContent = "Sharing isn't available right now — no clinician is set up yet.";
      else status.textContent = "Sorry — that didn't work. Please try again.";
    } catch {
      status.textContent = "Sorry — I couldn't reach the service.";
    } finally {
      btn.disabled = false;
    }
  });

  render(false);
  // Reflect any existing consent so the control opens in the right state.
  void refreshShareState(render);
  wrap.append(status, btn);
  return wrap;
}

async function refreshShareState(render) {
  try {
    const res = await api("/me/consents");
    if (!res.ok) return;
    const { consents } = await res.json();
    const active = (consents || []).some((c) => c.scope === "clinician_share" && !c.revokedAt);
    render(active);
  } catch {
    /* leave default state */
  }
}

// A restrained "thinking" indicator (three sharp dots, subtle opacity pulse) shown while the
// assistant's reply is in flight. Returned so the caller can remove it when the reply lands.
function thinkingBubble() {
  const el = document.createElement("div");
  el.className = "msg msg--bot msg--thinking";
  el.setAttribute("aria-label", "Thinking");
  el.innerHTML = '<span class="typing"><span class="dot"></span><span class="dot"></span><span class="dot"></span></span>';
  thread.appendChild(el);
  thread.scrollTop = thread.scrollHeight;
  return el;
}

async function send(message) {
  bubble(message, "user");
  sendBtn.disabled = true;
  let thinking = thinkingBubble();
  try {
    const res = await api("/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message, history, conversationId: conversationId || undefined }),
    });
    thinking.remove();
    thinking = null;
    if (!res.ok) {
      bubble("Sorry — something went wrong. Please try again.", "bot");
      return;
    }
    const data = await res.json();
    history = data.history;
    conversationId = data.conversationId;
    // Safety interrupt (stop-category) replaces the normal bubble with a prominent card;
    // otherwise show the reply, then any decision, then a non-stop safety note (C/D).
    if (data.safety && data.safety.response && data.safety.response.stopIntake) {
      safetyCard(data.safety.response);
    } else {
      if (data.reply) bubble(normalize(data.reply), "bot");
      if (data.decision) decisionCard(data.decision);
      if (data.safety && data.safety.response) safetyCard(data.safety.response);
      if (data.inputSpec) renderInput(data.inputSpec);
      // Intake done: the engine hands off to the controlled, engine-scored cognitive task.
      if (data.cognitiveTask) void runCognitiveTask(data.cognitiveTask);
    }
  } catch (err) {
    if (err && (err.message === "auth_required" || err.message === "session_expired")) return;
    bubble("Sorry — I couldn't reach the service.", "bot");
  } finally {
    if (thinking) thinking.remove();
    sendBtn.disabled = false;
    input.focus();
  }
}

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const message = input.value.trim();
  if (!message) return;
  input.value = "";
  void send(message);
});

// --- View switching ---------------------------------------------------------
// Welcome / landing — the first screen, so we never drop the person straight into a chat box.
// Inactivity auto-logout (audit L8): auto-lock after idle time in case the app runs on a shared device.
let idleSession = null;
function stopIdle() { if (idleSession) { idleSession.stop(); idleSession = null; } }
function startIdle() {
  if (!isLive()) return; // dev-shim mode has no real session to lock
  stopIdle();
  idleSession = startIdleLogout(() => { showLogin(); loginError.textContent = "Signed out due to inactivity."; });
}
function showWelcome() {
  loginSection.hidden = true;
  chatSection.hidden = true;
  document.getElementById("mfa").hidden = true;
  welcomeSection.hidden = false;
  logoutBtn.hidden = !isLive();
  startIdle();
}
beginBtn.addEventListener("click", () => {
  welcomeSection.hidden = true;
  void showChat();
});

async function showChat() {
  loginSection.hidden = true;
  welcomeSection.hidden = true;
  chatSection.hidden = false;
  logoutBtn.hidden = !isLive(); // no "sign out" in dev mode (nothing to sign out of)
  // One-time demographic profile (DOB/sex/education) first, so the chat doesn't re-ask it.
  await ensureProfile();
  if (!greeted) {
    greeted = true;
    bubble("Hi — I'm here to help you check in on your memory and thinking. What's been on your mind?", "bot");
  }
  input.focus();
}

// Show the one-time profile form if the saved profile is incomplete. Silently skips when the
// profile endpoint isn't available (e.g. local in-memory mode) — the chat then asks as before.
async function ensureProfile() {
  let res;
  try {
    res = await api("/me/profile");
  } catch {
    return; // auth handled by api(); otherwise nothing to do
  }
  if (!res || !res.ok) return; // 404 (no profile system in this mode) -> chat will ask
  const p = await res.json();
  if (p && p.complete) return;
  await collectProfile();
}

function collectProfile() {
  return new Promise((resolve) => {
    setComposerEnabled(false);
    bubble("First, a few quick details about you. These are saved, so you won't be asked again.", "bot");
    const card = document.createElement("div");
    card.className = "task task--profile";
    card.innerHTML =
      '<label class="profile__label">Date of birth<input class="task__input" type="date" id="pf-dob" /></label>' +
      '<label class="profile__label">Sex<select class="task__input" id="pf-sex"><option value="">Select…</option>' +
      '<option value="M">Male</option><option value="F">Female</option><option value="other">Other</option></select></label>' +
      '<label class="profile__label">Years of education<input class="task__input" type="number" id="pf-edu" min="0" max="30" placeholder="e.g. 12" /></label>' +
      '<p class="profile__err" id="pf-err" aria-live="polite"></p>' +
      '<button type="button" class="task__btn" id="pf-save">Save and continue</button>';
    thread.appendChild(card);
    thread.scrollTop = thread.scrollHeight;
    const err = card.querySelector("#pf-err");
    card.querySelector("#pf-save").addEventListener("click", async () => {
      const dateOfBirth = card.querySelector("#pf-dob").value;
      const sex = card.querySelector("#pf-sex").value;
      const educationYears = parseInt(card.querySelector("#pf-edu").value, 10);
      if (!dateOfBirth || !sex || Number.isNaN(educationYears)) {
        err.textContent = "Please fill in all three.";
        return;
      }
      try {
        const res = await api("/me/profile", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dateOfBirth, sex, educationYears }),
        });
        if (!res.ok) {
          err.textContent = "Couldn't save — please check the values.";
          return;
        }
        card.remove();
        setComposerEnabled(true);
        resolve();
      } catch {
        err.textContent = "Couldn't reach the service.";
      }
    });
  });
}

function showLogin() {
  stopIdle();
  chatSection.hidden = true;
  welcomeSection.hidden = true;
  document.getElementById("mfa").hidden = true;
  logoutBtn.hidden = true;
  loginSection.hidden = false;
  document.getElementById("email").focus();
}

// --- Two-factor (MFA) step-up: a password is aal1; PHI roles must reach aal2. ---
let mfaFactorId = null;
async function showMfa(step) {
  stopIdle();
  loginSection.hidden = true;
  welcomeSection.hidden = true;
  chatSection.hidden = true;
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
  if (!isLive()) { showWelcome(); return; }
  const step = await mfaStep();
  if (step === "none") showWelcome();
  else await showMfa(step);
}

loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  loginError.textContent = "";
  loginBtn.disabled = true;
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  try {
    await login(email, password);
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
    showWelcome();
  } catch (e2) { err.textContent = (e2 && e2.message) || "Verification failed."; } finally { btn.disabled = false; }
});
document.getElementById("mfaSignout").addEventListener("click", () => { logout(); showLogin(); });

logoutBtn.addEventListener("click", () => {
  logout();
  // Reset the conversation so the next person starts fresh.
  history = [];
  conversationId = null;
  thread.innerHTML = "";
  greeted = false;
  showLogin();
});

// --- Boot -------------------------------------------------------------------
async function init() {
  await loadConfig();
  if (isLive()) {
    note.textContent = "Private and secure. Your employer can never see this.";
    if (isLoggedIn()) await proceedAfterAuth();
    else showLogin();
  } else {
    note.textContent = "Prototype — dev mode.";
    showWelcome(); // dev shim: land on the welcome screen, not straight in the chat
  }
}

void init();

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/app/sw.js").catch(() => {});
}
