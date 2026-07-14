# Intake Scoring — Bayesian Pre-Test Probability, Likelihood-Ratio Update, and Routing Tiers

> **Source-of-truth spec (1 of 5).** Scope: the deterministic scoring and routing engine — how an
> eligible intake becomes a pre-test probability, how a cognitive result updates it, and how the
> resulting probability maps to a routing zone/tier. Sibling specs: `system-architecture.md` (service
> boundaries, where this engine sits and how its inputs/outputs are firewalled),
> `longitudinal-data-model.md` (within-person baseline / decline detection — the safety net for
> cross-sectionally missed cases), `intake-questions-and-copy.md` (the question wording that produces
> the codes below, and the safety-reviewed result strings the derived tier selects), and
> `phase0-signal-validation.md` (the speech arm feeding the optional speech LR).
>
> **This document describes what is built.** Every file path is real; line numbers are given where
> load-bearing. **Every statistical constant is an illustrative, literature-seeded PLACEHOLDER — none
> is calibrated on outcomes and none carries an accuracy claim.** Provenance for each is recorded in the
> `_evidence` block of `packages/config/src/scoring.v0_1.json`. The Bayesian *structure* is durable; the
> *numbers* are not. See §11 (calibration) and `docs/analysis-plan.md`.

---

## 0. Design principles (read first)

1. **The engine decides; the LLM never does.** Tier, zone, and every probability are computed by the
   pure functions in `services/api/scoring/src/*`. The conversational layer only elicits the structured
   intake and reads back the safety-reviewed result string for the tier the engine returns. An LLM that
   says something false about the result does not change the result (CLAUDE.md constraint 4).

2. **Screening/triage only — no diagnosis.** The engine emits a *routing zone* and a *tier*, not a
   diagnosis. The tier selects a safety-reviewed string from `intake-questions-and-copy.md`; it never
   asserts a condition. `rule_out` (Tier 0) is *reassure-and-monitor*, not "you are fine"; `rule_in`
   (Tier 3) is *"this warrants prompt clinical evaluation"*, not a verdict.

3. **Inputs are risk answers and task scores — never imaging or EEG.** The engine consumes the
   structured `Intake` (below) and deterministic cognitive-task scores. It does **not** ingest or
   analyze MRI/CT/PET or EEG; those are the *downstream confirmatory tools the funnel routes to* (the
   expensive/defer-for-low-risk tier), not engine inputs (CLAUDE.md hard constraint).

4. **Deterministic and pure.** Given the same `Intake` + config version, the output is identical and
   reproducible — the property that makes the system auditable. Config version is pinned
   (`ACTIVE_VERSION = "0.1.0"`, `packages/config/src/index.ts:519`).

5. **Firewalled I/O.** Intake answers, task answers, probabilities, and tiers are individual health
   data. The engine is a pure computation; persistence and access control live behind the
   confidentiality firewall described in `system-architecture.md` and `longitudinal-data-model.md`.
   An employer tenant is structurally incapable of reading any of it.

---

## 1. Pipeline overview

```
Intake (structured)  ──►  §2 Eligibility gates  ──►  PASS ──►  §3 Pre-test probability
                          (checkEligibility)                    (computePreTest)
                              │                                        │
                        BLOCK / DIVERT                                 ▼
                       (stop, route out)              §4 LR fusion update  (computePostTest)
                                                         cognitive test (always)
                                                         + optional independent signals
                                                                       │
                                                                       ▼
                                                   §5 stage-1 routing (stage1Outcome)
                                              rule_out ─┐   monitor ─┐   needs_confirmation ─┐
                                                        ▼            ▼                        ▼
                                                    Tier 0       Tier 1        §6 confirmatory stage 2
                                                  (reassure)   (PCP first-   (computeConfirmatory, distinct
                                                                 line)        more-specific test)
                                                                                     │
                                                                          confirmed (rule_in)? ─► Tier 3
                                                                          not confirmed        ─► Tier 1
```

Zone is the **primary** routing output; tier is **derived** from zone for result-string selection
(`zoneToTier`, §5). The two-stage design (§6) is what keeps a single sensitive test from routing anyone
to a clinician on its own.

---

## 2. Eligibility gates (evaluated FIRST, before any scoring)

