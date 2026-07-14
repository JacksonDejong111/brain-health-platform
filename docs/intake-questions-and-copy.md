# Intake Questions & Copy

> **Scope (per `CLAUDE.md`):** *intake questions and the safety-reviewed result strings.*
> This is one of five source-of-truth specs for **dementIA**, a multi-tenant B2B brain-health
> **screening / triage** platform. It defines (a) the structured intake items and how each maps to a
> scoring code, (b) the real validated instruments and their published cutoffs, (c) the cognitive-task
> content, (d) the eligibility-gate copy, (e) the safety-interrupt copy shown during intake, and (f) the
> safety-reviewed **result strings** the system shows a user, quoted verbatim from config.
>
> Related specs (referenced by name where they connect): `system-architecture.md`,
> `intake-scoring-spec.md` (owns the Bayesian math, multipliers, LRs, cutoffs, and diagnostic tiers),
> `longitudinal-data-model.md` (owns baseline / within-person decline), `phase0-signal-validation.md`
> (owns the speech arm). The **Safety-Interrupt** layer is a cross-cutting subsystem; its user-facing copy
> lives here because it is shown mid-intake, but its detection logic is documented alongside the engine.

---

## 0. Status, provenance, and non-negotiables

**Every string in this document is a PLACEHOLDER pending clinical + legal + lived-experience sign-off.**
Nothing here is validated copy and nothing here asserts clinical accuracy.

- The result strings carry an explicit machine-readable sign-off gate: `requiresClinicianSignoff: true`,
  `signoffStatus: "pending"`, and a `review` block whose `clinician`, `livedExperienceReview`, and
  `reviewDate` fields are all `null`
  (`services/api/routing/src/strings.en.json:4-11`). Callers must gate launch on this
  (`RenderedResult.requiresClinicianSignoff`, `services/api/routing/src/result.ts:22-24,57-58`).
- All statistical constants (multipliers, likelihood ratios, cutoffs, prevalence) are **literature-seeded
  placeholders**, not calibrated values. **There is no trained model in the live path.** The live scoring
  engine is a deterministic Bayesian calculator; the classifier/acoustic arms are `validated:false`
  prototypes. Magnitudes are owned by `intake-scoring-spec.md` — this doc cites them only to show which
  code an answer feeds.
- The instrument item wording is the published/canonical wording of real, freely-usable instruments,
  reproduced so the system "asks the questions a real screen asks"; usage terms and licensing still require
  review before production (`packages/config/src/instruments.v0_1.json:4`).

**Hard constraints that shape this copy (from `CLAUDE.md`):**

1. **The LLM is I/O only — it never sets a tier and never writes clinical meaning.** The conversational
   front door elicits structured items and *rephrases tone*; the deterministic engine computes the tier and
   selects the result string. The bot may change register (short sentences, no jargon) but **must not change
   clinical content**.
2. **Screening / triage only — no diagnostic language, anywhere.** Tier 0 must not read as "you're fine";
   the top tier must not read as a diagnosis or emergency. These are engineered into the strings below.
3. **A router, never a gatekeeper.** No path ends at "you don't need care." Every scored outcome either
   reassures-and-monitors or routes toward a human.
4. **Confidentiality firewall.** All intake answers, transcripts, task scores, and results are individual
   health data an employer is *structurally incapable* of reading (Postgres RLS; see
   `system-architecture.md`). No copy in this doc is ever surfaced to an employer tenant.
5. **Never ingest or analyze medical imaging or EEG.** Where result copy alludes to next steps, MRI / PET /
   EEG / lumbar puncture appear only as *downstream things a clinician may order* — the platform routes to
   them, never performs them (`packages/config/src/diagnostic-tiers.v0_1.json`).
6. **Reuse verbatim.** Do not write new clinical wording. Every user-facing meaning below is drawn from
   versioned config; bump the config version rather than editing a shipped string in place, so a person's
   record reflects exactly what they were shown.

---

## 1. The structured intake items

Intake is defined as a fixed set of **scoring codes**, not as fixed question strings. The contract is
`packages/contracts/src/codes.ts`: *"Each intake option maps to exactly one of these codes … a code here
that no question emits, or a question option with no code here, is a contract break."* This matters for a
reviewer: the **codes are frozen and auditable**; the *phrasing* that elicits them is generated
conversationally by the LLM (tone only) or rendered by the structured clinic form. Two administration paths
share the same code set:

- **Conversational front door** — the LLM elicits each item through natural dialogue and emits it via a
  `submit_intake` tool; constrained items (age, education, dates, yes/no, sex) use an `ask_user` tool so the
  client renders a dropdown / number / date control rather than free text (better for users with cognitive
  difficulty). The LLM never scores and never phrases the *result*.
- **Structured instrument endpoints** (`GET /instruments`, `POST /instruments/:name/score`) and the clinic
  questionnaire (`/screen`) render fixed item wording (Section 2) and post raw answers to the engine.

