# NACC UDS4 → dementIA — Variable Mapping & Calibration Wiring

Maps the questionnaire fields and fusion-model inputs to the exact NACC UDS4 variables, so that when the
investigator CSV arrives it wires straight into the calibration pipeline. Every variable is decoded in the
Researcher's Data Dictionary (`uds4-rdd.csv`).

**Executable form:** [`services/api/server/src/nacc-sample.ts`](../services/api/server/src/nacc-sample.ts)
(`mapNaccRows` → `CalibrationSample[]` → the existing `fitCalibration`). It ships **`verified: false`** and the
mapper **refuses to emit** until the outstanding items below are signed off (per `docs/analysis-plan.md`).

**Reconciliation status.**
- ✅ **Missing-value codes reconciled against `uds4-rdd.csv`** and made *per-variable* (a signal's fallback can be a
  different instrument on a different scale, so codes + cutoff are per-variable, not shared):
  `NACCMOCA` → `[-4, 88, 99]`, `UDSBENTC` → `[-4, 95, 96, 97, 98]`, `TRAILA` → `[-4, 995, 996, 997, 998]`
  (3-digit sentinels, so an 88-second Trail time is a **real** value). `NACCUDSD=8` (behavioral-only) now excluded explicitly.
- ⏳ **Still blocking `verified:true` (needs sign-off):** (1) the Benson-copy (`<15`) and TMT-A (`>78s`) **cutoffs** are
  decision-analytic placeholders — only `NACCMOCA<26` (Nasreddine 2005) is a published cutoff; (2) the **MMSE fallback**
  codes+cutoff are *conventional*, because the RDD row for `NACCMMSE` has **blank** `allowable_codes`; (3) the **labelMode**
  (which etiologies count as a case — esp. whether vascular `NACCETPR=8` is a target) is a clinical decision.
Do not flip `verified` without that review.

## About the file
- One flat table, **one row per participant-visit** (longitudinal → multiple rows per person). **Split by
  participant, never by row**, or accuracy inflates. `mapNaccRows` dedupes to one visit per subject.
- Neuropathology columns are present only for the autopsy subset (tagged `referenceStandard: autopsy_neuropathology`).
- No speech/audio — NACC calibrates the cognitive + risk-factor engine; **DementiaBank owns speech**.
- Missing/skipped values use NACC codes (88/99/-4/995-998…) that are **per-variable**; decode per the RDD
  before modeling (a Trail time of 88s is real; 998 = not administered). Do not treat sentinels as numeric.

---

## 1. Ground-truth labels (the answer key)

| Purpose | NACC variable | Notes |
|---|---|---|
| **Primary label** | `NACCUDSD` | normal / impaired-not-MCI / MCI / dementia |
| Etiologic dx | `NACCETPR` | primary etiology |
| Alzheimer's flag | `NACCALZD` | AD as presumptive cause |
| Type labels (profiling) | `NACCPPA`, `NACCBVFT`, `NACCLBDS` | PPA, bvFTD, Lewy body |
| Severity | `CDRGLOB`, `CDRSUM` | global CDR + sum-of-boxes — **shared scale with OASIS** |

