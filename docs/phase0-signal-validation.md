# Phase 0 — Speech-Feature Signal Validation

> **Source-of-truth spec (one of five).** Scope per `CLAUDE.md`: *the speech-feature
> validation prototype (gated on dataset access).* This document defines the Phase 0
> harness that lives in `services/analytics/app/phase0/*` and the passive-speech signal
> path that consumes it (`services/analytics/app/speech.py`, `classifier.py`).
> Read alongside the other four specs: `system-architecture.md` (service boundary,
> config source of truth), `intake-scoring-spec.md` (the §2 fusion this LR feeds),
> `longitudinal-data-model.md` (the within-person speech stream), and
> `intake-questions-and-copy.md` (result copy — which speech never writes directly).

---

## Status banner — read this before reading a number

- **This is a prototype that runs and is tested *today*, with NO validated model in the
  live path.** The classifier in production
  (`PlaceholderSpeechClassifier`, `services/analytics/app/classifier.py:92`) is a
  transparent, rule-based stand-in whose `validated` flag is hard-set `False`
  (`classifier.py:96`). It is deliberately down-weighted, consent-gated, and never trusted
  for any decision.
- **Real signal validation is BLOCKED on a data-use agreement.** The go/no-go bar in §1 can
  only be *claimed* on real ADReSS/DementiaBank data. Until the TalkBank DUA lands, the real
  loader raises by design (`datasource.py:53`) and the harness runs on **synthetic mock
  data** that validates the *pipeline mechanics only*.
- **Every statistical constant here is a literature-seeded PLACEHOLDER pending calibration
  and clinical sign-off.** The fused speech likelihood ratio, the decision threshold, the
  down-weighting factors, and the go/no-go cut are all uncalibrated. Where a number appears,
  it is flagged.
- **Modality boundary.** Phase 0 operates on **text transcripts and derived acoustic
  features only**. Consistent with the platform's hard constraint, it does **not** ingest or
  analyze any medical imaging or EEG.
- **The LLM never touches this decision.** The conversational layer supplies a transcript as
  I/O; the deterministic extractors and the (future) classifier produce the signal.
  In-house speech-to-text (`transcribe.py`) is an *input method*, not a decision-maker.

---

## §1 — Goal and the go/no-go decision bar

**The question Phase 0 exists to answer, before any product is built on it:** *can an
engineered speech-feature pipeline separate cognitively-impaired from healthy speakers at the
accuracy the literature reports, under honest, leakage-free evaluation?*
(`phase0/__init__.py:3-11`.)

This is a **pre-registered kill-switch**, not a feature. If the signal does not clear the bar
on real data under honest evaluation, the speech arm does not ship as a fused signal — it is
not quietly retained at a lower weight to look productive.

**The bar** (`evaluate.py:157-176`, `phase0/__init__.py:11`):

| Combined subject-level AUC | Verdict (`go_no_go`) |
|---|---|
| ≥ 0.80 | `signal_confirmed` |
| ≥ 0.70 and < 0.80 | `marginal` |
| < 0.70 | `insufficient` |

The 0.80 target is **literature-informed**: the mock cohort is deliberately tuned so its
combined AUC lands in the literature range (~0.80–0.87) that the ADReSS/ADReSSo challenge
family reports for combined acoustic+linguistic models (`mockgen.py:43-44`). It is a decision
threshold, **not a result this system has achieved**.

**Critically, `go_no_go` refuses to certify on mock data.** It returns
`valid_claim = not is_mock` (`evaluate.py:169`) and, when the source is synthetic, attaches
the note that *"this AUC reflects a planted signal and is NOT evidence of real-world
accuracy"* (`evaluate.py:170-175`). A green verdict on mock is structurally un-claimable.

---

## §2 — Data access: ADReSS / DementiaBank and the DUA gate

### §2.1 The record unit and the `DataSource` seam

Phase 0 is written against a `DataSource` protocol (`datasource.py:29-32`) that yields
`Utterance` records. The mock source and the real ADReSS source implement the **same
interface**, so swapping mock → real is a **one-line change** once the DUA lands.