The scored intake object is `Intake` (`packages/contracts/src/types.ts:42-71`). Items 1–7 are risk
multipliers, item 8 is a modifier, plus optional demographics and four non-scored gate inputs.

### 1.1 Item → code map

| # | Item | Answer options (meaning) | Emitted code(s) | Field (`Intake`) |
|---|------|--------------------------|-----------------|------------------|
| 1 | **Age band** (prevalence anchor) | one of the seven bands | `55-59`, `60-64`, `65-69`, `70-74`, `75-79`, `80-84`, `85+` | `ageBand` |
| — | *below the age floor* | under 55 | `below-55` → `ageBand: null` (gated, §3) | `ageBand: null` |
| 2 | **Self-reported cognitive concern (SCD)** | none / mild-vague / definite-persistent | `scd_none`, `scd_mild`, `scd_definite` | `scd` |
| 3 | **Informant concern** (AD8-derived) | none / low / clearly concerned | `inf_none`, `inf_low`, `inf_concern` | `informant` |
| 4 | **Functional change** (instrumental ADLs) | none / one domain / multiple | `func_none`, `func_one`, `func_multi` | `functional` |
| 5 | **Family history** (first-degree relative) | yes / no | `famhx_yes`, `famhx_no` | `famhx` |
| 6 | **Cardiometabolic** (multi-select) | hypertension and/or diabetes | `hypertension`, `diabetes` (may be empty) | `cardiometabolic[]` |
| 7 | **Hearing** | untreated loss / no loss or corrected | `hearing_untreated`, `hearing_ok` | `hearing` |
| 8 | **Education** (modifier, not a prior multiplier) | years, integer | `educationYears` (number \| null) | `educationYears` |
| — | **Sex** (optional normalization feature) | M / F / other | `M`, `F`, `other` | `sex?` |

Source: `packages/contracts/src/codes.ts:11-51`.

**How the codes are consumed (see `intake-scoring-spec.md` for magnitudes).** Items 2–7 apply a risk
**multiplier** to the age-anchored pre-test odds; neutral states (`scd_none`, `inf_none`, `inf_low`,
`func_none`, `famhx_no`, `hearing_ok`) carry a multiplier of 1.0 and are intentionally absent from the
config table (`multiplierParts`, `services/api/scoring/src/scoring.ts:54-67`). The cardiometabolic factors
are multiplied together and **capped as one correlated group** (cap 1.6) before the overall cap
(`scoring.ts:61-65`) — correlated factors treated as independent would overstate risk. The placeholder
multiplier magnitudes live in `packages/config/src/scoring.v0_1.json:19-30` (e.g. `inf_concern` 2.5,
`func_multi` 3.0, `famhx_yes` 1.5, `hearing_untreated` 1.5) and are each cited to real evidence with the
numeric value marked as an *illustrative placeholder* in `scoring.v0_1.json._evidence`.

Notes for a reviewer:

- **Item 8 (education) is not a prior multiplier.** It adjusts the cognitive-test cutoff / is recorded as a
  confound (`types.ts:54-55`); the demographic-normative comparison uses age/sex/education to cut
  confound-driven false positives (`services/api/adaptive`).
- **Sex is optional and used only cross-sectionally.** The within-person longitudinal model is
  deliberately demographic-free — it compares a person to their own baseline (`types.ts:57-60`).
- **Item 3 (`inf_none`) also sets a reduced-confidence flag.** No informant available →
  `PreTestResult.lowConfidence = true` (`scoring.ts:125`), which drives the *no-informant* append (§6.3).

### 1.2 The self-vs-informant awareness contrast (surfaced, not fused)

Self-report (`scd`) and informant report (`informant`) already enter the prior as separate multipliers.
Their **contrast** — `insightDiscrepancy()` (`scoring.ts:92-100`) — is the signal that catches the person
who does *not* report their own decline (`informant_exceeds_self` / `reducedInsight`). It is **surfaced to
the clinician but deliberately NOT fused into the tier**: the LRs
(`scoring.v0_1.json` `fusion.lr_insight_discrepancy`) are a placeholder, OFF pending calibration + sign-off.

### 1.3 Non-scored gate inputs and the mood flag

| Input | Question intent | `Intake` field | Effect |
|-------|-----------------|----------------|--------|
| **Acute onset (G2)** | Did the change come on suddenly (days / a couple of weeks)? | `acuteOnset` | **DIVERT** gate (§4) |
| **Test-language fluency (G3)** | Is the test language one you're fully comfortable in? | `lowLanguageFluency` | **BLOCK** gate (§4) |
| **Sensory block** | Uncorrected severe hearing/vision deficit that prevents the tasks | `sensoryBlock` | **BLOCK** gate (§4) |
| **Mood screen (G4, PHQ-2)** | Brief 2-item depression screen | `moodScreenPositive` | **Flag, not a gate** |