v1 label (`labelMode: "binary_udsd"`): normal = non-case, MCI|dementia = case, **impaired-not-MCI = EXCLUDE**.
`labelMode: "degenerative"` additionally down-labels a clearly non-degenerative/reversible dementia to non-case
(mirrors the engine's `CASE_BY_OUTCOME`: the target is neurodegenerative MCI/dementia; reversible ≠ target).

---

## 2. Cognitive tasks → questionnaire domains

### Memory (word-list → free recall → cued recall → recognition)
| Feature | NACC variable(s) |
|---|---|
| Learning trials | `CERAD1REC`…`CERAD3REC` (or `REY1REC`…`REY5REC`) |
| Free delayed recall | `CERADJ6REC` (or `REYDREC`, `CRAFTDVR`) |
| Intrusions | `CERADJ6INT`, `REY*INT` |
| Recognition (hits/FA) | `CERADJ7YES`, `CERADJ7NO` (or `REYTCOR`, `REYFPOS`) |
| Cued recall / cueing benefit | `CRAFTCUE`, MoCA `MOCARECN`/`MOCARECC`/`MOCARECR` (no-cue → category-cue → recognition) |
| Story recall (imm/delayed) | `CRAFTVRS`, `CRAFTDVR` |

`MOCARECN/MOCARECC/MOCARECR` is a direct free→cued→recognition ladder = our exact scoring logic;
`CERADJ6INT`/`REYFPOS` give intrusions/false alarms (AD-specific error signals).

### Verbal fluency (animals-in-60s)
`ANIMALS`, `VEG` (semantic); `UDSVERFC`/`UDSVERLC`/`UDSVERTN` (letter/phonemic).

### Processing speed / executive
`TRAILA` (A, speed), **`TRAILB` (B, executive)**, `WAIS` (digit symbol), `DIGIF`/`DIGIB` (span).

### Visuospatial (clock)
`UDSBENTC` (Benson copy), `UDSBENTD`/`UDSBENRS` (delayed recall + recognition).

### Naming (language / anomia)
`MINTTOTS`, cue breakdown `MINTSCNC`/`MINTPCNC`. **We have no naming task today — see the questionnaire note below.**

### External anchors
`NACCMMSE`, `NACCMOCA` (education-corrected). *(v1 uses NACCMOCA<26 — Nasreddine 2005 — as the primary cognitive signal.)*

---

## 3. Intake risk factors → NACC variables

| Intake field | NACC variable(s) |
|---|---|
| Age | `NACCAGE` |
| Sex | `SEX` |
| Education (years) | `EDUC` |
| Subjective complaint | `SCD`, `MEMWORS`, `MEMPROB` |
| Family history | `NACCFAM`, `NACCMOM`, `NACCDAD` |
| Functional / IADL (FAQ) | `BILLS`,`TAXES`,`SHOPPING`,`MEALPREP`,`REMDATES`,`TRAVEL`,`GAMES`,`STOVE`,`EVENTS`,`PAYATTN` |
| Mood (our PHQ-2) | `NACCGDS` (GDS total — validated depression screen) |
| Vascular / health | `HYPERTEN`, `DIABETES`, `CBSTROKE`, `NACCTBI` |
| Hearing | `HEARING`, `HEARAID` |
| APOE (covariate) | `NACCAPOE`, `NACCNE4S` |

---

## 4. How it feeds the fusion model — and what it can and cannot calibrate

- **Labels** (`NACCUDSD`) = the calibration target.
- **Cognitive signals** (`cognitive`/`clock`/`speed`) map to the engine's fused inputs at published cutoffs;
  `fitCalibration` replaces their placeholder LRs with values fit to real distributions.
- **Recall-vs-recognition gap, cueing benefit, intrusions** — NACC has all three, so they can be *validated*
  as carrying the signal they were designed to (a separate analysis from the per-signal LR fit).

**Implementation notes (scope honesty):**
1. **`fitCalibration` fits per-SIGNAL likelihood ratios, not the intake PRIOR multipliers.** Recalibrating the
   risk-factor multipliers (SCD, family history, vascular, …) from NACC is a *separate* logistic-regression on
   the prior odds — a future step, not what the current fitter does. So v1 = calibrated cognitive/clock/speed LRs.
2. **APOE is a covariate, NOT a collected product signal.** The tool is remote and self-administered and does
   **no genetic testing**, so `NACCAPOE`/`NACCNE4S` can only stratify/covary the NACC analysis — they must
   **not** be added to the live intake fusion (there is no way for a user to supply them). It stays out of the model.
3. **The informant `ad8` signal is a NACC gap.** NACC has no AD8/IQCODE; informant concern lives in CDR/FAQ,
   which overlaps the functional prior. v1 does not emit an `ad8` sample from NACC.

## 5. Questionnaire changes this implies
- **No change needed for most signals** — we calibrate OUTCOMES at cutoffs, not raw instruments. The memory
  ladder (free→cued→recognition + intrusions), fluency, Trail A **and B**, clock/visuospatial, and the mood
  gate already exist and map at the outcome level. The signal map now emits `cognitive`, `clock`, `speed`,
  `fluency`, `executive` (Trail B), `naming`, and the compound `memory_pattern` (storage vs retrieval).
- **Naming (MINT/anomia)** is the one genuine domain we lack — and the UDS4 fit shows it is worth it (see §7).
  An engine-side **scaffold** is in place (placeholder open stimuli in `cognitive-tasks.v0_1.json` + `scoreNaming`
  in `@dp/scoring`, NOT fused into the tier). Real stimuli (MINT/BNT are copyrighted → need an open/licensed
  set) + live-flow integration + fusion are **clinical + licensing sign-off gated**.
- **APOE** is deliberately NOT added (constraint above).

## 6. Cautions
- **Subject-level split** (participant, not visit) — non-negotiable; the runner dedupes to one visit per subject.
- NACC is memory-clinic-**enriched** → higher impairment prevalence than the deployment population. Fit LRs
  here, keep a community prior, and **recompute PPV/NPV at the real deployment prevalence** (`fitCalibration`
  emits the enriched-prevalence warning). Also **spectrum bias**: NACC cases/normals are cleaner than the
  worried-well, so magnitudes may be optimistic — validate on a community sample.
- Decode NACC missing codes **per variable** before modeling.
- No speech signal here — the speech branch stays with DementiaBank/ADReSS.

## 7. Running it — `npm run calibrate:nacc`
`services/api/server/src/nacc-calibrate-cli.ts` streams the (DUA-restricted, out-of-repo) investigator CSV,
maps each participant-visit via `nacc-sample.ts`, dedupes to one visit per subject, and runs the real
`fitCalibration`. Only a **de-identified aggregate** is written (`data/nacc-calibration.json`, gitignored).

```
npm run calibrate:nacc -w @dp/api -- "/path/to/investigator_nacc74.csv"
```

**First run (UDS4 v74, n=47,030 subjects, 57.7% cases, 5,919 autopsy-confirmed) — PROVISIONAL** (placeholder
cutoffs except MoCA<26; LRs may be optimistic for a community spectrum):

| signal | LR+ | LR− | sens | spec | note |
|---|---|---|---|---|---|
| speed (TMT-A>78s) | 13.2 | 0.74 | 27% | 98% | cutoff too high — very specific, insensitive; sweep it |
| naming (MINT<26) | 7.5 | 0.70 | 33% | 96% | strongest signal we DON'T yet collect → motivates the naming task |
| executive (TMT-B>180s) | 6.9 | 0.59 | 45% | 94% | strong; not yet fused (would double-count speed) |
| fluency (animals<15) | 5.0 | 0.37 | 68% | 86% | good all-rounder |
| cognitive (MoCA<26/MMSE<24) | 3.1 | 0.39 | 70% | 78% | the primary fused signal, refreshed |
| memory_pattern (storage) | 3.0 | 0.59 | 51% | 83% | **low N (~350)** — CERAD J6/J7 recognition is optional/sparse; add Rey/MoCA ladders to raise coverage |
| clock (Benson<15) | 2.4 | 0.66 | 47% | 80% | weakest, as expected for a copy task alone |

These are **shadow candidates** — compare to the `/packages/config` placeholders, get clinician sign-off on
the cutoffs, then bump the config version. Never auto-applied.

### Cutoff sweep — `npm run sweep:nacc`
`nacc-cutoff-sweep-cli.ts` holds each signal's RAW value + label and sweeps candidate thresholds (sens/spec/LR+
per cutoff), so a clinician picks a **specificity-first** operating point instead of inheriting a placeholder.
Writes `data/nacc-cutoff-sweep.json` (gitignored). The headline: **most signals want two cutoffs** — a sensitive
*rule-out* (clear the worried-well) and a specific *rule-in* (refer) — which is exactly the two-cutoff routing.