`checkEligibility(intake, locale)` — `services/api/scoring/src/eligibility.ts:24`. Gates are **hard**
and **not scored**. A gate either `BLOCK`s (a valid cognitive test is not possible, or screening is not
indicated) or `DIVERT`s (the situation needs a different, often urgent, pathway). Returns a `GateResult`
(`packages/contracts/src/types.ts:76`) with a machine-readable `reason` and a localized `message`.
Gate copy lives in versioned config (`eligibility-copy.v0_1.json`, keyed by reason) and is a
**placeholder pending clinical sign-off**.

Evaluation order is significant — the first matching gate wins:

| Order | Condition (Intake field) | Status | `reason` | Rationale |
|------|--------------------------|--------|----------|-----------|
| 1 | `acuteOnset === true` | **DIVERT** | `acute_onset` | Sudden change over days/weeks suggests delirium / an acute treatable cause, not dementia. Highest priority; wins over everything (`eligibility.ts:33`). Generalizes the sudden-onset gate; the Safety-Interrupt layer covers spontaneous disclosure of the same. |
| 2 | `lowLanguageFluency === true` | **BLOCK** | `low_language_fluency` | A test administered in a non-fluent language is invalid; offer a localized version (`:36`). |
| 3 | `sensoryBlock === true` | **BLOCK** | `sensory_block` | Uncorrected severe sensory deficit means the score would reflect the impairment, not cognition; accommodate or divert (`:40`). |
| 4 | `ageBand === null` (below 55) **and NOT** the §2.1 exception | **BLOCK** | `age_below_floor` | Below-55 dementia prevalence is so low that no cross-sectional result is defensible (base-rate problem; CLAUDE.md constraint 7). See §2.1 (`:45–49`). |
| — | none of the above | **PASS** | — | Proceed to scoring. |

### 2.1 The single age-floor exception

Below the age floor, the *only* path to scoring is a younger user with **both** an informant reporting
real change (`informant === "inf_concern"`) **and** a functional decline (`functional !== "func_none"`).
That combination raises the prior enough to proceed (`eligibility.ts:45–49`). When it applies, the anchor
band is clamped to the lowest band (`55-59`) as a conservative floor — see §3.1.

### 2.2 Mood is a FLAG, not a gate

A positive PHQ-2 mood screen (`moodScreenPositive`) is **deliberately not** an eligibility gate
(`eligibility.ts:6–13`). Depression is a reversible confound that must never block the cognitive test.
It is carried through scoring as `moodFlag` (`PreTestResult.moodFlag` / `PostTestResult.moodFlag`) and
routes the user to care regardless of the cognitive result, with explicit "depression may affect
results" framing. (The PHQ-9 self-harm item is never bot-asked; the Safety-Interrupt layer owns
disclosures — see CLAUDE.md.)

---

## 3. Stage 1 — pre-test probability

`computePreTest(intake, {target, version})` — `scoring.ts:106`. Runs after gates pass; does **not**
require the cognitive test. Produces a `PreTestResult` (`types.ts:89`).

The computation:

```
prevalence     = prevalenceFor(config, target, anchorBand(intake))   // §3.1
anchorOdds     = prevalence / (1 - prevalence)
appliedMultiplier = computeMultiplier(config, intake)                 // §3.2, capped
preTestOdds    = anchorOdds × appliedMultiplier
preTestProb    = preTestOdds / (1 + preTestOdds)
```

Two flags ride along:

- `lowConfidence = (intake.informant === "inf_none")` — no informant was available, so the prior rests
  on self-report alone (`scoring.ts:125`).
- `moodFlag = intake.moodScreenPositive` (§2.2).

`target` defaults to `"dementia"` (`scoring.ts:110`; `computePostTest` similarly). `mci` is supported via
prevalence scaling (§3.3).

### 3.1 Age-anchored prior

`prevalenceFor` — `packages/config/src/schema.ts:85`. Age band is the anchor. `anchorBand(intake)`
returns `intake.ageBand ?? "55-59"` — the §2.1 exception case (below-floor) is anchored at the lowest
band as a conservative floor (`scoring.ts:36`; a fitted sub-55 prior is a calibration TODO).

Placeholder age-specific **dementia** prevalence (`scoring.v0_1.json:8–18`):

| Age band | Prevalence | Age band | Prevalence |
|---------|-----------|---------|-----------|
| 55-59 | 0.006 | 75-79 | 0.065 |
| 60-64 | 0.012 | 80-84 | 0.11 |
| 65-69 | 0.022 | 85+ | 0.27 |
| 70-74 | 0.035 | | |