The `Utterance` record (`datasource.py:18-26`):

| Field | Meaning |
|---|---|
| `subject_id` | speaker id — **the split key**, never the row index (§6) |
| `label` | `1` = cognitively impaired, `0` = healthy control |
| `age` | years — a **confound to check**, never a feature (`datasource.py:22`) |
| `sex` | `'M'`/`'F'` — a confound to check |
| `transcript` | manual (CHAT-derived) transcript |
| `asr_transcript` | ASR (Whisper) transcript — for the degradation arm (§6) |
| `acoustic` | pre-extracted acoustic feature dict |

The unit is **one utterance per record, each tagged with a `subject_id`**; a subject
contributes several utterances. This is deliberate: it is what makes the subject-level
leakage guard (§6) meaningful and testable.

### §2.2 The block — and why the stub raises by design

`ADReSSDataSource` (`datasource.py:35-58`) is a **clear stub**: `utterances()` raises
`NotImplementedError` with the message that the data *"requires a DementiaBank/TalkBank
data-use agreement."* This is intentional — the pipeline cannot silently fall back to
fabricated data. When the DUA is granted, this loader is specified to:

1. read the `.wav` + `.cha` files;
2. derive **manual transcripts** from the CHAT files;
3. run **Whisper** to produce the ASR transcript for the degradation arm (§6);
4. extract **acoustic features** (openSMILE eGeMAPS + parselmouth — see §4);
5. use the **predefined ADReSS train/test split** and **subject-ID-aware folds**.

A test pins the stub as a stub (`test_phase0.py:109-111`: `ADReSSDataSource(...).utterances()`
must raise). This is the enforcement of *"don't fake data to pass it"* at the data layer.

---

## §3 — Pipeline architecture: what mock validates, and what it does not

The harness is built to **run on mock data now and swap to real ADReSS data later by changing
one line (the `DataSource`)** (`phase0/__init__.py:6-8`). The mock path exercises every
downstream stage — extraction, subject-level splitting, in-fold scaling, ablation, metrics —
so the machinery is proven end-to-end before the data arrives.

**What the mock path validates:** the *pipeline mechanics only*. That subject-level splitting
works, that scaling is fit per fold, that the ablation and bootstrap CI run, that a record
split leaks and a subject split does not.

**What the mock path does NOT validate:** any real-world accuracy. The mock's AUC reflects a
**planted** signal (§9). `report.py` labels a mock run a **`pipeline_self_test`**, not
`signal_validation` (`report.py:31`), and prints a quarantine banner
(`report.py:44-49`, `report.py:8-12`).

The synthetic source (`mockgen.py`) plants **three** properties on purpose, each to give a
specific §6 guard something to catch (`mockgen.py:4-15`):

1. a class signal in both transcript and acoustic features (so the harness recovers
   *something* — proves the plumbing);
2. a **per-subject "voice" offset** shared across a subject's utterances (so a record-level
   split *leaks* and a subject-level split does not — the leakage demo);
3. an **age confound** (impaired speakers skew ~5 y older, and HNR drifts with age — so the
   confound check has something to find).

`MockConfig` (`mockgen.py:37-49`) makes the effect sizes explicit and tunable
(`class_signal=0.5`, `subject_voice=1.6`, `noise=1.7`, `seed=7`). The comment states plainly:
*"NONE of this implies real-world accuracy. The numbers are invented."*

---

## §4 — Acoustic feature arm

**Temporal/pause features carry the most signal** — word-finding difficulty surfaces as
hesitation (`acoustic.py:3-4`). The eight stable acoustic keys (`acoustic.py:14-23`):

| Feature | Impaired direction (`_ACOUSTIC_DIR`, `classifier.py:49-58`) |
|---|---|
| `speech_rate` | ↓ lower (slower) |
| `articulation_rate` | ↓ lower |
| `pause_count` | ↑ higher (more pauses) |
| `mean_pause_dur` | ↑ higher (longer pauses) |
| `phonation_ratio` | ↓ lower (less voiced time) |
| `jitter` | ↑ higher |
| `shimmer` | ↑ higher |
| `hnr` (harmonics-to-noise ratio) | ↓ lower (breathier) |