| signal (var, dir) | current | rule-in (spec≥95%) | rule-out (sens≥90%) | takeaway |
|---|---|---|---|---|
| cognitive (MoCA, <) | 26 = sens 89%/spec 68% | **23** (spec 90%, LR+ 7.1) | **27** (sens 93%) | MoCA<26 is a rule-OUT, not rule-in; use ~23 for referral |
| naming (MINT, <) | 26 = sens 33%/spec 96% | **26** (LR+ 7.5) | — (max 68% @ 30) | already at a good rule-in; naming rarely reaches rule-out sens |
| executive (TMT-B, >) | 180 = sens 45%/spec 94% | **210** (LR+ 8.8) | — | strong specific signal |
| fluency (animals, <) | 15 = sens 68%/spec 86% | **12** (LR+ 11.8) | **21** (sens 92%) | flexible; good at both ends |
| speed (TMT-A, >) | 78 = sens 27%/spec 98% | **70** (LR+ 10.4) | — | deep specific end; lower it if you want more sensitivity |
| clock (Benson, <) | 15 = sens 47%/spec 80% | **13** (spec 97%) | — | weak alone (as expected); keep down-weighted |

Ceiling artifacts: the top TMT-A (150) / TMT-B (300) candidates read sens 0%/spec 100% (nothing exceeds the max
value) — degenerate endpoints, ignore. These are **shadow candidates** for cutoff sign-off; never auto-applied.

## 8. Does naming EARN a place in the fusion? — `npm run incremental:nacc`
The marginal naming LR+ (~7.5) is **misleading**: it's inflated by naming co-varying with the other impairments
(severity confound). `nacc-incremental-cli.ts` asks the decision-relevant question — does naming add *beyond* what
we already collect? Two views (writes `data/nacc-incremental.json`, gitignored):

- **Logistic ΔAUC (continuous, cutoff-free)** on complete cases:
  - beyond {cognition, fluency} (n=22,785): AUC **0.895 → 0.896 (ΔAUC +0.000)**; naming coef significant (Wald z −2.82, LR χ² 8.1, p<0.01) but the discrimination gain is negligible.
  - beyond the FULL battery (n=19,836): AUC **0.878 → 0.878 (ΔAUC +0.000)**; naming **n.s.** (χ² 3.2).
- **Stratified conditional LR** (naming's LR+ within each cognition×fluency stratum): in the (normal, normal) stratum — the ~8,914 people both other tests clear, 11% still cases — naming LR+ is **3.24**, so it *does* flag a small slice of otherwise-missed cases; other strata 1.3–2.2.

**Verdict:** naming is **largely redundant** — statistically detectable but a **~0 AUC gain**, and it **vanishes once the full battery is present**. Its only real added value is narrow (rescuing part of the small "cleared by memory AND fluency" group). This is the textbook "significant-but-negligible incremental validity" pattern, and it **validates keeping naming supplementary (not fused)** — the marginal 7.5 did not survive conditioning. Caveats: this is MINT (visual) as a proxy for our description task; NACC is enriched/spectrum-biased; re-check on our own outcomes before a final call.

## 9. Does a baseline screen predict CONVERSION? — `npm run conversion:nacc`
The early-detection question — the product's actual claim. Uses NACC's LONGITUDINAL structure (the other runners
used one snapshot): baseline-visit signals are the predictors; NACC's incidence flags (`NACCIDEM` progressed to
dementia / `NACCMCII` progressed to MCI) are the outcome. Held-out (train/test, subject-level) so nothing is
inflated. `nacc-conversion-cli.ts` → `data/nacc-conversion.json`.

- **Cohort:** 18,287 people **NORMAL at baseline** with follow-up; **23.9% converted** to MCI/dementia over a
  median **5 years**.
- **Per-signal AUC for conversion** (all > 0.5 → every baseline signal carries early-detection signal): age 0.66,
  cognitive/MoCA 0.64, executive/TMT-B 0.64, memory 0.62, fluency 0.61, speed 0.61.
- **Combined baseline model — held-out AUC 0.72** (beats age-alone 0.66, so the cognitive signals add *beyond*
  demographics).
- **Risk stratification (held-out):** conversion rate by predicted-risk quartile — **4.8% / 7.7% / 16.9% / 29.5%**
  → the highest-risk quartile converted **6.1× more often** than the lowest.