These approximate the well-established ~doubling-per-5-years curve (Jorm 1987; Lobo/EURODEM 2000; Prince
2013; Alzheimer's Assoc. for 85+). The **band values are cold-start approximations**; the sub-65 bands
(55-59, 60-64) are extrapolations below the well-mapped 65+ range, not source-table figures
(`scoring.v0_1.json:73`, `_evidence.age_prevalence.dementia`).

### 3.2 Capped risk multipliers → pre-test odds

`multiplierParts(config, intake)` (`scoring.ts:54`) is the single source of truth for **which** factors
count; `computeMultiplier` (`scoring.ts:73`) reduces it to the capped product; the signal-trace
`explainMultiplier` lists the same parts — so the user-facing explanation can never drift from the number
that drove the tier.

Selection rules (each factor contributes only in its non-neutral state; neutral states default to a
multiplier of 1.0 and are intentionally absent from the config table):

| Intake field | Contributes when | Config key | Placeholder multiplier |
|-------------|------------------|-----------|-----------------------|
| `scd` | `scd_mild` | `scd_mild` | 1.3 |
| `scd` | `scd_definite` | `scd_definite` | 1.7 |
| `informant` | `inf_concern` **only** (see note) | `inf_concern` | 2.5 |
| `functional` | `func_one` | `func_one` | 2.0 |
| `functional` | `func_multi` | `func_multi` | 3.0 |
| `famhx` | `famhx_yes` | `famhx_yes` | 1.5 |
| `hearing` | `hearing_untreated` | `hearing_untreated` | 1.5 |
| `cardiometabolic[]` | any of `hypertension`, `diabetes` | see §3.2.1 | 1.3 each, group-capped to 1.6 |

*(Values: `scoring.v0_1.json:19–30`. Note: `inf_low` carries no multiplier — only `inf_concern` does
—`scoring.ts:57`. `scd_none`/`func_none`/`famhx_no`/`hearing_ok`/`inf_none`/`inf_low` are the neutral
1.0 states, `codes.ts:68–80`.)*

Evidence direction for each factor is real and cited in `_evidence` (SCD progression — Mitchell 2014 /
Jessen 2014; informant change often outperforming self-report — AD8, Galvin 2005/2007; functional IADL
decline — FAQ, Pfeffer 1982 / Teng 2010; first-degree family history; the Livingston 2020 Lancet
Commission modifiable factors — hypertension, diabetes, untreated hearing loss). **Every numeric value is
an illustrative placeholder**, including the mild<definite and one<multi gradients.

#### 3.2.1 Two-level capping (correlated factors must not multiply as if independent)

1. **Cardiometabolic group cap.** The cardiometabolic factors are collapsed into **one** group entry:
   their product is taken, then capped at `cardiometabolic_cap = 1.6` (`scoring.ts:61–65`). Example:
   hypertension × diabetes = 1.3 × 1.3 = 1.69 → capped to **1.6**. Rationale: these factors are
   correlated; multiplying them as independent would overstate risk.
2. **Overall cap.** The product of all applied parts is then capped at `MULTIPLIER_CAP = 8.0`
   (`scoring.ts:75`).

Both caps are **internal decision-analytic placeholders** with no external source
(`_evidence.MULTIPLIER_CAP`, `_evidence.multipliers.cardiometabolic_cap`). When the overall cap binds,
the signal trace marks `multiplierCapped = true` so the displayed per-factor list is honestly flagged as
overstating the real (capped) effect (`explain.ts:105`).

**`educationYears` is captured but is NOT a prior multiplier here** (`Intake.educationYears`,
`types.ts:54`). It is a test-cutoff / normalization modifier consumed elsewhere (demographic normative
comparison, `@dp/adaptive`), not a term in `computeMultiplier`.

### 3.3 MCI target scaling

For `target === "mci"`, `prevalenceFor` scales the dementia anchor: `min(base × mci_scale, 0.95)`
(`schema.ts:92`), with `mci_scale = 2.2` (`scoring.v0_1.json:6`). MCI is more prevalent than dementia in
older adults (Petersen 2018); the **flat, age-independent 2.2× factor is an illustrative cold-start
choice, not a measured ratio** (`_evidence.mci_scale`). The live default target is `dementia`.

---

## 4. Stage 2 — likelihood-ratio update (independent-signal fusion)

`computePostTest(intake, testPositive, options)` — `scoring.ts:134`. Updates the pre-test **odds** by the
fused likelihood ratio and re-computes the probability and zone. Produces a `PostTestResult`
(`types.ts:104`).

```
likelihoodRatio      = testPositive ? lr[test][target].pos : .neg      // the cognitive test — ALWAYS present
rawFused             = ∏ (LR of each present signal)                    // §4.1
fusedLikelihoodRatio = min(rawFused, FUSION_MULTIPLIER_CAP)             // §4.2
postTestOdds         = preTestOdds × fusedLikelihoodRatio
postTestProb         = postTestOdds / (1 + postTestOdds)
zone                 = routeZone(postTestProb, config)                  // §5
tier                 = zoneToTier(zone)                                 // §5
```

The default `test` is `mini_cog`; `moca` is also configured (`scoring.v0_1.json:31–37`). If no LR is
configured for the `(test, target)` pair, the function throws rather than guessing (`scoring.ts:181`).

### 4.1 Which signals fuse, and which deliberately do not

Each signal is one independent multiplicative LR. **Missing signals are omitted (×1.0), never imputed**
(`scoring.ts:187`). All optional signals are **off by default** — a bare screening fuses the cognitive
test alone, so single-task flows are unchanged.

| Signal (`FusionSignal.source`) | Present when | Config key | Placeholder LR (pos / neg) |
|-------------------------------|-------------|-----------|---------------------------|
| `cognitive` (primary) | **always** | `lr.mini_cog.dementia` | 6.56 / 0.1 |
| `speech` | consented passive-speech signal supplied | `fusion.lr_speech` | 3.0 / 0.4 |
| `eye_tracking` | consented camera eye-tracking supplied | `fusion.lr_eye_tracking` | 2.0 / 0.6 |
| `memory_pattern` | recognition trial resolves storage vs retrieval | `fusion.lr_memory_pattern` | storage 2.2 / retrieval 0.55 |
| `clock` | clock-drawing observation supplied | `fusion.lr_clock` | 1.7 / 0.7 |
| `processing_speed` | SDMT-style speeded task supplied | `fusion.lr_speed` | 2.0 / 0.7 |
| `profile` | coherent cross-domain pattern present | `fusion.lr_profile` | 1.6 (single value) |

*(Wiring: `scoring.ts:188–207`. Values: `scoring.v0_1.json:53–65`.)*

Notes on the multi-domain features (project brief v3 — each is a **down-weighted feature into the one
model, never a per-domain pass/fail gate**, which would multiply false positives):

- **`memory_pattern`** encodes the recognition trial. *storage* (recall fails **and** recognition does
  not rescue) is the AD-specific pattern → boost; *retrieval* (recognition preserved) points to non-AD
  causes (depression, normal aging) → down-weight. The storage-vs-retrieval **direction** is
  well-supported (FCSRT literature; `_evidence.fusion.lr_memory_pattern`); the magnitudes are
  placeholders. It is meaningful only when the memory test is positive.
- **`processing_speed`** is the vascular/subcortical/mixed detector a memory test cannot see (memory-only
  screens miss ~30% of vascular cases) and is intrinsically gaming-resistant (a timed task can't be faked
  faster).
- **`profile`** is the cross-domain coherence feature — a coherent multi-domain profile is more specific
  to real disease than any single low score (specificity-boosting).

**Informant is modeled ONCE — in the prior, not fused (resolved design decision).** Informant concern
(AD8) is already a pre-test multiplier (`inf_concern`, §3.2). Fusing it again at post-test would
double-count it, so it is **deliberately not** a fusion signal (`scoring.ts:143–150`,
`scoring.v0_1.json:54`). A reference-only `lr_informant_unused_reference` (`{ad8_pos: 2.5, ad8_neg: 0.5}`)
is retained in config but **the engine never reads it**. Genuinely independent signals not already in the
prior (cognitive, consented speech, consented eye-tracking, the multi-domain task features) are the only
things fused.

### 4.2 Fusion cap

Correlated signals overstate confidence, so the raw product is capped at `FUSION_MULTIPLIER_CAP = 8.0`
before it multiplies the odds (`scoring.ts:210`; `scoring.v0_1.json:65`). This is an **internal
decision-analytic placeholder**. Design intent (encoded in config comments): two-or-more *agreeing*
independent signals are what should push a case past `RULE_IN_CUT`, not any single test.

---

## 5. Two-cutoff, three-zone routing (zone primary, tier derived)

Cross-sectional routing uses **two probability cutoffs**, defining **three zones**
(`routeZone`, `schema.ts:65`):

| Zone | Condition on post-test probability | Meaning |
|------|-----------------------------------|---------|
| `rule_out` | `p < RULE_OUT_CUT` | sensitive first-stage clearance (high NPV target) |
| `monitor` | `RULE_OUT_CUT ≤ p ≤ RULE_IN_CUT` | the uncertain middle |
| `rule_in` | `p > RULE_IN_CUT` | high-PPV positive |

Placeholder cutoffs (`scoring.v0_1.json:39–45`):

| Constant | Value | Role |
|---------|-------|------|
| `RULE_OUT_CUT` | 0.1 | below → rule_out |
| `STAGE1_RULE_IN_CUT` | 0.3 | stage-1 "needs confirmation" trigger (§6) |
| `RULE_IN_CUT` | 0.5 | above → rule_in |
| `RULE_OUT_NPV_TARGET` | 0.95 | calibration target for `RULE_OUT_CUT` |
| `RULE_IN_PPV_TARGET` | 0.85 | calibration target for `RULE_IN_CUT` |

All five are **internal decision-analytic placeholders with no external source** — they are *set by
specificity-first calibration on labeled outcomes* (`docs/analysis-plan.md` §4), not read from a paper
(`_evidence.zones`).

**Zone → tier (derived, for result-string selection only).** `zoneToTier` (`schema.ts:77`):

| Zone | Tier | Routing intent (safety-reviewed string from `intake-questions-and-copy.md`) |
|------|------|-----------------------------------------------------------------------------|
| `rule_out` | **0** | reassure + baseline + brain-health guidance + enroll in monitoring |
| `monitor` | **1** | bring to primary care; basic bloodwork is the sensible first-line step |
| `rule_in` | **3** | this warrants prompt clinical evaluation → fast-track to clinician |

**Tier 2 is not reached cross-sectionally** under the two-cutoff design (`schema.ts:71–79`). The
zone→tier mapping is **provisional pending clinician + lived-experience sign-off**, including the open
question of whether the upper `monitor` band should route to a clinician (Spec Amendments v3 §5). The
engine emits the tier; the LLM only reads back the corresponding safety-reviewed string verbatim in
meaning (constraint 5). Tier 0 must not read as "you're fine"; Tier 3 must not read as a diagnosis.

---

## 6. Two-stage sequential design (the specificity lever)

At low prevalence, false positives are the dominant harm. A single sensitive test would over-refer, so
**no single test routes anyone to a clinician.** Routing at stage 1 is governed by `stage1Outcome`
(`schema.ts:55`) — not directly by `routeZone`:

| `stage1Outcome(p)` | Condition | Action |
|--------------------|-----------|--------|
| `rule_out` | `p < RULE_OUT_CUT` (0.1) | clear (Tier 0). High NPV. |
| `monitor` | `RULE_OUT_CUT ≤ p ≤ STAGE1_RULE_IN_CUT` | monitor (Tier 1). |
| `needs_confirmation` | `p > STAGE1_RULE_IN_CUT` (0.3) | route to a **distinct, more-specific stage-2 confirmatory test — NOT a clinician**. |

Note the design intent: stage 1 flags "needs confirmation" at a **lower** threshold (0.3, sensitive) than
the **higher** `RULE_IN_CUT` (0.5, specific) that a confirmed result must clear. This is why `rule_in`
(clinician) can be reached **only** through a positive stage 2.

`computeConfirmatory(stage1, confirmatoryPositive, {version})` — `scoring.ts:254` — runs **only on
stage-1 positives** and fuses a distinct, more-specific confirmatory LR onto the stage-1 **odds**:

```
confirmatoryLr = confirmatoryPositive ? confirmatory.lr[target].pos : .neg
postTestOdds   = stage1.postTestOdds × confirmatoryLr
postTestProb   = odds → prob
zone           = routeZone(postTestProb)
tier           = (zone === "rule_in") ? 3 : 1          // never higher than 3, never between
confirmed      = (zone === "rule_in")                  // the ONLY path to an acted-on clinician route
```

Placeholder confirmatory LRs (deliberately high specificity; `scoring.v0_1.json:46–52`):

| Target | pos | neg |
|--------|-----|-----|
| dementia | 9.0 | 0.2 |
| mci | 6.0 | 0.3 |

These are **internal decision-analytic placeholders pending validation** (`_evidence.confirmatory.lr`).
The invariant enforced in code: *stage 1 alone can never produce an acted-on `rule_in`; this function is
the only path to it* (`scoring.ts:248–252`, `276–279`). A confirmatory result that does **not** clear
`RULE_IN_CUT` steps back to `monitor` (Tier 1) — never to a higher tier.

> **Auditor's note on `PostTestResult.zone` vs `stage1Outcome`.** `computePostTest` attaches a `zone`/`tier`
> to *every* post-test probability via `routeZone` (used for result-string selection at terminal points).
> The **sequential routing action** at stage 1, however, is taken from `stage1Outcome`, which returns
> `needs_confirmation` for any `p > 0.3` — including a `p` that already exceeds `RULE_IN_CUT`. So the "no
> clinician on stage 1 alone" guarantee is a property of the orchestration that consumes `stage1Outcome`
> (the API's `/result` and the chat orchestrator, per CLAUDE.md), plus `computeConfirmatory.confirmed`
> being the sole producer of an acted-on Tier 3. The two functions are consistent by construction
> (`STAGE1_RULE_IN_CUT < RULE_IN_CUT`), but a reviewer should read them as: `routeZone` labels a
> probability; `stage1Outcome` + `computeConfirmatory` *decide the pathway*.

### 6.1 Worked example (numbers computed from the placeholder config; illustrative only)

Person: age band **70-74** (prevalence 0.035); `scd_definite` (1.7), `inf_concern` (2.5), `func_one`
(2.0), `famhx_yes` (1.5). No mood flag. Informant present (not `inf_none`).

| Step | Computation | Result |
|------|-------------|--------|
| anchor odds | 0.035 / 0.965 | 0.0363 |
| raw multiplier | 1.7 × 2.5 × 2.0 × 1.5 = 12.75 | capped → **8.0** (`MULTIPLIER_CAP`; `multiplierCapped = true`) |
| **pre-test** | 0.0363 × 8.0 = 0.290 odds | **≈ 22.5 %** |
| **+ cognitive POSITIVE** (LR 6.56, no other signals) | 0.290 × 6.56 = 1.903 odds | **≈ 65.6 %** → `stage1Outcome` = `needs_confirmation` (> 0.3) → **stage 2 required, not clinician** |
| **confirmatory POSITIVE** (LR 9.0) | 1.903 × 9.0 = 17.13 odds | **≈ 94.5 %** → `rule_in` → `confirmed = true` → **Tier 3** |
| *(alt) confirmatory NEGATIVE* (LR 0.2) | 1.903 × 0.2 = 0.381 odds | **≈ 27.6 %** → `monitor` → **Tier 1** |
| *(alt) cognitive NEGATIVE at stage 1* (LR 0.1) | 0.290 × 0.1 = 0.029 odds | **≈ 2.8 %** → `rule_out` → **Tier 0** (a strong negative clears even a fairly high prior) |

This illustrates the machinery only — it is **not** an accuracy claim. Every LR and cutoff above is a
placeholder.

---

## 7. Self-vs-informant awareness discrepancy (surfaced, NOT fused)

`insightDiscrepancy(self, informant)` — `scoring.ts:92` — is a deterministic contrast of the patient's
own concern against an informant's, distinct from the two prior multipliers that model each in isolation.
It returns an `InsightDiscrepancy` (`types.ts:143`):

- `direction`: `informant_exceeds_self` (reduced-insight / denial pattern), `self_exceeds_informant`
  (worried-well leaning), or `concordant`.
- `reducedInsight`: `true` when the informant is clearly concerned (`inf_concern`) while the patient
  reports little or none (`scd_none`/`scd_mild`) — the pattern that flags a person who does not report
  their own decline.
- `informant === null` (no informant assessed yet, e.g. a clinic self-screen before the AD8 is recorded)
  → `direction = null`, `reducedInsight = false` — not computable.

**This is surfaced to the clinician but is deliberately NOT fused into the tier.** Its LRs
(`fusion.lr_insight_discrepancy`, `scoring.v0_1.json:57`) are a placeholder, **OFF**, pending calibration
+ clinical sign-off; the engine does not read that key. The concept (anosognosia, documented in bvFTD) is
real; the magnitudes are not (`_evidence.fusion.lr_insight_discrepancy`). Wire into `computePostTest`
only after calibration on labeled outcomes + sign-off.

---

## 8. Deterministic cognitive-task scoring

`services/api/scoring/src/cognitive.ts`. **The engine scores the task; the LLM never does** (constraint
4 — this fixes the v1 flaw where an LLM glossed a 1-of-3 recall as fine). The conversational layer
collects raw answers; these functions produce the objective score and the boolean `testPositive` that
feeds §4. Content and cutoffs live in `packages/config/src/cognitive-tasks.v0_1.json` and are
**placeholders pending clinical review**.

- **`scoreWordRecall(target, recalled)`** (`cognitive.ts:21`) — exact-token match after normalization
  (lowercase, letters only). Semantic/phonetic near-misses are wrong on purpose ("fruit" for "apple",
  "panty" for "penny" are recall failures, not credit).
- **`isRecallPositive(correct)`** (`cognitive.ts:31`) — positive when `correct ≤
  word_recall.positive_if_recalled_at_most` (**1** of 3; sensitivity-leaning by design). Live content =
  the 6 canonical Mini-Cog word lists, rotated as parallel forms to limit practice effects
  (`recallForm`).
- **`scoreMiniCog(recallCorrect, clockNormal)`** (`cognitive.ts:87`) — Mini-Cog composite: recall (0-3) +
  clock (normal = 2, abnormal = 0); total 0-5, positive if `total ≤ mini_cog.positive_if_total_at_most`
  (**2**). No clock-drawing UI exists, so the **timed serial-7s substitutes** as the executive/clock
  component: `serialClockNormal(serialCorrect)` → normal when `serialCorrect ≥
  clock_normal_if_serial_correct_at_least` (**3**) (`cognitive.ts:97`). Flagged as a substitution.
- **`scoreSerialSevens(responses)`** (`cognitive.ts:107`) — each step is correct if it equals the
  *previous answer minus the step* (a single early slip does not cascade). Config: start 100, step 7, 5
  steps, 60-second limit. **Must be administered timed** (the task UI enforces this); typing at leisure
  invalidates it. Currently a **supplementary** signal — captured and scored but not yet folded into the
  tier (combining cutoffs are uncalibrated).
- **`scoreAssociativeRecall(pairs, recalledObjects)`** (`cognitive.ts:56`) — object-attribute binding, a
  more AD-specific alternative (DRA paradigm) retained in the engine and tested; positive at `≤
  associative_recall.positive_if_pairs_recalled_at_most` (**1**). Not the live default.

The map from raw answers to `testPositive` (recall) and to the multi-domain fusion features (§4.1) is the
boundary at which task performance enters the Bayesian update.

---

## 9. Signal trace — the auditability surface

`explainScreening(intake, options)` — `services/api/scoring/src/explain.ts:78` — builds a `ScreeningTrace`:
a transparent, plain-language account of **how** the answers moved the probability: age-group baseline →
each risk-factor multiplier → pre-test % → each fused test-signal LR (with labels) → post-test % + zone +
tier, and the confirmatory step when one was done. It is derived from the scorer's own `multiplierParts`
/ `computePostTest` / `computeConfirmatory` (`explain.ts:52`, `110`, `126`) so it can **never drift** from
the math that drove the tier. `multiplierCapped` is surfaced when the overall cap bound (§3.2.1).

This is explanatory PoC copy — **not a diagnosis, and not the safety-reviewed result strings**; it never
sets the tier, it only shows the engine's work (`explain.ts:5–12`). It rides along on scored results and
is exposed to the employee as a "how we read your answers" panel.

---

## 10. Contracts and config versioning

**Data contracts** (`packages/contracts/src/types.ts`, codes in `codes.ts`): `Intake` (scored items 1-8
+ non-scored gate inputs), `GateResult`, `PreTestResult`, `PostTestResult`, `ConfirmatoryResult`,
`FusionSignal`, `InsightDiscrepancy`, `Zone` (`rule_out|monitor|rule_in`), `Tier` (`0|1|2|3`). Each intake
option maps to exactly one code; a code with no question, or a question option with no code, is a contract
break (`codes.ts:1–8`).

**Config** (`packages/config/src/scoring.v0_1.json`, shape in `schema.ts:4`): every constant — prevalence
curve, multipliers, both caps, all LRs, cutoffs, NPV/PPV targets, mci_scale, confirmatory LRs — lives here
(CLAUDE.md constraint 9), nothing hardcodes them. The file's own header states the numbers are **not
calibrated** (`scoring.v0_1.json:2–4`). Versioning: `ACTIVE_VERSION = "0.1.0"`
(`packages/config/src/index.ts:519`); `getScoringConfig(version)` selects a payload and throws on unknown
versions (`index.ts:521`); each config carries a `status` of `draft | shadow | active | retired`
(`schema.ts:6`) — the shipped v0.1.0 payload's status is `draft`. **Shipped versions are immutable** — a
recalibration bumps the version and re-enters sign-off (§11; `docs/analysis-plan.md` §7).

---

## 11. The calibration loop (placeholders → measured numbers)

`fitCalibration(samples, options)` — `services/api/scoring/src/calibration.ts:38` — turns labeled samples
(per-signal outcome → reference diagnosis) into an empirical prior and per-signal LRs. Properties:

- **Haldane-Anscombe 0.5 correction** on each rate so an empty 2×2 cell never yields 0 or ∞
  (`calibration.ts:77–80`) — standard for LR estimation from sparse data.
- Per signal it reports sensitivity, specificity, **LR+ and LR−**, and the raw 2×2 counts. **Missing
  signals are omitted, never imputed** (`calibration.ts:70`) — matching the fusion rule in §4.1.
- **Warnings** (thresholds from `governance` config `CALIBRATION_FIT`): enriched-prevalence (the dataset
  prevalence must **not** be used as the deployment prior — *LRs transport across prevalence, PPV/NPV do
  not*), small-N, and sparse-cell (`calibration.ts:52–58`, `82–84`).
- Output is a **SHADOW candidate, never auto-applied** (`calibration.ts:6–9`). It becomes live only after
  the recorded `clinical_advisor` sign-off (`docs/analysis-plan.md` §7).

The pre-registered plan (`docs/analysis-plan.md`, **frozen v0.1**) fixes the operating point *in advance*
so performance can't be tuned after seeing the answer: reference standard by quality tier
(neuropathology > clinical consensus, e.g. NACC UDS > single-clinician workup); target = neurodegenerative
impairment (MCI or dementia) as case; **specificity-first** operating point (`RULE_IN_CUT` → PPV target
0.85; `RULE_OUT_CUT` → NPV target 0.95); and **mandatory reporting** of the **missed-case rate =
1 − sensitivity** at the chosen operating point (never omitted; `scoring.v0_1.json:67–70`,
`_evidence.zones`), with PPV/NPV recomputed at the **true community base rate**. Data sources: NACC UDS
(primary; **no imaging or CSF is ingested** — hard constraint; imaging/biomarker fields are label/covariate
provenance only), OASIS (method-shape only, never an accuracy claim), DementiaBank/ADReSS (speech arm,
separate DUA — see `phase0-signal-validation.md`). The within-person longitudinal decline model
(`longitudinal-data-model.md`) is the declared **safety net** for cross-sectionally missed cases.

---

## 12. Limitations and open items requiring sign-off

- **No trained model in the live path.** The engine is a deterministic Bayesian calculator with
  literature-seeded **placeholder** LRs and cutoffs. There is **no clinical-accuracy claim**; a real
  operating characteristic requires labeled outcomes through §11.
- **Zone → disclosure-string mapping is provisional** (`rule_out`→0, `monitor`→1, `rule_in`→3;
  `schema.ts:71–79`) pending clinician + lived-experience review; whether the upper `monitor` band routes
  to a clinician is open (Amendments v3 §5).
- **Informant double-count** is resolved by modeling informant once in the prior (§4.1); the reference-only
  `lr_informant_unused_reference` and `lr_insight_discrepancy` stay OFF until calibrated and signed off.
- **All caps and cutoffs** (`MULTIPLIER_CAP`, `cardiometabolic_cap`, `FUSION_MULTIPLIER_CAP`, the three
  zone cutoffs, NPV/PPV targets, confirmatory LRs) are internal placeholders with no external source
  (`_evidence`).
- **Cognitive-task content and cutoffs** (`cognitive-tasks.v0_1.json`) are placeholders pending clinical
  review; serial-7s is scored but not yet folded into the tier, and the clock component is substituted by
  timed serial-7s pending a drawing UI (§8).
- **Sub-55 prior** is a conservative floor clamp (§3.1), not a fitted value.

Surface any change to result wording, the cutoffs/tier mapping, or the fused-signal set for clinical/legal
sign-off rather than deciding it in code (CLAUDE.md Conventions).