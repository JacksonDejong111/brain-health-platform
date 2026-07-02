# Synthesis — A Multi-Domain, Self-Administrable Screening Battery Across Dementia Types

> Build-ready synthesis of the per-type research files in this folder:
> [alzheimers.md](alzheimers.md) · [vascular.md](vascular.md) · [frontotemporal.md](frontotemporal.md) ·
> [lewy-body.md](lewy-body.md) · [mixed-pdd-ppa.md](mixed-pdd-ppa.md).
>
> **This informs DETECTION and PATTERN-PROFILING only — never diagnosis.** No task or pattern below
> identifies a dementia *type* in an individual; the value is routing the right people to a clinician and
> safely reassuring the worried-well. Every accuracy figure is from a specific study cited in the linked
> files; most are single-site/small-sample (preliminary). All cutoffs/weights the product derives from
> this remain **placeholders pending clinical sign-off**.

## 1. Type → early domain → recommended self-administrable task → coverage rationale

| Dementia type | Earliest domain / signature | Recommended self-administrable task(s) | Coverage rationale & caveats |
|---|---|---|---|
| **Alzheimer's (AD)** | Episodic memory; **storage** deficit — recall fails AND **cueing/recognition does NOT rescue**; rapid forgetting (delayed<immediate) | **Visual/associative memory with an explicit recall→recognition (or cued-recall) contrast**, transient stimuli, in-app-scripted delay (e.g. Cogstate-style, neotiv mnemonic discrimination) | The recall-vs-recognition dissociation is the single most type-discriminating memory signature. Unsupervised **verbal** word-lists are gameable (write them down) and the delay is uncontrolled — use visual, transient, timed, repeated instead [see alzheimers.md] |
| **Vascular (VaD/VCI)** | Executive function, **processing speed**, attention; memory (esp. recognition) relatively spared early | **Speeded symbol-coding (SDMT-like)** + timed set-shifting (digital Trail-B analogue) + choice reaction time | Memory-first screens (esp. MMSE) miss ~30% of vascular cases; the detector must be a *speed/executive* task. Speeded tasks also resist gaming. VCI-specific unsupervised-home validation is still thin (SDMT remote evidence is mostly from MS) [see vascular.md] |
| **Frontotemporal — bvFTD** | **Social cognition + behavior** (disinhibition, apathy, loss of empathy) + executive; **episodic memory often spared early** | **Informant/behavioral report channel** (behavior + social-cognition items) is essential; plus executive tasks (fluency, set-shifting) | Standard memory screens under-detect FTD; patients have **anosognosia**, so self-report is unreliable — an informant channel is the sensitivity lever. No social-cognition task is validated for unsupervised at-home use in FTD; the FTD-specific unsupervised app (ALLFTD-mApp) lacks a social-cognition task [see frontotemporal.md] |
| **FTD — PPA (sv/nfv/lv)** | **Language** — naming/word-meaning (svPPA), agrammatism/effortful speech (nfvPPA), repetition/word-finding (lvPPA; often AD pathology) | **Timed category + letter fluency** (speeded); naming; **connected-speech capture** for later analysis | Fluency dissociation (svPPA: category≪letter; nfvPPA: reverse) is a *pattern* signal. Verbally-loaded screens mislabel PPA as global decline. Remote speech analysis is promising but preliminary — supplementary/down-weighted [see frontotemporal.md, mixed-pdd-ppa.md] |
| **Lewy body (DLB)** | **Fluctuating attention** (RT variability), **visuospatial** deficits, executive; **retrieval-pattern** memory — **cueing/recognition rescues** (opposite of AD) | **Repeated remote sampling of reaction-time intra-individual variability** (the fluctuation signal) + visuospatial figure-copy/clock (digital stroke capture) + the recall→recognition contrast | RT variability is speeded (gaming-resistant) and *is* the fluctuation mechanism; repeated at-home sampling may capture fluctuations a single clinic visit misses. Feasibility shown in AD-risk cohorts, not yet DLB-validated [see lewy-body.md] |
| **Mixed (AD + cerebrovascular ± Lewy)** | **Blend**: amnestic (storage) + executive/processing-speed (+ retrieval features) | The **whole battery** — memory contrast + processing speed together | Mixed pathology is the *rule* in late-life dementia (rises to first/second rank in the oldest-old); "pure AD" is a minority. **This is the core argument for a multi-domain battery** over a memory-only screen [see mixed-pdd-ppa.md] |
| **Parkinson's disease dementia (PDD)** | Executive, attention, visuospatial; **retrieval-pattern** memory (cueing helps) | Same subcortical set as DLB (processing speed, set-shifting, visuospatial, recall→recognition contrast) | Profile overlaps DLB heavily (the DLB/PDD split is an arbitrary "1-year rule" the screen should not adjudicate). MoCA remote/unsupervised sensitivity drops (~0.56) [see mixed-pdd-ppa.md] |

## 2. Recommended multi-domain battery (free & self-administrable)