**Verdict:** a baseline screen — even among people who screened NORMAL — meaningfully predicts who converts and
stratifies future risk ~6-fold. This is the strongest in-repo evidence for the **early-detection / monitoring**
premise. Caveats: predicting the future is intrinsically modest (~0.7 is good); age contributes (but cognition
adds on top); NACC is enriched/spectrum-biased so absolute rates don't transport — the **direction** does; and this
is the signal-model, not the deployed engine's exact posterior (a natural follow-up, as is a time-to-event model).

## 10. Should the executive (Trail B) signal be FUSED? — `npm run executive:nacc`
The OPPOSITE question to naming (§8): does Trail B — specifically the **B-minus-A contrast** (which isolates
set-shifting from raw speed) — add BEYOND the already-fused {cognition, memory, speed}? `nacc-executive-cli.ts`
→ `data/nacc-executive.json`.

- **Logistic (continuous, cutoff-free):**
  - Trail B beyond {cognition, memory, speed} (n=20,513): AUC 0.872 → 0.877; coef Wald z **17.5**, LR χ² **321** → **p<0.001**.
  - beyond the FULL battery {cognition, memory, fluency, clock, speed} (n=20,063): AUC 0.882 → 0.885; z 13.8, χ² 196 → **p<0.001** — it **still adds** (naming vanished here).
  - **the B-A contrast** beyond {cognition, memory, speed}: same gain (ΔAUC +0.006, χ² 321) — confirming the added value is the **executive** part, not the speed part (Trail A/speed is already in the baseline).
- **Stratified:** in the (normal cognition, normal speed) cell — the ~9,600 people BOTH the memory *and* speed screens clear, 12% still cases — Trail B LR+ is **5.19**. It rescues the executive/vascular cases the fused signals miss.

**Verdict:** the executive signal — specifically the **B-A contrast** — **EARNS a place in the fusion** (opposite of
naming). Highly significant beyond the fused set AND the full battery; the contrast adds as much as raw Trail B (so
fuse the **contrast**, not raw B, to avoid double-counting speed); and it rescues LR+ 5.19 of the cases memory+speed
clear. Caveats: in NACC "speed" = Trail A (deployed fused speed = SDMT, which overlaps); ΔAUC is modest because the
battery already sits at ~0.88 — the stratified rescue (LR+ 5.19) is the decision-relevant number.

**WIRED (2026-07-15).** The B-A contrast is now a fused §2 signal, `executive`, in the deterministic engine:
- Config: `fusion.lr_executive { pos: 2.3, neg: 0.7 }` in `scoring.v0_1.json` (a **down-weighted PLACEHOLDER** — the
  magnitude is not calibrated; it fuses the CONTRAST, not raw B); a `contrast` norm block
  (`expected_b_minus_a_seconds_by_age`, `sd_seconds: 14`, `positive_if_z_at_least: 1.0`) added to
  `fwt.v0_1.json` `trail_making`.
- Engine: `computePostTest({ executive })` pushes the `executive` fusion signal (bounded by `FUSION_MULTIPLIER_CAP`),
  `explainScreening` traces it ("Set-shifting task (Trails B vs A)").
- Clinic scoring: `scoreTrailMaking` computes the age-normed `contrastZ`/`contrastOutcome` (requires BOTH parts done
  validly + B completed; null otherwise, never imputed) and `scoreQuestionnaire` fuses `contrastOutcome`. The raw-B
  `z`/`fusionOutcome` stay **supplementary display only** (their speed component overlaps SDMT). CSV export gains
  `executive_expected_b_minus_a`, `executive_contrast_z`, `executive_contrast_outcome`.
- **Still sign-off gated:** the LR magnitude is a placeholder pending clinical review + calibration on our own
  clinician-confirmed outcomes (like every other fusion LR). What is now WIRED is the plumbing + the norm, not a
  validated number.

## 11. Can our domains estimate STAGE or TYPE? — `npm run subtype:nacc`
The honesty check *before* building any clinician-facing "cognitive profile" panel: with the domains our deployed
battery captures (memory recall, naming, fluency, processing speed, executive/Trails-B, visuospatial/Benson), can we
legitimately estimate **how advanced** (stage) or **what type** (AD vs vascular vs LBD vs FTLD) the impairment is —
or does any apparent separation just reflect "sicker people score worse on everything" (the severity confound)?
`nacc-subtype-cli.ts` → `data/nacc-subtype.json`. Reference labels are NACC's own: `CDRGLOB`/`CDRSUM` (stage),
`NACCETPR` primary etiology among dementia cases (type). Held-out, subject-level, latest visit. **Never outputs a
diagnosis** — it measures separability (AUC) only. Run N=57,038 subjects.

- **STAGING — weak/not defensible as a label.** MCI-level (CDR 0.5) vs dementia-range (CDR ≥1): AUC **0.824**, but
  this is **circular** (CDR is scored partly *from* cognition + informant/function) so it is inflated. Fine staging —
  mild (CDR 1) vs moderate-severe (CDR ≥2): AUC **0.668**. So we can crudely say "more vs less impaired" (unsurprising,
  and circular), but we cannot finely stage. **Verdict: do NOT emit a stage label.** The one legitimate stage-adjacent
  signal we already collect is the functional-difficulty item (MCI-vs-dementia is fundamentally a functional-
  independence call) — and that is the clinician's to make, not ours.