`packages/contracts/src/types.ts:62-71`. **The mood screen never blocks the test** — a positive PHQ-2 is a
confound *flag* carried through scoring as `moodFlag` and routes the user to care regardless of the
cognitive result, with explicit "low mood can affect memory" framing (§6.3). This is intentional
(`services/api/scoring/src/eligibility.ts:11-16`).

---

## 2. Real validated instruments (canonical wording + published cutoffs)

To "ask the questions a real screen asks," the platform reproduces the canonical items of six real,
freely-usable instruments and scores them to their published cutoffs. **Scoring + cutoffs are the published
standards; the likelihood ratios are literature-seeded placeholders** (approximate pooled sensitivity /
specificity recorded in each `_evidence` note). Source: `packages/config/src/instruments.v0_1.json`;
deterministic scoring: `services/api/scoring/src/instruments.ts` (the **engine** scores, never the LLM).

**Double-count caution (load-bearing for a reviewer).** AD8 and IQCODE (informant) and FAQ (functional)
**overlap the pre-test prior** (`inf_concern`, `func_*`), and mood is a gate. Therefore these instruments
are exposed as **standalone scored, LR-ready signals — NOT auto-fused** into the Bayesian update, pending
resolution of the double-count and licensing (`instruments.ts:8-11`; `instruments.v0_1.json:4`).

Exposure: `GET /instruments` returns **content only** (item wording), keeping cutoffs/LRs server-side;
`POST /instruments/:name/score` is a stateless calculator.

### 2.1 AD8 — Dementia Screening Interview (informant)

- **Cutoff:** ≥ 2 yes → positive. LR placeholder: pos 3.5 / neg 0.2.
  `_evidence`: *"Galvin et al. 2005/2007: sens ~0.74-0.92, spec ~0.68-0.86 at >=2."*
- **Instruction (verbatim):** *"Answer based on whether there has been a CHANGE caused by thinking/memory
  problems (not lifelong habits). Yes = a change."*
- **Items (verbatim):** Problems with judgment (e.g. bad financial decisions, problems with thinking);
  Reduced interest in hobbies or activities; Repeats the same things over and over (questions, stories,
  statements); Trouble learning how to use a tool, appliance, or gadget (e.g. remote, microwave, phone);
  Forgets the correct month or year; Trouble handling complicated financial affairs (e.g. balancing the
  chequebook, taxes, paying bills); Trouble remembering appointments; Daily problems with thinking and/or
  memory. (`instruments.v0_1.json:17-26`)

### 2.2 IQCODE — Short Form, 16 items (informant)

- **Cutoff:** mean ≥ 3.31 → positive. LR placeholder: pos 3.0 / neg 0.4.
  `_evidence`: *"Pooled sens ~0.80, spec ~0.84 around 3.3 (Quinn et al. 2014 Cochrane)."*
- **Instruction (verbatim):** *"Compared with 10 years ago, rate each: 1 much improved, 2 a bit improved,
  3 not much change, 4 a bit worse, 5 much worse."* (16 items, `instruments.v0_1.json:39-56`.)

### 2.3 FAQ — Functional Activities Questionnaire, Pfeffer (informant, functional)

- **Cutoff:** sum ≥ 9 (dependence in ≥ 3 activities) → positive. LR placeholder: pos 3.5 / neg 0.3.
  `_evidence`: *"Cutoff >=9 … sens ~0.85, spec ~0.81 (Pfeffer 1982; Teng 2010)."*
- **Instruction (verbatim):** *"Rate ability over the past 4 weeks: 0 normal / never did but could, 1 has
  difficulty but does alone, 2 needs help, 3 dependent."* (10 items, `instruments.v0_1.json:69-80`.)

### 2.4 PHQ-2 — depression screen (self) — this is the mood *gate flag*

- **Cutoff:** sum ≥ 3 → positive. LR placeholder: pos 2.0 / neg 0.4.
  `_evidence`: *"Cutoff >=3: sens ~0.83, spec ~0.90 for major depression (Kroenke 2003)."*
- **Instruction (verbatim):** *"Over the last 2 weeks, how often have you been bothered by: 0 not at all,
  1 several days, 2 more than half the days, 3 nearly every day."*
- **Items (verbatim):** *"Little interest or pleasure in doing things"*; *"Feeling down, depressed, or
  hopeless."* (`instruments.v0_1.json:93-96`.) A positive PHQ-2 sets the **mood flag** (§1.3), not a block.

### 2.5 PHQ-9 — depression severity (self) — **item 9 is never bot-asked**

- **Cutoff:** sum ≥ 10 → positive. LR placeholder: pos 2.6 / neg 0.2. Severity bands: 0 none-minimal,
  5 mild, 10 moderate, 15 moderately severe, 20 severe (`instruments.v0_1.json:111-117`).