Designed so each domain is a **feature feeding one fused model** (as the platform already does), not a
per-domain pass/fail gate, and so the *pattern across domains* is what profiles risk:

1. **Memory with a recall → recognition/cued-recall contrast** — visual/associative stimuli, transient
   presentation, **in-app-scripted delay**, timed input. Yields the **storage-vs-retrieval** feature that
   separates the AD/amnestic axis (storage: cueing fails) from the DLB/PDD/vascular axis (retrieval:
   cueing rescues). *This is the highest-value single element.*
2. **Speeded processing-speed task (SDMT-style symbol-coding)** — the vascular/subcortical detector;
   intrinsically gaming-resistant (you cannot fake being faster).
3. **Executive / attention: timed set-shifting (Trail-B analogue) + choice-reaction-time with
   intra-individual variability captured across repeated sessions** — covers vascular, FTD-executive,
   PDD, and the **DLB fluctuation** signal.
4. **Visuospatial: digital figure-copy / clock-drawing with stroke-level capture** — DLB/PDD
   visuospatial signature (already prototyped in this codebase's clock task).
5. **Language: timed category + letter fluency** (speeded → resists gaming; gives the PPA/AD fluency
   pattern) **+ optional connected-speech capture** for the consented speech-analysis arm (supplementary,
   down-weighted, per the current design).
6. **Informant + behavioral/social-cognition report channel** — **required** for FTD sensitivity given
   anosognosia; informant concern also strengthens every other type. (Note: the FTD-specific informant
   scales — FBI/CBI-R/FrSBe — lack published *remote* validation, so a remotely delivered version is a
   novel application needing its own sign-off.)
7. **Longitudinal within-person repeated sampling** — the safety net for cross-sectionally missed cases
   and the natural way to capture DLB fluctuations and mixed-disease drift over time.

## 3. Required design notes

**Which domains resist unsupervised gaming**
- **Speeded/timed tasks resist gaming** — processing speed (SDMT), reaction time / RT variability, timed
  fluency, timed set-shifting: a user cannot make themselves genuinely *faster*, and cannot look up an
  answer within the time window. These are the backbone of an unsupervised battery.
- **Visual, transient-stimulus memory** with an in-app-scripted delay resists lookup far better than an
  unsupervised **verbal word-list**, which is both gameable (write the words down) and delay-uncontrolled
  — the recurring warning across the memory literature (alzheimers.md).
- **The informant channel resists patient-side gaming and anosognosia**, but introduces its own noise
  (informant availability, self-vs-informant divergence).
- Even validated web tasks show a small unsupervised inflation and a "users may look up answers" caveat
  (e.g. RMET; frontotemporal.md) — mitigate with speeded formats, transient stimuli, and averaging across
  repeated sessions.

**Where the type-signatures overlap (and thus can't be cleanly separated)**
- **DLB ≈ PDD** — nearly identical cognitive profile; separated clinically only by an arbitrary timing
  rule. Do not attempt to distinguish them.
- **Vascular ≈ DLB ≈ PDD** share the **subcortical executive / processing-speed / retrieval-memory**
  pattern — a "non-amnestic, slowed, retrieval-pattern" profile flags this *cluster*, not a specific type.
- **lvPPA overlaps AD** (usually AD pathology); **mixed** is by definition an AD+vascular blend.
- Practical consequence: the battery should output a **pattern profile** ("amnestic-storage" vs
  "subcortical-executive-retrieval" vs "language-predominant" vs "behavioral/social-cognition"), each as a
  probability-shifting feature — never a type label.

**Detection, not diagnosis (reminder)**
- Everything here feeds *routing* — reassure-and-monitor vs. bring-to-a-clinician — with a human in the
  loop at every decision point. No pattern above is diagnostic; at a low base rate in a worried-well
  population, specificity and the storage-vs-retrieval/speed contrasts matter more than any single
  "positive," and within-person change is the safety net for cross-sectionally missed cases.

## 4. Source coverage & the single strongest recommendation

**Distinct sources per type file:** Alzheimer's 26 · Vascular 22 · Frontotemporal ~40 (consolidated from 8
sub-topic sweeps) · Lewy body 23 · Mixed/PDD/PPA 27. (Each file marks fetch-verified vs. search-listed
citations and flags "not found" items rather than inventing numbers.)

**Single strongest recommendation for the battery:** build the memory task around an explicit
**recall → recognition / cued-recall contrast** using **visual, transient stimuli with an in-app-scripted
delay**, and pair it with a **speeded processing-speed task (SDMT-style)**. That pairing is the
highest-value, most gaming-resistant, and most type-discriminating core available for free at-home use: the
memory contrast separates the **AD/amnestic-storage** axis (cueing fails) from the **subcortical retrieval
pattern** shared by DLB/PDD/vascular (cueing rescues), while the speeded task catches the
vascular/subcortical cases a memory-only screen misses — together covering the amnestic *and* non-amnestic
halves of the (dominant) mixed-dementia population. Add the informant/behavioral channel to reach FTD,
which the cognitive tasks alone will under-detect.