- **TYPE — the profile SHAPE separates AD from non-AD *beyond severity* (a genuine, if hedged, green light).**
  Dementia cases: AD 16,664 / FTLD 2,343 / LBD 1,549 / Vascular 581. Pairwise held-out AUC vs a severity-only
  (CDR-SB + global MoCA) comparator:
  - AD vs Vascular: profile **0.835** vs severity 0.637 → **profile adds +0.198**
  - AD vs LBD:      profile **0.841** vs severity 0.632 → **+0.209**
  - AD vs FTLD:     profile **0.762** vs severity 0.624 → **+0.138**
  - AD vs rest (deployment-realistic one-vs-rest): profile **0.713** vs severity 0.636.
  The **severity-confound test passes**: the profile beats severity-only by +0.14 to +0.21 AUC, so the separation is
  **shape, not just how-bad**. The mean-profile-by-etiology table is clinically coherent (AD = worst memory /
  amnestic-predominant; FTLD = memory-*spared* but worst naming; Vascular + LBD = slowest Trails / most dysexecutive),
  which validates the domain→NACC mapping.

**Verdict:** a **hedged, clinician-only "cognitive profile" panel** — framed as *"pattern more consistent with a
cortical-amnestic (AD-like) profile vs a subcortical/dysexecutive profile"* — is **defensible on this evidence**, as
**decision support, never a subtype diagnosis or a stage.** Caveats that gate it: (1) NACC is AD-dominant + memory-
clinic enriched, so the class MIX will not transport (discrimination transports better than base mix), and the
rare classes (Vascular n=581) are observed thinly — we can't honestly name a class we barely see; (2) the honest
deployment framing is a **coarse 2-way lean** (AD vs rest, AUC ~0.71), not a confident 4-way subtype; (3) Trail-B
non-completion correlates with severity, so complete-case models lean toward the less impaired. All of it stays
**clinical-sign-off gated** (brief constraints 2 + 5: router never gatekeeper, no diagnostic language). SHADOW, never applied.

## 12. Is the engine's PROBABILITY calibrated (not just discriminative)? — `npm run probcal:nacc`
Every prior runner measured DISCRIMINATION (AUC — can it rank a case above a non-case?). This one measures
CALIBRATION: when the engine says "60%", are ~60% of those people actually cases? It runs the REAL engine
(`computePostTest`: age-anchored prior × fused {cognitive, memory-pattern, clock, speed, cross-domain profile};
executive excluded — NACC gives raw Trail-B, the engine fuses the B-A contrast) over each subject and compares
the predicted probability to NACC's label (binary_udsd). `nacc-probcal-cli.ts` → `data/nacc-probcal.json`.
Run N=42,795 subjects.

- **Discrimination:** AUC **0.782** (consistent with the other analyses — the ranking is good).
- **Calibration slope 0.444** → **over-confident**: the placeholder LRs are ~2× too strong on the log-odds
  scale. The reliability diagram is monotonic (predicted rises with observed) but the predicted log-odds move
  ~2.25× more than they should. Calibration intercept 1.94 (base-rate/label-breadth — NOT transported).
- **Held-out recalibration proves the fix generalizes:** fit slope+intercept on a train split, apply to the
  held-out test split → Brier **0.383 → 0.181**, ECE **0.420 → 0.033** (≈13× lower calibration error).

**What transports vs what doesn't (the crux):** NACC is memory-clinic ENRICHED (58.9% cases vs a community few
%), and the label spans MCI|dementia while the prior anchors to community DEMENTIA prevalence — so the overall
LEVEL (mean predicted 16.2% vs observed 58.9%) is an expected offset that lives in the INTERCEPT and is
**re-anchored to the community prior at deployment, never read off NACC**. The calibration **SLOPE** is a
property of the evidence-weighting and DOES transport: it says our LRs are too extreme.

**Verdict + shadow recommendation:** the engine discriminates well but is **over-confident** — the deployed
probabilities should be **shrunk** (a ~0.44 factor on the fused log-odds update) and the level re-anchored to the
community prevalence. This is the number that turns "we have LRs" into "we have a *validated* probability." It
is SHADOW, never auto-applied; the shrinkage magnitude is entangled with the enriched sample + placeholder
cutoffs, so the calibrated correction is itself a **placeholder pending clinical sign-off + calibration on our
own outcomes**. The transportable takeaway: *the placeholder LRs are too aggressive — the model needs
tempering, not sharpening.*

## 13. Within-person decline thresholds (RCI) — `npm run retest:nacc`
The "Confirmed decline" flag compares a person to THEIR OWN past scores (longitudinal-data-model §10). The
numbers behind it — test-retest reliability `r`, the practice effect, and the `expected_aging_slope` — are
cold-start placeholders in `detection.v0_1.json`. This measures them from NACC's repeat testing.
`nacc-retest-cli.ts` → `data/nacc-retest.json`. Reference = consecutive visit pairs where the person was
NORMAL (NACCUDSD=1) at BOTH visits — the "no true decline" population for a Reliable Change Index.
Run: 57,038 subjects, **79,496 stable-normal pairs**, median interval **1.11 yr** (confirms ~annual UDS spacing;
NACCDAYS is a subject-total, so the per-visit interval is recovered as total-span ÷ visit-steps).