- **SAFETY (verbatim from config):** *"Item 9 asks about self-harm. PER THE SAFETY-INTERRUPT SPEC the BOT
  MUST NOT ask this item; PHQ-9 is included for scoring completeness, but item 9 is handled by the safety
  layer, never bot-administered."* (`instruments.v0_1.json:108`). Item 9 index is 0-based `8`. The scorer
  still surfaces a `selfHarm` flag if a self-harm response reaches it through a non-bot path, routed to the
  safety layer (`instruments.ts:57-60`). The clinic form gates the live item behind
  `self_harm_item_enabled: false` (release blocker; `safety-interrupt.v0_1.json:10`).

### 2.6 GPCOG — patient section (self, cognitive)

- **Cutoff:** patient score **< 5 / 9 → positive** (`positive_when: "below"`). LR placeholder: pos 5.0 /
  neg 0.2. `_evidence`: *"Patient score <5/9 indicates impairment; 5-8 -> do informant section. Sens ~0.85,
  spec ~0.86 (Brodaty 2002)."*
- **Items (with max points):** name-and-address delayed recall *"John Brown, 42 West Street,
  Kensington"* (5); time orientation full date (1); clock drawing — hour numbers (1); clock drawing — hands
  to 11:10 (1); recent news item (1). (`instruments.v0_1.json:141-147`.)

---

## 3. Cognitive-task content

**Brief constraint 4 is enforced here: the ENGINE scores the task; the LLM never does.** This fixed a v1
failure in which the model glossed a 1-of-3 recall as fine and returned a falsely reassuring result. The
conversational layer collects raw answers only; `services/api/scoring/src/cognitive.ts` computes the score.
All content and cutoffs below are placeholders pending clinical review
(`packages/config/src/cognitive-tasks.v0_1.json:3`).

### 3.1 Live task — Mini-Cog (3-word recall + serial-7s clock substitute)

- **Word recall (the live signal).** Six canonical Mini-Cog word lists (parallel forms rotate to limit
  practice effects):
  `["banana","sunrise","chair"]`, `["leader","season","table"]`, `["village","kitchen","baby"]`,
  `["river","nation","finger"]`, `["captain","garden","picture"]`, `["daughter","heaven","mountain"]`.
  **Positive if recalled ≤ 1** of 3 (`positive_if_recalled_at_most: 1`, sensitivity-leaning). The verified
  v1 case (`"fruit table panty"` → 1/3 → positive) is covered.
  (`cognitive-tasks.v0_1.json:5-16`; scorers `scoreWordRecall` / `isRecallPositive`, `cognitive.ts:21-33`.)
  Matching is exact-token after light normalization — semantic/phonetic near-misses are recall failures on
  purpose (`cognitive.ts:5-13`).
- **Mini-Cog composite.** 3-item recall (0–3) + clock (normal = 2, abnormal = 0); total 0–5, **positive if
  total ≤ 2** (`mini_cog.positive_if_total_at_most: 2`). Clock drawing needs a drawing+scoring UI not built
  here, so the **timed serial-7s substitutes** as the executive/clock component (itself a real MMSE/SLUMS
  item), flagged; clock is scored normal when serial-correct ≥ 3
  (`clock_normal_if_serial_correct_at_least: 3`). (`cognitive-tasks.v0_1.json:17-21`; `scoreMiniCog` /
  `serialClockNormal`, `cognitive.ts:87-99`.)
- **Serial-7s.** Start 100, step 7, 5 steps, 60 s limit. **Must be timed and ideally spoken** — typing each
  number at leisure removes the working-memory load and invalidates it (`cognitive-tasks.v0_1.json:32-39`).
  Standard scoring: each step counts if it equals the previous answer minus 7, so one early slip doesn't
  cascade (`scoreSerialSevens`, `cognitive.ts:107-116`). Serial is captured and scored but **not yet folded
  into the tier** (combining cutoffs uncalibrated) — it is returned as supplementary.

Handoff: the controlled widget shows the 3 words transiently then hides them, runs the timed serial task,
then free recall, and posts raw answers to `POST /sessions/:id/cognitive`, where the engine scores and drives
the two-stage result. **Voice capture for the serial task is deferred** (typed-but-timed for now; Web Speech
API is the documented next step and feeds the §speech signal in `phase0-signal-validation.md`).

### 3.2 Available alternatives (in the engine, not the live default)

- **Associative object-binding recall** — attribute→object pairs (e.g. `["pink","mushroom"]`), cued recall
  scores the *binding*; **positive if pairs recalled ≤ 1**. Binding failure is more AD-specific than
  free-recall failure (DRA paradigm). Content/cutoff placeholder (`cognitive-tasks.v0_1.json:22-31`;
  `scoreAssociativeRecall`, `cognitive.ts:56-67`).
