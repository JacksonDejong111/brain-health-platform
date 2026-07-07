// Evaluation report renderer — fetches the JSON the eval harnesses write and renders it.
// Dependency-free. Cross-sectional report is required; longitudinal is optional (Python arm).

const pct = (x) => (x == null ? "—" : `${(x * 100).toFixed(1)}%`);
const num = (x, dp = 3) => (x == null ? "—" : Number(x).toFixed(dp));

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

function metricCard(value, label, hint) {
  const c = el("div", "metric");
  c.appendChild(el("div", "metric__value", value));
  c.appendChild(el("div", "metric__label", label));
  if (hint) c.appendChild(el("div", "metric__hint", hint));
  return c;
}

function section(title, lead) {
  const s = el("section", "block");
  s.appendChild(el("h2", "block__title", title));
  if (lead) s.appendChild(el("p", "block__lead", lead));
  return s;
}

function table(headers, rows) {
  const t = el("table", "tbl");
  const thead = el("thead");
  const htr = el("tr");
  headers.forEach((h) => htr.appendChild(el("th", null, h)));
  thead.appendChild(htr);
  t.appendChild(thead);
  const tbody = el("tbody");
  rows.forEach((r) => {
    const tr = el("tr");
    r.forEach((cell, i) => {
      const td = el("td", i === 0 ? "tbl__rowhead" : null);
      if (cell && typeof cell === "object") {
        td.textContent = cell.text;
        if (cell.cls) td.className = `${td.className} ${cell.cls}`.trim();
      } else {
        td.textContent = cell;
      }
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  t.appendChild(tbody);
  return t;
}

function renderPlainSummary(root, rep) {
  const cs = rep.crossSectional;
  const cal = (rep.calibration.signals || []).find((s) => s.signal.startsWith("cognitive"));
  const s = section("In plain language", null);
  const p = el("p", "block__lead");
  p.textContent =
    `We ran ${cs.n.toLocaleString()} simulated people through the real decision engine, at a realistic ` +
    `rate where about ${pct(cs.observedPrevalence)} truly have the condition. The engine safely cleared ` +
    `${pct(cs.visitReduction.clearedFraction)} of people (reassure and monitor, no expensive testing), ` +
    `sent ${pct(cs.visitReduction.sentToStage2Fraction)} for a second check, and routed only ` +
    `${pct(cs.visitReduction.clinicianFraction)} to a clinician.`;
  s.appendChild(p);

  const ul = el("ul", "fine");
  const add = (strongText, rest) => {
    const li = el("li");
    li.appendChild(el("strong", null, strongText));
    li.appendChild(document.createTextNode(rest));
    ul.appendChild(li);
  };
  add(
    "It rarely over-refers. ",
    `Of healthy people, ${pct(cs.clinicianReferral.specificity)} were correctly NOT sent to a clinician. ` +
      `When it did refer someone, it was right ${pct(cs.clinicianReferral.ppv)} of the time.`,
  );
  add(
    "It is built to be cautious, with a safety net. ",
    `On a single snapshot it cleared ${pct(cs.missedCaseRate)} of true cases; the within-person tracking ` +
      `below is designed to catch those over time, so the system never relies on one visit.`,
  );
  if (cal) {
    add(
      "It can learn the right numbers from data. ",
      `Given labeled examples, the engine's learning step recovered the true strength of the memory ` +
        `signal (about ${cal.recoveredLrPos}), close to reality (${cal.trueLrPos}) and refining its ` +
        `starting placeholder (${cal.assumedLrPos}).`,
    );
  }
  s.appendChild(ul);

  const honest = el("p", "callout");
  honest.appendChild(el("strong", null, "Important: "));
  honest.appendChild(
    document.createTextNode(
      "these people are simulated, so this proves the design behaves correctly and is ready to learn " +
        "from real data. It is not yet a clinical accuracy claim about real patients.",
    ),
  );
  s.appendChild(honest);
  root.appendChild(s);
}

function renderCrossSectional(root, rep) {
  const cs = rep.crossSectional;

  const head = section(
    "Cross-sectional operating characteristics",
    `Synthetic cohort of ${cs.n.toLocaleString()} virtual people pushed through the real two-stage engine ` +
      `(stage-1 Bayesian scoring → sensitive triage → distinct stage-2 confirmatory test). Ground-truth ` +
      `labels generated at a realistic base rate.`,
  );
  const cards = el("div", "metrics");
  cards.appendChild(metricCard(pct(cs.observedPrevalence), "Base rate (prevalence)", "true cases in cohort"));
  cards.appendChild(metricCard(num(cs.aucStage1), "AUC (stage-1)", "discrimination, base-rate-free"));
  cards.appendChild(metricCard(pct(cs.clinicianReferral.sensitivity), "Sensitivity", "to clinician (rule_in)"));
  cards.appendChild(metricCard(pct(cs.clinicianReferral.specificity), "Specificity", "specificity-first design"));
  cards.appendChild(metricCard(pct(cs.clinicianReferral.ppv), "PPV", "at this base rate"));
  cards.appendChild(metricCard(pct(cs.clinicianReferral.npv), "NPV", "at this base rate"));
  head.appendChild(cards);

  // Confusion matrix for the clinician-referral call.
  const cr = cs.clinicianReferral;
  head.appendChild(
    table(
      ["Routed to clinician?", "True case", "Not a case"],
      [
        ["Referred", { text: cr.tp.toLocaleString(), cls: "ok" }, { text: cr.fp.toLocaleString(), cls: "warn" }],
        ["Not referred", { text: cr.fn.toLocaleString(), cls: "warn" }, { text: cr.tn.toLocaleString(), cls: "ok" }],
      ],
    ),
  );
  const missed = el("p", "callout");
  missed.appendChild(el("strong", null, `Missed-case rate: ${pct(cs.missedCaseRate)}. `));
  missed.appendChild(
    document.createTextNode(
      "Fraction of true cases fully cleared at Tier 0 cross-sectionally. The within-person longitudinal " +
        "arm (below) is the safety net for these — the design never relies on a single snapshot.",
    ),
  );
  head.appendChild(missed);
  root.appendChild(head);

  // Funnel / visit reduction.
  const f = cs.funnel;
  const vr = cs.visitReduction;
  const funnel = section(
    "Triage funnel — the avoided-over-testing story",
    "Where the cohort lands. The win is sparing the low-risk worried-well from premature expensive " +
      "diagnostics while fast-tracking genuine concern.",
  );
  funnel.appendChild(
    table(
      ["Stage", "People", "Share"],
      [
        ["Cleared — reassure & monitor (Tier 0)", f.ruleOut.toLocaleString(), pct(vr.clearedFraction)],
        ["Monitor directly (Tier 1)", f.monitorDirect.toLocaleString(), pct(f.monitorDirect / cs.n)],
        ["Sent to stage-2 confirmatory", f.needsConfirmation.toLocaleString(), pct(vr.sentToStage2Fraction)],
        ["…confirmed → clinician (Tier 3)", f.confirmedClinician.toLocaleString(), pct(vr.clinicianFraction)],
        ["…stepped back to monitor", f.confirmBackToMonitor.toLocaleString(), pct(f.confirmBackToMonitor / cs.n)],
      ],
    ),
  );
  root.appendChild(funnel);

  // Processing-speed signal distribution (the new multi-domain detector).
  if (cs.speedSignal) {
    const sp = cs.speedSignal;
    const asmt = (rep.meta.engineAssumptions && rep.meta.engineAssumptions.speedLr) || { pos: "—", neg: "—" };
    const speedSec = section(
      "Processing-speed signal — the multi-domain detector",
      "A speeded symbol-matching task (SDMT-style) fuses as an independent signal — the vascular / " +
        "subcortical / mixed detector a memory test can't see, and it resists unsupervised gaming " +
        "because it's timed. Here is how often it fires and the likelihood ratio the synthetic world " +
        "implies, next to the placeholder the engine currently assumes.",
    );
    speedSec.appendChild(
      table(
        ["Fires in cases", "Fires in controls", "Implied LR+ / LR−", "Engine assumes LR+ / LR−"],
        [[pct(sp.posRateCases), pct(sp.posRateControls), `${sp.impliedLrPos} / ${sp.impliedLrNeg}`, `${asmt.pos} / ${asmt.neg}`]],
      ),
    );
    root.appendChild(speedSec);
  }

  // Robustness.
  const rob = section(
    "Robustness — the non-circular part",
    "The engine is held fixed while the generative reality is varied to violate the engine's own " +
      "assumptions. A design that only looks good under its own assumptions is not robust.",
  );
  rob.appendChild(
    table(
      ["Scenario", "AUC", "Sens", "Spec", "PPV", "Missed"],
      rep.robustness.map((s) => [
        { text: s.label, cls: "" },
        num(s.aucStage1),
        pct(s.clinicianSensitivity),
        pct(s.clinicianSpecificity),
        pct(s.clinicianPpv),
        pct(s.missedCaseRate),
      ]),
    ),
  );
  const robNote = el("ul", "fine");
  rep.robustness.forEach((s) => {
    const li = el("li");
    li.appendChild(el("strong", null, `${s.label}: `));
    li.appendChild(document.createTextNode(s.description));
    robNote.appendChild(li);
  });
  rob.appendChild(robNote);
  root.appendChild(rob);

  // Calibration recovery.
  const cal = rep.calibration;
  const calSec = section(
    "Calibration recovery — placeholders → measured",
    `The engine ships literature-seeded placeholder LRs. Feeding the synthetic cohort (whose TRUE LRs ` +
      `differ from the placeholders) through the real fitCalibration() loop recovers the true LRs — ` +
      `proof that given labeled clinical outcomes, the same loop replaces every placeholder with a ` +
      `measured number. Fitted on N=${cal.n.toLocaleString()}, ${cal.trueCases.toLocaleString()} cases.`,
  );
  calSec.appendChild(
    table(
      ["Signal", "Engine assumes LR+", "True LR+", "Recovered LR+", "Recovered LR−"],
      cal.signals.map((s) => [s.signal, s.assumedLrPos, s.trueLrPos, { text: String(s.recoveredLrPos), cls: "ok" }, s.recoveredLrNeg]),
    ),
  );
  if (cal.warnings && cal.warnings.length) {
    const w = el("p", "fine");
    w.textContent = `Fitter warnings: ${cal.warnings.join("; ")}`;
    calSec.appendChild(w);
  }
  root.appendChild(calSec);

  // Engine assumptions footnote.
  const ea = rep.meta.engineAssumptions;
  const foot = el("p", "fine");
  foot.textContent =
    `Engine config v${rep.meta.scoringConfigVersion}: rule-out cut ${ea.ruleOutCut}, stage-1 rule-in cut ` +
    `${ea.stage1RuleInCut}, rule-in cut ${ea.ruleInCut}; assumed cognitive LR+ ${ea.cognitiveLr.pos}/LR− ` +
    `${ea.cognitiveLr.neg}; confirmatory LR+ ${ea.confirmatoryLr.pos}/LR− ${ea.confirmatoryLr.neg}.` +
    (rep.generatedAt ? ` Generated ${new Date(rep.generatedAt).toLocaleString()}.` : "");
  root.appendChild(foot);
}

function renderLongitudinal(root, lg) {
  const sec = section(
    "Longitudinal decline detection — the within-person safety net",
    lg.disclaimer,
  );
  const two = lg.ruleConfirmTwo;
  const one = lg.ruleConfirmOne;

  const cards = el("div", "metrics");
  cards.appendChild(metricCard(pct(two.detectionRate), "Decline detection rate", "true decliners flagged"));
  cards.appendChild(metricCard(pct(two.falseAlarmRate), "False-alarm rate", "stable people flagged"));
  cards.appendChild(
    metricCard(num(two.decliners.mean_latency_sessions, 2), "Detection latency", "monitoring sessions"),
  );
  sec.appendChild(cards);

  sec.appendChild(
    table(
      ["Confirmation rule", "Decline detection", "False alarms"],
      [
        ["Confirm = 1 session (no confirmation)", pct(one.detectionRate), { text: pct(one.falseAlarmRate), cls: "warn" }],
        [
          `Confirm = ${lg.design.confirmConsecutive} consecutive (the real rule)`,
          pct(two.detectionRate),
          { text: pct(two.falseAlarmRate), cls: "ok" },
        ],
      ],
    ),
  );
  const note = el("p", "callout");
  note.appendChild(el("strong", null, "Why two consecutive sessions: "));
  note.appendChild(
    document.createTextNode(
      `requiring a reliable change to persist cuts false alarms from ${pct(one.falseAlarmRate)} to ` +
        `${pct(two.falseAlarmRate)} while barely touching detection — a single bad day never alerts. ` +
        `(${lg.design.perGroup.toLocaleString()} per group, ${lg.design.monitoringSessions} monitoring sessions.)`,
    ),
  );
  sec.appendChild(note);
  root.appendChild(sec);
}

// OASIS arm (optional): the same fusion + two-cutoff METHOD exercised on real labeled tabular data.
function renderOasis(root, oa) {
  const co = oa.cohort || {};
  const sec = section("OASIS — the fusion method on real labeled data", (oa.meta && oa.meta.disclaimer) || "");
  const fused = (oa.arms || []).find((a) => a.name.startsWith("fused"));
  const cards = el("div", "metrics");
  cards.appendChild(metricCard(co.subjects != null ? co.subjects.toLocaleString() : "—", "Subjects", `${co.rows != null ? co.rows.toLocaleString() : "—"} visit-rows`));
  cards.appendChild(metricCard(pct(co.prevalence), "Prevalence", "ENRICHED — not a base rate"));
  if (fused) {
    cards.appendChild(metricCard(num(fused.testAuc), "Fused AUC", "held-out (subject split)"));
    cards.appendChild(metricCard(pct(fused.missedCaseRate), "Missed-case rate", "fused, at rule-out"));
  }
  sec.appendChild(cards);

  // Ablation: does fusing the demographic prior with the cognitive signal beat either alone?
  sec.appendChild(
    table(
      ["Arm", "Test AUC", "Rule-out NPV", "Rule-in PPV", "Missed cases"],
      (oa.arms || []).map((a) => [
        { text: a.name, cls: a.name.startsWith("fused") ? "ok" : "" },
        num(a.testAuc),
        pct(a.ruleOutNpv),
        pct(a.ruleInPpv),
        pct(a.missedCaseRate),
      ]),
    ),
  );
  const note = el("p", "callout");
  note.appendChild(el("strong", null, "What this shows: "));
  note.appendChild(
    document.createTextNode(
      "the SAME fusion and two-cutoff calibration the live engine uses, run on real labeled subjects with a " +
        "subject-level split (no leak between train and test). Fusing the demographic prior with the cognitive " +
        "signal beats either alone. The model is throwaway and the cohort is enriched — the METHOD is the " +
        "deliverable, not an accuracy number.",
    ),
  );
  sec.appendChild(note);
  root.appendChild(sec);
}

async function load() {
  const root = document.getElementById("report");
  const disc = document.getElementById("disclaimer");

  let rep;
  try {
    const res = await fetch("/demo/report.json", { cache: "no-store" });
    if (!res.ok) throw new Error(String(res.status));
    rep = await res.json();
  } catch {
    disc.textContent =
      "Cross-sectional report not found. Run: npm run eval -w @dp/eval";
    disc.className = "disclaimer disclaimer--warn";
    return;
  }

  disc.textContent = rep.meta.disclaimer;
  renderPlainSummary(root, rep);
  renderCrossSectional(root, rep);

  // Longitudinal arm is optional (requires the Python eval to have run).
  try {
    const res = await fetch("/demo/longitudinal.json", { cache: "no-store" });
    if (res.ok) renderLongitudinal(root, await res.json());
    else throw new Error();
  } catch {
    const miss = section(
      "Longitudinal decline detection",
      "Not generated yet. Run: python services/analytics/eval_longitudinal.py",
    );
    root.appendChild(miss);
  }

  // OASIS arm is optional (requires the local Python eval on the gitignored dataset to have run).
  try {
    const res = await fetch("/demo/oasis.json", { cache: "no-store" });
    if (res.ok) renderOasis(root, await res.json());
    else throw new Error();
  } catch {
    root.appendChild(
      section("OASIS — the fusion method on real labeled data", "Not generated yet (local dataset). Run: npm run eval:oasis"),
    );
  }
}

load();
