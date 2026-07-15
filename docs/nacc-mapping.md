# NACC UDS4 → dementIA — Variable Mapping & Calibration Wiring

Maps the questionnaire fields and fusion-model inputs to the exact NACC UDS4 variables, so that when the
investigator CSV arrives it wires straight into the calibration pipeline. Every variable is decoded in the
Researcher's Data Dictionary (`uds4-rdd.csv`).

**Executable form:** [`services/api/server/src/nacc-sample.ts`](../services/api/server/src/nacc-sample.ts)
(`mapNaccRows` → `CalibrationSample[]` → the existing `fitCalibration`). It ships **`verified: false`**: the
missing-value codes and cutoffs below are placeholders and the mapper **refuses to emit** until they are
reconciled with the RDD and signed off (per `docs/analysis-plan.md`). Do not flip `verified` without that review.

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
  gate already exist and map at the outcome level.
- **Naming (MINT/anomia)** is the one genuine domain we lack. Adding a naming task is optional new clinical
  content → **clinical sign-off gated**, not auto-added.
- **APOE** is deliberately NOT added (constraint above).

## 6. Cautions
- **Subject-level split** (participant, not visit) — non-negotiable; `mapNaccRows` enforces the dedupe.
- NACC is memory-clinic-**enriched** → higher impairment prevalence than the deployment population. Fit LRs
  here, keep a community prior, and **recompute PPV/NPV at the real deployment prevalence** (`fitCalibration`
  emits the enriched-prevalence warning).
- Decode NACC missing codes **per variable** before modeling.
- No speech signal here — the speech branch stays with DementiaBank/ADReSS.