| measure | n | measured r | placeholder r | practice (raw) | RCI±95 (raw) | empirical FP% |
|---|---|---|---|---|---|---|
| delayed_recall (MoCA) | 34,191 | **0.50** | 0.78 | +0.02 | 2.7 | 7.7% |
| global MoCA | 27,576 | 0.65 | – | +0.03 | 4.1 | 4.2% |
| fluency (animals) | 70,290 | 0.70 | – | −0.19 | 8.6 | 5.4% |
| speed (Trail A) | 61,736 | 0.68 | – | +0.11 | 23.0 | 3.7% |
| executive (Trail B) | 60,934 | 0.74 | – | +2.12 | 64.3 | 5.9% |
| visuospatial (Benson) | 29,273 | **0.38** | 0.80 | −0.06 | 2.9 | 8.0% |

- **Reliability is LOWER than the placeholders** (delayed_recall 0.50 vs 0.78; visuospatial 0.38 vs 0.80). Since
  the RCI cutoff = 1.96·√2·SD·√(1−r), an over-stated `r` makes the cutoff too NARROW → the flag fires on normal
  wobble. The measured values WIDEN it — i.e., the placeholder decline flag is currently too trigger-happy.
- **The RCI method validates**: empirical false-positive rate ≈ 5% in stable-normal people (7–8% on the coarse
  0–5 recall/Benson scales, where the normal approximation frays). This is the honesty check that the SEdiff-based
  cutoff means what it claims.
- **ICC + MDC (checklist §4):** the runner now reports **ICC(2,1)** (the proper test-retest reliability, which
  penalizes the practice shift) alongside Pearson r, and labels the cutoff explicitly as the **MDC** (minimal
  detectable change — the decline threshold must sit above it). Practice effects are small, so ICC ≈ r here.
  Against the bars: **visuospatial ICC 0.38 FAILS the 0.5 floor**; delayed_recall 0.50 and speed/global sit at the
  minimum floor (0.5–0.7); only executive (0.74) and fluency (0.70) reach the "good" bar. The visuospatial/clock
  task failing the reliability floor matches its ceiling flag (§17) and worst AUC (§16) — it is the weakest link.
- **Aging slope + practice crossover**: `expected_aging_slope` now has per-band estimates that are clinically
  coherent (fluency/speed/executive worsen monotonically with age; e.g. Trail-B +0.47 s/yr at 65-69 → +5.7 s/yr at
  85+). Younger stable bands show a net *improvement* (practice > aging); older bands a net decline — the exact
  tradeoff the practice-curve + aging-slope arms are meant to separate.

**Caveats (sign-off gated):** NACC's instruments are NOT ours (MoCA 0–5 recall vs our FWT; Benson copy vs our clock),
and the coarse 0–5 scales attenuate reliability (restricted range) — so these inform the placeholders but must be
re-validated on OUR instruments + population. "Stable-normal" is a proxy for "no true change" (some pre-symptomatic
decliners slip in), which slightly inflates the change SD → a slightly *conservative* (safe-direction) RCI. SHADOW,
never applied.

## 14. Decision-curve / net-benefit — does model-based routing avoid over-testing? — `npm run netbenefit:nacc`
The product's whole thesis: spare the low-risk worried-well from expensive, escalatable diagnostics (MRI/PET/LP/
specialist) without missing the genuinely concerning. Decision-curve analysis (Vickers & Elkin 2006) is the
standard proof. `nacc-netbenefit-cli.ts` → `data/nacc-netbenefit.json`. Run N=42,795, AUC 0.782.

**Transport trick:** sensitivity + specificity are classifier properties and transport from NACC; net benefit
depends on PREVALENCE, which does not (NACC is enriched). So sens/spec are read off NACC and net benefit is
computed **analytically at a community prevalence** (a parameter — the gated screening population's rate is
uncertain; base case 15%, range 8–25%). Predicted risk uses the §12-recalibrated engine so a threshold
probability `p_t` (the risk at which a clinician would opt for the workup) is meaningful.

Base case (community prevalence 15%) — the model is the **best strategy across the entire plausible threshold
range (p_t 5–40%)**, beating both work-up-everyone and work-up-no-one:

| p_t | sens | spec | % routed to workup | avoided workups / 100 (vs all) | missed cases / 1000 |
|---|---|---|---|---|---|
| 10% | 0.78 | 0.66 | 40% | 26.5 | 33 |
| 15% | 0.71 | 0.76 | 31% | **39.9** | 43 |
| 20% | 0.66 | 0.79 | 28% | 46.5 | 51 |
| 25% | 0.55 | 0.85 | 21% | 52.7 | 67 |

**The visit-reduction number, quantified:** at a 15% "route to workup" threshold, model-based routing **spares
~40 expensive workups per 100 screened** vs working everyone up, at equal net benefit — the paired cost being
~43 missed cases per 1000 (the within-person monitoring layer is the safety net for those, constraint 8). Useful-
threshold range by prevalence: 8% → 5–25%, 15% → 5–40%, 25% → 7.5–40% — robust.