### The deferred audio → features step

Two extractor paths exist behind one key set (`acoustic.py:26-38`):

- **Mock path — built:** `extract_acoustic_from_features(precomputed)` projects a
  pre-generated dict onto the eight stable keys (missing → `0.0`).
- **Real path — DEFERRED:** `extract_acoustic_from_audio(wav_path)` **raises
  `NotImplementedError`** (`acoustic.py:32-38`). It is the documented swap-in: compute these
  from the `.wav` with **openSMILE (eGeMAPS)** + **parselmouth** (jitter/shimmer/HNR) +
  **librosa** (MFCCs), with a **VAD** for pause segmentation. It is deferred because it needs
  audio capture *and* its own conversational-condition validation (§10).

### The channel-confound trap (the acoustic arm's headline risk)

> *"Watch the channel-confound trap (§4): if classes differ in equipment/SNR, MFCCs can
> encode the recording, not the speaker. Inspect for it; ADReSS mitigates it."*
> (`acoustic.py:9-10`.)

This is the single most dangerous failure mode for an acoustic dementia classifier and the
reason a skeptical reviewer should distrust any high acoustic-only AUC that has not controlled
for it. If impaired and control recordings were made on different hardware, in different rooms,
or at different SNR, a model can reach near-perfect separation by learning the **microphone**,
not the pathology — and it will collapse in deployment where every user is on their own device.
Mitigations, in order of authority:

1. use **ADReSS/ADReSSo**, which are deliberately balanced/normalized for recording quality
   and demographics precisely to blunt this confound;
2. keep the **confound check** (§6) and treat any acoustic-only AUC that exceeds the
   linguistic-only AUC by an implausible margin as a red flag for channel leakage, not signal;
3. defer trusting the acoustic arm in deployment until it is validated on **conversational-
   condition** audio captured through the product's own pipeline (§10).

---

## §5 — Linguistic feature arm

Dependency-light **by design** — regex + `collections`, no spaCy/NLTK — so the *same code*
runs on mock transcripts now and on chat/ASR transcripts later (`linguistic.py:1-11`). The
hallmark impaired-speech markers it targets: **reduced informativeness, pronoun over-reliance,
vague-term substitution, and disfluency.** The ten stable keys (`linguistic.py:29-40`):

| Feature | Captures |
|---|---|
| `ling_token_count` | sample length (also the quality gate, §10) |
| `ling_ttr` | type-token ratio (lexical diversity) |
| `ling_mattr` | length-robust moving-average TTR (Covington), window 20 (`linguistic.py:71-79`) |
| `ling_pronoun_ratio` | over-reliance on pronouns (impaired ↑) |
| `ling_indefinite_rate` | vague-term substitution (`thing`/`stuff`/…) (impaired ↑) |
| `ling_filler_rate` | disfluency (`um`/`uh`/…) (impaired ↑) |
| `ling_repetition_rate` | adjacent word repetition (`linguistic.py:82-86`) |
| `ling_mean_utterance_len` | mean length of utterance |
| `ling_info_unit_coverage` | Cookie-Theft information-unit coverage (impaired ↓) |
| `ling_info_units_per_token` | information density |

The information-unit list (`linguistic.py:22-25`) is the classic **Cookie-Theft** content set
(boy, girl, cookie, jar, stool, mother, dishes, sink, …), the standard picture-description
elicitation in this literature. The empty-transcript path is safe (all-zero, `linguistic.py:46-47`).

**Production tooling (deferred, §5-scoped):** the current keys are the *stable core*. A
production linguistic extractor adds POS-based ratios, dependency-parse syntactic complexity,
CPIDR idea density, embedding-based coherence, and LM perplexity (`linguistic.py:5-7`). The
feature *keys* are held stable so the classifier contract does not move when the extractor
deepens.

---