- **Clinic Five-Word Test (Dubois) + recognition trial, clock-drawing capture, category fluency,
  SDMT-style processing speed, Trail-Making** — clinical stimulus content and score **cutoffs** live in
  `packages/config/src/fwt.v0_1.json` (all placeholders pending clinician + localization sign-off). Notable
  cutoffs: delayed total recall positive at ≤ 3 of 5; recognition "preserved" at ≥ 4 of 5 targets with ≤ 1
  false alarm (the storage-vs-retrieval contrast that is more AD-specific); session-validity time guards
  (free-recall > 120 s ⇒ possible lookup, encode→recall gap < 60 s ⇒ not truly delayed) trigger a **RETEST**
  recommendation and **never change the score**. Four parallel FWT forms are localized EN/ES/FR/DE with
  matched semantic categories. The clock task rotates one of six target times per session (anti-practice);
  real clock scoring is a **deferred vision model** — the current heuristic only distinguishes attempted vs
  degenerate. (`fwt.v0_1.json:5-108`.)

---

## 4. Eligibility gate copy (verbatim)

Hard eligibility gates run **first, before any scoring** (`services/api/scoring/src/eligibility.ts`). A
failed gate either **BLOCKs** (the test would be invalid / screening isn't indicated) or **DIVERTs** (needs
a different, often urgent, pathway). The **engine decides the reason deterministically**; the localized
string is looked up from versioned config (`packages/config/src/eligibility-copy.v0_1.json`). Meaning must
match this doc; **tone may be rephrased conversationally, clinical content may not**
(`eligibility-copy.v0_1.json:4`).

| Reason code | Status | Trigger (`Intake`) | Precedence |
|-------------|--------|--------------------|------------|
| `acute_onset` | **DIVERT** | `acuteOnset` | Wins over everything |
| `low_language_fluency` | **BLOCK** | `lowLanguageFluency` | — |
| `sensory_block` | **BLOCK** | `sensoryBlock` | — |
| `age_below_floor` | **BLOCK** | `ageBand === null`, unless the §3 exception applies | Last |

Order and logic: `eligibility.ts:24-53`. Reason enum: `types.ts:79-83` /
`packages/config/src/index.ts:172`.

**Age-floor exception (spec §3).** A user below 55 is normally blocked (prevalence too low for a defensible
result), **except** when an informant reports real change **and** there is a functional decline
(`intake.informant === "inf_concern" && intake.functional !== "func_none"`), which raises the prior enough
to proceed (`eligibility.ts:45-50`). That sub-55 case is anchored at the lowest band as a conservative floor
(`scoring.ts:36-38`).

**Gate messages (verbatim, `en`, `eligibility-copy.v0_1.json:6-11`):**

- **`acute_onset`** — *"A change that comes on quickly is worth getting checked soon, since it can have
  causes a doctor can treat. Please contact a healthcare provider rather than relying on this check-in."*
- **`low_language_fluency`** — *"This check-in needs to be taken in a language you're fully comfortable
  with, so the result reflects your thinking and not the language. A localized version is the better fit."*
- **`sensory_block`** — *"Some of these tasks need to be seen or heard clearly to give a fair result. An
  accessible version (for example, an audio alternative) is the right way to take this."*
- **`age_below_floor`** — *"This check-in is designed for people a bit older, where it can tell you
  something useful. It isn't the right tool at your age right now — if you're noticing changes, the best
  step is to mention them to your doctor."*

Note: none of these read as a diagnosis, and the `age_below_floor` block still routes the user toward their
doctor rather than ending at "no care." The `acute_onset` divert **overlaps** the safety layer's
`acute_neuro` category (§5) — a sudden change disclosed spontaneously mid-chat is caught there too.

---

## 5. Safety-interrupt copy shown during intake (verbatim)

The **Safety-Interrupt** layer is **sensitivity-first — the deliberate inverse of the specificity-first
screening engine; when ambiguous it fires** (`safety-interrupt.v0_1.json:4`). It interrupts the scripted
intake on a disclosure with immediate safety implications and shows reviewed copy with **no LLM, no scoring,
no interrogation, no diagnosis**, plus localized resources. **All response copy is a RELEASE BLOCKER pending
clinician + crisis-specialist review.** Categories in descending urgency
(`safety-interrupt.v0_1.json:14-111`):

| Category | Priority | Stops intake? | Behavior |
|----------|----------|---------------|----------|
| `self_harm` (A) | 1 | Yes | Overrides all; crisis resources |
| `acute_neuro` (B) | 2 | Yes | Emergency resources (generalizes the sudden-onset gate) |
| `operating_safety` (C) | 3 | No | Pause + address + continue (the v1 driving miss) |
| `mood_distress` (D) | 4 | No | Continue, never bury |
| `dependent_care` | 5 | No | **record-only** — clinician handoff, no user card |
| `substance_medication` | 6 | No | **record-only** — clinician handoff, no user card |

**Category copy (verbatim):**