**Caveats (sign-off gated):** community prevalence is a parameter (report a range, don't pin a single value); the
underlying recalibration is itself a §12 shadow placeholder, so absolute net-benefit + avoided-workup counts move
with the final calibration; the operating point (the deployed cutoff) must be re-derived on our own outcomes,
specificity-first. SHADOW, never applied.

## 15. Fairness / subgroup audit — the patient-facing GATE — `npm run fairness:nacc`
Before the model's output is shown to a patient (the cognitive-profile + monitoring-risk features are already
gated on it), it must not discriminate better for some groups than others. Per subgroup level: DISCRIMINATION
(AUC) + CALIBRATION SLOPE, then the DISPARITY (AUC gap across a dimension's levels; >0.05 flagged to investigate).
`nacc-fairness-cli.ts` → `data/nacc-fairness.json`. Run N=42,795, overall AUC 0.782.

| dimension | AUC gap | read |
|---|---|---|
| **sex** | 0.020 | no concern (Female 0.789 / Male 0.769) |
| **education** | 0.032 | minor (≤12yr 0.762 → 17+yr 0.794) |
| **age band** | 0.084 ⚠ | better in the young (0.85 @ 55-59 → 0.77 @ 85+) — harder to separate where everyone declines |
| **race** | 0.114 ⚠ | **worse for Black (0.729) and American Indian (0.692)** vs White (0.797) / Asian (0.806); calibration slope also worse (0.33 / 0.29 vs ~0.49) |

**The gate did its job:** it caught a real **race disparity** (and a milder age one). This is a flag to
INVESTIGATE and remediate before any patient-facing use — not a verdict that the model is irreparably biased:
the gap can reflect true model bias, subgroup label noise, or case-mix, and must be disentangled. Thin groups
(NH/Pacific Islander n=23, MENA n=13) are flagged low-power and not judged.

**Caveats (why this is a gate, not a certificate):** AUC + slope transport from NACC, but NACC is enriched AND
historically skews White + highly educated — so the group MIX and absolute performance do NOT transport, and the
audit **must be repeated on our own representative population** with adequate subgroup Ns. Hispanic ethnicity was
not in this extract (add it + intersectional cells when available). SHADOW/audit — it GATES patient-facing use, it
does not tune the model.

## 16. Accuracy benchmark — operating characteristics, ablation, criterion validity — `npm run benchmark:nacc`
Benchmarks the engine against the accuracy-requirements checklist (§1 operating characteristics, §2 fusion
ablation, §6 criterion validity). `nacc-benchmark-cli.ts` → `data/nacc-benchmark.json`. N=42,795. PPV/NPV at an
assumed deployment prevalence of 15% (they do NOT transport from NACC's enriched rate).

**§1 Operating characteristics (Youden-optimal point):**

| target | AUC | sens | spec | LR+ | LR− | PPV@15% | NPV@15% | 80/80? |
|---|---|---|---|---|---|---|---|---|
| dementia vs normal | 0.833 | 81.3% | 75.6% | 3.33 | 0.25 | 37% | 96% | ✗ (spec <80) |
| MCI vs normal | 0.694 | 60.5% | 71.3% | 2.11 | 0.55 | 27% | 91% | ✗ |
| impaired vs normal | 0.782 | 71.4% | 75.6% | 2.92 | 0.38 | 34% | 94% | ✗ |

MCI-vs-normal (0.69) is much harder than dementia-vs-normal (0.83) — exactly the checklist's "expect lower for
MCI, don't over-claim." The current PLACEHOLDER cutoffs do not clear 80/80 (dementia is close: 81/76).

**§2 Ablation — the fusion works, but a single cutoff is throwing away accuracy:**
- FUSED engine (binary signals) AUC **0.782** — ✓ beats the best single BINARY signal (fluency 0.769, cognitive
  0.734). So the fusion logic is sound (no bug; the checklist §2 check passes for the deployed binary architecture).
- **BINARIZATION HEADROOM = 0.107 AUC.** The continuous MoCA alone scores **0.889**, but the engine binarizes it at
  a single cutoff (MoCA<26 → pos/neg) before fusing, collapsing 0.889 → a 0.734 binary contribution. **Feeding a
  GRADED / continuous cognitive likelihood ratio instead of one pos/neg cutoff is the single biggest available
  accuracy gain** — and is likely what's needed to clear the 80/80 bar for impaired-vs-normal. (Same root cause as
  the checklist §3 range-utilization point: a single cutoff on a 0–30 scale discards most of the range.)

**§6 Criterion validity (Spearman, engine score vs external standard):** NACCMMSE ρ **−0.774**, NACCMOCA ρ **−0.769**
(strong — higher engine risk ↔ lower cognition), CDR-global ρ **0.504** (moderate — CDR is a global function+cognition
stage). Criterion validity is established.

**Verdict:** discrimination is genuinely good (AUC 0.78–0.83) and criterion-valid, the fusion earns its keep, and
MCI is honestly harder. The clear next accuracy lever is **graded (not binary) cognitive scoring** — worth ~0.1 AUC.
All SHADOW / sign-off gated; PPV/NPV re-derive at the true screened-population prevalence.

## 17. Ceiling / floor audit — checklist §3 — `npm run ceiling:nacc`
Does a task ceiling in the healthy group (and early-MCI), making it dead weight for early detection?
`nacc-ceiling-cli.ts` → `data/nacc-ceiling.json`. Per task: % of each label group within 2 of the max, and
Cohen's d for the hardest split (normal vs MCI). High ceiling + weak separation (|d| < 0.5) = flagged.

| task | normal @ceiling | MCI @ceiling | d (normal vs MCI) | flag |
|---|---|---|---|---|
| memory recall — MoCA delayed (0–5) | 78% | 36% | 1.16 | ok (separates despite coarse scale) |
| memory recall — CERAD delayed (0–10) | 45% | 7% | **1.57** | ok (finer scale separates best) |
| global MoCA (0–30) | 39% | 6% | 1.31 | ok |
| naming — MINT (0–32) | 70% | 42% | 0.72 | ok (borderline) |
| **visuospatial — Benson copy (0–17)** | **80%** | **64%** | **0.44** | **⚠ ceiling** |
| fluency / speed / executive (unbounded) | — | — | 0.70–0.94 | ok (no ceiling) |

- **Benson/visuospatial (clock-type) is flagged**: healthy (80%) AND early-MCI (64%) both pile up near the top with
  weak separation (d 0.44) — exactly the checklist's dead-weight case. It corroborates the other analyses (worst
  reliability 0.38 in §13, worst binary AUC 0.63 in §16): the clock/visuospatial task is consistently the weakest
  link and is the priority for **adaptive difficulty or replacement**.