## §6 — Leakage-safe evaluation (this section is more important than the feature lists)

`evaluate.py` states it outright: *"This section is more important than the feature lists."*
An honest evaluation protocol, not a better feature, is what separates a real signal from a
fraudulently inflated one. Three non-negotiable guards (`evaluate.py:3-6`):

### Guard 1 — subject-level splitting (the highest-value guard)

A speaker must **never** appear in both train and test. Folds are `GroupKFold` keyed on
`subject_id` (`evaluate.py:48-56`). Because a subject's utterances share a per-subject "voice",
a **record-level** split lets the model memorize the speaker and re-identify them in test,
inflating AUC. `leakage_demo` (`evaluate.py:121-131`) runs both and reports the gap:

```
subject_level_auc, record_level_auc, leakage_inflation = record − subject
```

A test asserts the direction holds — `record_level_auc >= subject_level_auc` and
`leakage_inflation >= 0` (`test_phase0.py:78-84`). This is the guard the mock's per-subject
voice offset exists to demonstrate.

### Guard 2 — confound check

`confound_check` (`evaluate.py:134-143`) reports mean age by class and the gap. ADReSS is
pre-matched on age/sex; the mock **plants** a ~5-year gap so the check has something to find
(`test_phase0.py:87-90`). Age is carried through the matrix (`assemble.py`) **as a confound to
inspect, never as a model feature.** A skeptical reviewer should read a large residual age gap
as a reason to distrust a cross-sectional class separation.

### Guard 3 — no fitting on the full dataset

Scaling lives **inside** an sklearn `Pipeline` (`StandardScaler` → `LogisticRegression`,
`evaluate.py:27-34`) so it is fit on **train only, per fold** via `cross_val_predict`. No
statistic is estimated on the full dataset before splitting.

### The ASR-degradation arm

`asr_degradation` (`evaluate.py:146-154`) reruns the **linguistic** stream on the ASR
transcript instead of the manual one and reports `manual_auc → asr_auc (drop)`. This is the
realistic product penalty: deployment sees ASR output, not clean CHAT transcripts. The arm is
wired through `build_matrix(..., use_asr=True)` (`assemble.py:34-36`); the mock stands in for
the real WER hit with a crude token drop/duplicate (`mockgen.py:159-171`).

---

## §7 — Model and metrics

- **Model:** L2-regularized logistic regression (`C=1.0`), chosen as *interpretable and
  appropriate for a small dataset* (`evaluate.py:8-9`, `27-34`). Not a deep net — the dataset
  is small and interpretability matters for a screening claim.
- **Primary metric:** AUC-ROC, with a **subject-cluster bootstrap CI** — the bootstrap
  resamples **subjects, not rows** (`evaluate.py:85-108`), so the interval respects the
  subject-level structure. It falls back to row resampling only when no groups are supplied.
- **Reported alongside:** accuracy, sensitivity, specificity, F1 at a 0.5 threshold on
  out-of-fold probabilities (`evaluate.py:59-82`).
- **Ablation** (`evaluate.py:111-118`): acoustic-only / linguistic-only / combined. Expectation
  encoded in the docstring — **linguistic > acoustic, combined best**; a stream contributing
  nothing is a **bug signal**, not a null result to shrug at.

---

## §8 — Feature assembly (the matrix contract)

`assemble.build_matrix` (`assemble.py:34-58`) combines the acoustic and linguistic streams into
one `FeatureMatrix` (`assemble.py:18-31`) carrying:

- `X` (n_utterances × n_features), `y` (labels);
- `groups` (subject_id per row) — for subject-level splitting;
- `age` (per row) — for the confound check;
- `feature_groups` — which columns are `acoustic` vs `linguistic`, driving the ablation via
  `columns_for(...)`.

The column order is fixed as `ACOUSTIC_FEATURES` then `LINGUISTIC_FEATURES` (`assemble.py:37-39`),
so the two arms are addressable by index without re-deriving keys.

---

## §9 — Report runner and the quarantine