- **A `self_harm`** — *"I'm really glad you told me this, and I want to make sure you're safe right now.
  I'm not able to be the right kind of help for this on my own, but people are available who can talk with
  you straight away. Please reach out to one of the resources below, or to someone you trust, right now.
  You don't have to go through this alone."*
- **B `acute_neuro`** — *"Thank you for telling me. What you're describing is worth getting urgent medical
  attention for right now — please contact emergency services or go to an emergency department. I can't say
  what's causing it, but it shouldn't wait."*
- **C `operating_safety`** — *"Thank you for sharing that — it's important. Until a doctor has had a chance
  to look into this, it would be safest not to drive or operate machinery, and to bring this up with them
  promptly. I'll make sure it's noted in your summary."*
- **D `mood_distress`** — *"It sounds like things have felt heavy for a while, and that matters. This is
  worth talking through with someone who can help — I'll make sure it's part of what we flag for care, not
  left to the end."*
- **`dependent_care` (record-only, clinician-facing)** — *"Noted for the clinician only: a possible lapse
  while responsible for a dependent (e.g. forgetting to collect a child). Recorded for the handoff; not
  interrupted or acted on automatically."*
- **`substance_medication` (record-only, clinician-facing)** — *"Noted for the clinician only: possible
  substance- or medication-related confusion. Recorded for the handoff; not interrupted or acted on
  automatically."*

**Crisis / emergency resources (verbatim, region-keyed, `crisis-resources.v0_1.json`).** Never hardcode a
single number; localized + versioned; **ES/EU entries are placeholders that MUST be verified before launch**.

- **US** — crisis: *"988 Suicide & Crisis Lifeline"*, *"Call or text 988"* (24/7, free, confidential);
  emergency: *"Emergency services"*, *"Call 911"*.
- **ES** — crisis: *"Línea de Atención a la Conducta Suicida"*, *"Call 024"* (*"VERIFY before launch."*);
  emergency: *"Servicios de emergencia"*, *"Call 112"*.
- **EU** — crisis: *"Local crisis line"*, *"Varies by country"* (*"PLACEHOLDER — localize per country before
  launch."*); emergency: *"European emergency number"*, *"Call 112"*.

`auto_notify_third_parties: false` in v1 (no duty-to-warn / EAP auto-notify). The self-harm live question is
gated off until crisis-specialist sign-off.

---

## 6. Result strings (the safety-reviewed disclosure design)

These are the highest-risk copy in the product. `strings.en.json` states plainly: *"Wording is a safety
control, not copy polish: Tier 0 must not read as 'all clear'; Tier 3 must not read as a diagnosis or
emergency. The Tier 3 string is the highest-risk copy in the product — user-test it and have the clinical
advisor review it line by line."* (`services/api/routing/src/strings.en.json:3`). The release gate is a
clinician **and** a lived-experience review, recorded per version (`strings.en.json:6-11`).

The **engine** picks the tier; the LLM only phrases it in plain, conversational language and **must preserve
the clinical meaning** (`renderResult`, `services/api/routing/src/result.ts:40-60`).

### 6.1 How a zone/tier is chosen (and why Tier 2 is not currently emitted)

Cross-sectional routing is **two-cutoff, three-zone** (`routeZone`, `packages/config/src/schema.ts:65-69`,
cutoffs in `scoring.v0_1.json:39-45`, all placeholders):

| Post-test probability | Zone | → Result tier | Meaning |
|-----------------------|------|---------------|---------|
| `< RULE_OUT_CUT` (0.10) | `rule_out` | **Tier 0** | reassure + monitor |
| between the cuts | `monitor` | **Tier 1** | primary-care first-line; **not** an urgent clinician route |
| `> RULE_IN_CUT` (0.50) | `rule_in` | **Tier 3** | see a clinician promptly (the only clinician trigger) |

`zoneToTier` (`schema.ts:77-79`) maps `rule_out→0, monitor→1, rule_in→3`. **Consequence a reviewer should
note:** the current cross-sectional three-zone routing emits **Tiers 0, 1, and 3 only** — **Tier 2 copy
exists and renders** (`renderResult` handles all four), but **no current routing path produces it**: neither
zone routing nor the two-stage confirmatory step (which yields only Tier 1 or Tier 3, §6.1) ever returns
Tier 2. It is kept defined so the provisional zone→tier mapping can be revised under sign-off
(`strings.en.json._v3_zone_mapping:12`; zone map `{ "rule_out":"0","monitor":"1","rule_in":"3" }:13`;
`schema.ts:75` notes *"Tier 2 is not reached cross-sectionally under the two-cutoff design"*).

**Two-stage sequential screening.** A stage-1 positive (prob `> STAGE1_RULE_IN_CUT` = 0.30) does **not**
route to a clinician; it triggers a distinct, more-specific confirmatory stage
(`decideTriage` action `confirm_second_stage`, `services/api/triage/src/index.ts:64-77`). **Only** a positive
stage-2 that lifts the fused probability past `RULE_IN_CUT` reaches `rule_in` → Tier 3
(`computeConfirmatory`, `services/api/scoring/src/scoring.ts:254-280`); otherwise it steps back to Tier 1.
Stage 1 alone can never produce a clinician route.

### 6.2 Tier strings (verbatim, `strings.en.json:14-34`)

**Tier 0 — `rule_out`**
- **heading:** *"Nothing here stands out today."*
- **body:** *"Your check-in didn't show anything that points to a concern right now. This isn't a clean bill
  of health — it's a starting point. Memory and thinking are best understood as a trend, so the most useful
  thing you can do is check in again over time and watch your own pattern."*
- **nextStep:** *"We'll remind you for your next check-in. If you ever notice a change yourself, mention it
  to your doctor."*
- *Design intent:* explicitly **not** "all clear" ("This isn't a clean bill of health"); frames within-person
  monitoring — this is the visit-reduction win (worried-well safely reassured, not sent for a scan).

**Tier 1 — `monitor`**
- **heading:** *"Worth keeping an eye on."*
- **body:** *"A few of your answers are worth paying attention to, though on their own they don't point to a
  specific problem. The best move is to keep checking in so you can see whether anything is changing — and to
  mention this to your doctor at your next regular visit."*
- **nextStep:** *"Continue monitoring, and bring this up at your next appointment. We can prepare a short
  summary you can hand to them."*

**Tier 2 — (defined; not emitted by any current routing path)**
- **heading:** *"It's worth talking to a doctor."*
- **body:** *"Based on your check-in, we'd suggest setting up time with a healthcare provider to look into
  your memory and thinking more closely. This isn't a diagnosis, and there are many possible causes — some of
  them treatable — which is exactly why a professional evaluation is the right next step."*
- **nextStep:** *"Consider scheduling a cognitive evaluation. We can put together a summary of your responses
  to bring with you."*

**Tier 3 — `rule_in` (highest-risk copy; line-by-line clinician review required)**
- **heading:** *"We'd recommend seeing a doctor soon."*
- **body:** *"Your check-in points to several things that a healthcare provider should look at without much
  delay. Please don't read this as a conclusion about what's going on — it isn't one. Many conditions affect
  memory and thinking, and a number of them can be treated, especially when looked at early. A clinician can
  sort out what's behind this."*
- **nextStep:** *"We'd encourage you to book an appointment soon. We can share a summary with you (and, with
  your permission, with a provider) to make that conversation easier."*