- **Memory recall works but the coarse 0–5 scale limits precision**: 78% of healthy sit within 2 of the ceiling on
  the MoCA 0–5 recall, yet it still separates (d 1.16) because MCI drops off (36%). The finer CERAD 0–10 recall
  separates best (d 1.57) — the argument for a longer word list + the recognition trial (which we have). This ties to
  the coarse-scale reliability (r 0.50, §13) and the binarization headroom (§16): more range = more accuracy.
- **Continuous tasks (fluency/speed/executive) are ceiling-free** and separate well (d 0.70–0.94).

**Caveats:** NACC is enriched (fewer truly-healthy) so the healthy-group ceiling % is indicative, and NACC's tasks
are NOT identical to ours — re-check on our own instruments. The fix for a flagged task is adaptive difficulty
(items matched to ability), the checklist's recommended solution — a product change, sign-off gated. SHADOW.

## 18. Graded (not binary) cognitive scoring — measured + BUILT — `npm run graded:nacc`
The benchmark (§16) showed the engine's biggest available accuracy loss was **binarizing** the cognitive test at
a single cutoff. This measures the per-score interval likelihood ratios that let the engine use the FULL recall
score, and wires them in. `nacc-graded-cli.ts` → `data/nacc-graded.json`.

- **Headroom (impaired-vs-normal):** grading the 0–5 recall lifts AUC **0.788 → 0.852 (+0.064)**; grading the MoCA
  total (0–30) lifts **0.783 → 0.892 (+0.109)** — confirming the benchmark and the general "use the whole range" rule.
- **Measured interval LRs** for MoCA delayed recall (our FWT-recall analog): 0→11.0, 1→2.1, 2→0.92, 3→0.49, 4→0.29,
  5→0.13 — a smooth monotonic curve vs the old 6.56/0.1 step.

**BUILT (engine change, backward-compatible):**
- Config: `lr.mini_cog.dementia` gains `score_max` + a `bands` table (`scoring.v0_1.json`; schema type extended).
  The shape is NACC-informed but the exact values are ANCHORED to the current binary boundary (total recall ≤3 stays
  positive, >3 negative: 0→12, 1→9, 2→7, 3→5, 4→0.35, 5→0.1) so tiers don't shuffle on a placeholder. EXACT values are
  PLACEHOLDER pending calibration on OUR free+cued task (NACC's recall is free-only, a different scale).
- Engine: `computePostTest({ cognitiveScore })` looks up the graded LR by score band when a raw score is supplied;
  omit it and the binary pos/neg path runs exactly as before (fully back-compatible — the whole `@dp/scoring` suite is
  unchanged). `testPositive` still gates the memory-pattern / coherent-profile features. `explainScreening` traces it.
- Clinic: `scoreQuestionnaire` now passes `cognitiveScore = totalRecall`, so recall 0 counts more than recall 3 though
  both are "positive." 6 new engine tests + the full suite (497) green — no tier/zone regression.

**Result:** the checklist's top accuracy lever is now WIRED — the engine uses the graded recall, not a single cutoff.
The remaining gain (the 0–30 MoCA-total-scale headroom) would come from a broader graded battery; the band values stay
sign-off gated pending our own-task calibration.

## 19. Acting on the audit: the clock/visuospatial signal RETIRED from fusion
Three independent NACC analyses converged on the same verdict — the visuospatial/clock task is the weakest link:
it FAILS the test-retest reliability floor (ICC 0.38, §13), CEILINGS in both healthy and early-MCI (d 0.44, §17),
and has the worst single-signal discrimination (AUC 0.63, §16). On top of that, our clock isn't even properly
scored yet (a coverage heuristic; real clock scoring is a deferred vision model). Fusing an unreliable, unscored,
ceiling-prone signal only adds false positives at low prevalence — where specificity is the dominant concern.

**Action (BUILT):** `scoreQuestionnaire` no longer fuses the clock into the tier. It is now **supplementary** —
scored, captured, and shown to the clinician (like naming/fluency), but out of the fused probability. The
cross-domain **coherent-profile** feature now keys off the *reliable* secondary domains (processing speed + the
executive B-A contrast), not the clock. The engine still SUPPORTS clock fusion (the `lr_clock` config + the
`computePostTest({ clock })` path are retained), so a properly-scored, reliability-validated visuospatial task can
re-earn a place. This is the project's standard "a signal must earn fusion" discipline applied in reverse: the
clock had it on a placeholder, the calibration evidence took it back. Full suite 497 green (clock tests rewritten
to the supplementary behavior); no tier/zone regression. The proper fix — a graded, ceiling-resistant,
engine-scorable visuospatial task (or real clock scoring) — remains a flagged design item.