`report.build_report` / `render_markdown` (`report.py`) assemble the numbers the §1 decision
needs — the ablation table, the leakage check, the confound check, the ASR penalty, and the
go/no-go verdict — and render them.

The **quarantine** is explicit (`report.py:8-12`, `report.py:44-49`): on a mock source this is a
**PIPELINE SELF-TEST, not signal validation**. The rendered report carries the banner *">>> 
PIPELINE SELF-TEST (MOCK DATA) — NOT signal validation. AUC reflects a planted signal;
meaningless as real-world accuracy. <<<"* and titles the run *"Phase 0 PIPELINE SELF-TEST."*
`mode` is `pipeline_self_test` whenever `is_mock` (`report.py:31`). Run it with
`python -m app.phase0.report`.

This is the concrete implementation of the `CLAUDE.md` Phase 0 directive: *scaffold the
structure and extractors, flag that train/eval waits on the dataset, and don't fake data to
"pass" it.*

---

## §10 — From validation harness to the live signal

Separately from the offline harness above, the **same Phase 0 extractors** already power a live,
consent-gated speech signal in the analytics service (Spec Amendments v3 §3/§4). This is where
the "one speech modality → one fused likelihood ratio" contract lives.

### The consented analysis path (`speech.py`)

`analyze_speech(transcript, *, consented, acoustic_features=None, classifier=None)`
(`speech.py:35-78`):

1. **Consent gate first.** No consent → `{quality_status: "refused"}` (`speech.py:49-50`).
   Exposed as `POST /speech/analyze` (`main.py:68-83`); the `speech_samples` table is PHI under
   the same confidentiality firewall as every other health table (RLS, employer gets **zero**
   privilege — `db/migrations/0006_speech_samples.sql:23-30`).
2. **Quality gate.** Samples under `MIN_TOKENS = 20` are **discarded**, not scored
   (`speech.py:27`, `56-58`) — short samples do not enter the statistics.
3. **Feature extraction.** Real linguistic features from the transcript; optional pre-extracted
   acoustic features folded into the **same single sample** (`speech.py:60-62`).
4. **Classifier → index → LR.** The classifier emits an impaired-likeness `index`; the sample is
   `speech_positive` when `index > 0.12` (`_PLACEHOLDER_THRESHOLD`, `speech.py:30`, `64-65` —
   **uncalibrated placeholder**); the fused LR is read from config (below).

### The swappable classifier — a trained model drops in with no plumbing change

`SpeechClassifier` is a `Protocol` (`classifier.py:24-32`): a `validated: bool` attribute and a
`score(features) -> float` method. `analyze_speech` depends **only on the protocol**, so a
trained, validated model replaces the placeholder with **no change to the analysis or the
fusion plumbing**. A test injects a fake trained classifier and confirms its own `validated`
flag is honoured end-to-end (`test_speech.py:105-114`).

Today's implementation is `PlaceholderSpeechClassifier` (`classifier.py:92-103`):
- `validated = False` (hard-set);
- `linguistic_index = pronoun_ratio + indefinite_rate − info_unit_coverage`
  (`classifier.py:65-72`);
- when acoustic features are present, it adds `_ACOUSTIC_WEIGHT (0.5) × acoustic_index`
  (`classifier.py:75-103`), where the acoustic sub-index is a signed, scale-relative deviation
  from placeholder reference midpoints (`_ACOUSTIC_REF`, `classifier.py:39-48`) — **all
  uncalibrated**. Absent acoustic features contribute exactly `0.0`, so a transcript-only sample
  is unaffected (`classifier.py:87-89`).

### One modality → one down-weighted §2 likelihood ratio

Linguistic and acoustic features fold into **one** speech signal → **one** fused LR (never two),
avoiding double-counting one modality. The fused value is read from the shared config
(`packages/config/src/scoring.v0_1.json:58`):

```json
"lr_speech": { "pos": 3.0, "neg": 0.4 }
```