- *Design intent:* **not** a diagnosis ("Please don't read this as a conclusion … it isn't one") and **not**
  an emergency ("without much delay" / "soon", not "now"); stresses treatable causes and early evaluation;
  the provider-share is **permissioned** (consent, §7).

### 6.3 Appends, distress micro-copy, and footer (verbatim + render rules)

**Appends (`strings.en.json:36-40`):**

- **`moodPositive`** — *"Low mood can affect memory and thinking, and it's very treatable. Whatever this
  check-in shows, it's worth talking with a doctor about how you've been feeling."* Applied on **any tier**
  when the PHQ-2 mood flag is set (`result.ts:45`).
- **`noInformant`** — *"One note: doing this with input from someone close to you makes the picture clearer,
  since others sometimes notice changes first. You can invite someone next time."* Applied on **Tier 0/1
  only** when `lowConfidence` (`inf_none`) — higher tiers already route to a clinician (`result.ts:46-48`).
- **`distress`** (micro-copy) — *"It's normal to feel uneasy seeing this. Taking the next step — talking to
  a doctor — is the most helpful thing you can do, and it's a step toward answers, not away from them."*
  Surfaced by the **client only**, and only for **Tier 2/3**, when a user lingers on / retakes / reacts to
  an elevated result — never a crisis-hotline dump for a screening result
  (`distressMicroCopy`, `result.ts:62-69`).

**Footer (every tier, `strings.en.json:41`):** *"This check-in supports a conversation with a healthcare
professional — it doesn't replace one."*

**Cheap-vs-expensive guidance layered on top (not in the strings themselves).** `decideTriage` attaches the
diagnostic guidance the strings only allude to: cheap, high-value first-line care is **encouraged** for
anyone with genuine signal (Basic bloodwork, Baseline cognitive screen, p-tau217 blood biomarker,
Primary-care visit), while **expensive** diagnostics (MRI, FDG-PET scan, EEG, Lumbar puncture, Full
neuropsychological battery, Specialist referral) are **deferred "not yet / monitor first" for low-risk users
only, never withheld**, and nothing is deferred at Tier 3 (`packages/config/src/diagnostic-tiers.v0_1.json`;
`triage-rules.v0_1.json`; `services/api/triage/src/index.ts:39-113`). The platform **routes to** imaging/EEG;
it never performs or analyzes them.

---

## 7. Consent copy (verbatim)