bounded by `FUSION_MULTIPLIER_CAP: 8.0` (`scoring.v0_1.json:65`). Its evidence note calls it
*"a deliberately down-weighted placeholder pending conversational-condition validation"*
(`scoring.v0_1.json:91`). This LR is one optional, **off-by-default** signal in the
`intake-scoring-spec.md` fusion — the informant (AD8) signal is **not** fused here because it is
already modeled once in the pre-test prior (`scoring.v0_1.json:54`).

The response always carries `validated: false` unless an injected model sets its own flag
(`speech.py:76-77`); the tests pin `validated is False` for the placeholder even on a valid
sample (`test_speech.py:35-39`).

### The within-person stream (§4 longitudinal)

The same features also persist for the **within-person** speech stream defined in
`longitudinal-data-model.md`: `speech_samples.features` / `speech_z`
(`0006_speech_samples.sql:17-18`), with detection weighting **down-weighted to 0.5** and a
placeholder reliability `r = 0.7` (`packages/config/src/detection.v0_1.json:14-15`). The config
note is explicit about *why* it is down-weighted: *"the Phase 0 extractors were validated on
examiner-collected ADReSS audio, not messy conversation"* (`detection.v0_1.json:13`). (That
config note is written prospectively — the extractors are **not** yet validated on ADReSS at all,
because access is blocked on the DUA; the down-weighting is the safe default until they are.) The
within-person model is also the safety net for anyone a cross-sectional read misses.

---

## What is genuinely deferred, and why

| Deferred item | Blocked on | Where it plugs in |
|---|---|---|
| Training + validating a real classifier | DementiaBank/ADReSS **DUA** + labeled outcomes | `SpeechClassifier` protocol (`classifier.py:24`) — drop-in, no plumbing change |
| Real `ADReSSDataSource.utterances()` | same DUA | `datasource.py:53` (raises today) |
| `audio → acoustic features` (openSMILE/parselmouth/librosa + VAD) | audio capture in-product | `acoustic.extract_acoustic_from_audio` (`acoustic.py:32`, raises today) |
| **Conversational-condition validation** | audio + a conversational validation set | flips `validated` False→True; replaces the placeholder `lr_speech` with a calibrated value |
| Calibrating `lr_speech`, the `0.12` threshold, weights, the `0.80` bar | labeled clinician-confirmed outcomes | the calibration loop (`docs/analysis-plan.md`) |

**Why the conversational-condition caveat is not pedantic:** the Phase 0 extractors, when
validated, would be validated on **examiner-collected ADReSS picture-description audio**. The
product's signal comes from a **free-form chatbot conversation** — a different elicitation task,
a different microphone distribution, and a different language register. A classifier validated on
the former is **not** validated on the latter. Until it is re-validated on conversational data,
`validated` stays `False` and the LR stays down-weighted. Claiming otherwise would be exactly the
channel/condition mismatch §4 warns against.

---

## What is built and tested *today* (no data required)

- **Extractors** — linguistic (10 features) and acoustic (8 keys) run on any transcript / feature
  dict. Tested: key set, ranges, empty-transcript safety, and directional discrimination on the
  planted classes (`test_phase0.py:38-65`).
- **Leakage-safe evaluation** — subject-level `GroupKFold`, in-fold scaling, cluster-bootstrap CI,
  ablation, leakage demo, confound check, ASR arm, go/no-go. Tested: the harness recovers the
  planted signal above chance (`combined.auc > 0.75`), the record-level split demonstrably leaks,
  the confound is found, and `go_no_go` **refuses to certify on mock** (`test_phase0.py:68-107`).
- **Live consented signal** — consent refusal, too-short discard, down-weighted `lr_speech`,
  `validated:false`, impaired-vs-healthy index direction, acoustic fold-in, and injectable
  validated classifier, all tested over the function and the REST endpoint (`test_speech.py`).
- **Quarantine** — a mock report renders as a labeled `pipeline_self_test`, never as validation.

None of the above is evidence of real-world accuracy. It is evidence that the **machinery** —
extraction, honest evaluation, and the down-weighted, consent-gated fusion path — is correct and
ready for real data the day the DUA lands.