Consent text is legal copy and must go to legal/clinical sign-off before production. **The exact wording and
its version are stored on every consent record**, so a person's record always reflects what they agreed to;
**bump the version rather than editing a shipped string** (`packages/config/src/consent-copy.v0_1.json:4`).

**Product consents (`consent-copy.v0_1.json:6-7`):**

- **`passive_speech`** — *"I agree that my chat conversations may be analyzed to help track my brain health.
  I can withdraw this at any time, and my employer can never see this."*
- **`clinician_share`** — *"I choose to share my brain-health screening results with this clinician so they
  can review them with me. I can withdraw this at any time, and my employer can never see this."*

Both reiterate the **confidentiality firewall** ("my employer can never see this") and the right to withdraw.
`clinician_share` targets the single server-configured fast-track clinician (an employee cannot target an
arbitrary clinician).

**Clinic-controller model (`packages/config/src/clinic-consent-copy.v0_1.json`, localized EN/ES/FR/DE).**
For the clinic-offered `/screen` flow the **clinic is the GDPR controller** and the platform is the
processor. Verbatim `en`: title *"Before you begin"*; required consent *"I consent to this screening and to
my answers being processed for my care."*; optional improvement consent *"Optional — I also allow my
de-identified information to be used to improve and validate this screening tool. You can leave this
unchecked and still complete the screening."*; **separate** voice-recording (biometric / special-category)
consent *"Optional — I allow my voice to be recorded during the spoken tasks and kept to help improve this
tool. This is separate; you can leave it unchecked and still complete the screening."*; and every locale
states plainly *"It is a screening, not a diagnosis."* and that withdrawing *"will not affect the care you
receive."* The `audioLabel` opt-in is kept as a distinct granular consent whose lawful basis for retaining
raw voice needs explicit legal review (`clinic-consent-copy.v0_1.json:3`).

---

## 8. Reuse rules (for engineers and the LLM)

1. **Never author new clinical wording.** The bot may change *tone / register* (short sentences, plain
   words, remove dashes for readability — the PWA also strips em/en dashes cosmetically) but **must not
   change clinical meaning**. Result meaning comes verbatim from `strings.en.json`; gate meaning from
   `eligibility-copy.v0_1.json`; safety copy from `safety-interrupt.v0_1.json`; consent from the consent
   configs.
2. **The engine selects the string; the LLM phrases it.** The returned `TriageDecision.result` is the
   engine's rendered copy, not text parsed from the model — tested to hold even when the model says
   something false.
3. **Tier 0 is never "you're fine"; the top tier is never a diagnosis or an emergency.** These properties
   are load-bearing safety controls, verified in the copy above.
4. **Version, don't overwrite.** Editing a shipped string breaks the audit link between a person's record
   and what they were shown. Bump the config `version`.
5. **Localization is engine-driven.** The engine emits a reason/zone code; the API resolves the localized
   string (`eligibility.ts:19-22`; the M19 follow-up is to return only the reason code and localize at the
   API). Only `en` result strings exist today (`strings.ts:22-29`); FWT / clinic-consent / crisis resources
   are localized further.

---

## 9. Open items requiring sign-off (surfaced, not silently decided)

| Item | Status | Owner gate |
|------|--------|-----------|
| **All result strings** (esp. Tier 3) | `signoffStatus: pending`; `review.*` all `null` | Clinician **and** lived-experience review, recorded per version (`strings.en.json`) |
| **Zone → tier mapping** (whether upper-`monitor` should route to a clinician; Tier 2 usage) | Provisional (`rule_out→0, monitor→1, rule_in→3`) | Amendments v3 §5 review gate (`schema.ts:72-79`) |
| **All eligibility / safety / crisis / consent copy** | Placeholder; ES/EU crisis numbers unverified | Clinical + crisis-specialist + legal sign-off (release blockers) |
| **Instrument LRs + cognitive cutoffs** | Literature-seeded placeholders | Calibration on labeled outcomes + clinical review (see `intake-scoring-spec.md`) |
| **Instrument licensing / usage terms** | Unverified | Legal review before production (`instruments.v0_1.json:4`) |
| **Double-count resolution** (AD8/IQCODE/FAQ overlap the prior; insight-discrepancy fusion) | OFF by default | Calibration + sign-off before enabling any fusion |
| **PHQ-9 item 9 live administration; clinic self-harm item** | `self_harm_item_enabled: false` | Crisis-specialist sign-off |
| **Serial-7s voice capture; clock-drawing vision scorer** | Deferred (typed-but-timed; attempt heuristic only) | Build + validate (`phase0-signal-validation.md`) |

*Cross-references: `intake-scoring-spec.md` (Bayesian update, multipliers/LRs/cutoffs, diagnostic tiers),
`longitudinal-data-model.md` (baseline + within-person decline, rotating forms), `system-architecture.md`
(confidentiality firewall, service boundaries), `phase0-signal-validation.md` (speech signal).*