# Alzheimer's Disease — Cognitive Signature & Self-Administrable Detection

> Research reference for a multi-domain, self-administrable dementia **screening** questionnaire
> (detection / pattern-profiling only, never diagnosis). Every substantive claim is cited to a
> retrievable source in the Sources list. Numbers are quoted as reported by each source; where a
> figure could not be verified it is marked "not found in sources reviewed."
>
> **Confidence labels used below:** `[well-established]` = meta-analysis, guideline, or replicated
> across cohorts; `[single-study / preliminary]` = one cohort, pilot, or not yet replicated.

---

## Earliest-affected domains & cognitive signature

**Earliest-affected domain: episodic (declarative) memory, driven by medial temporal lobe pathology.**
In typical (amnestic) Alzheimer's disease, tau neurofibrillary tangles appear first in the
transentorhinal/entorhinal cortex and hippocampus and only later spread to neocortex — the basis of
Braak & Braak staging. Because the hippocampal formation is the substrate of episodic memory, this
early pathology explains why anterograde episodic-memory impairment is the first and most prominent
clinical deficit in typical AD `[well-established]` [1][2]. Entorhinal/hippocampal morphometric change
is specifically related to episodic-memory deficits early in the illness [2].

**The specific cognitive signature (what distinguishes AD amnesia from normal aging or "retrieval-only"
disorders):**

- **Impaired *storage/consolidation*, not just retrieval — so cueing does NOT rescue recall (in
  established disease).** This is the single most diagnostically important feature. Tests that control
  encoding and then provide semantic cues (the FCSRT paradigm) separate a *retrieval* problem (helped by
  cues — seen in normal aging and in frontal/subcortical dysfunction) from a genuine *storage* deficit
  (NOT normalized by cues — the hallmark of typical AD). In AD, total (cued) recall stays impaired
  despite effective cueing `[well-established]` [3][4].
- **Temporal unfolding — free recall fails first, cued recall fails late.** In the predementia course,
  **free-recall decline begins ~7 years before dementia diagnosis** (early impaired retrieval of stored
  memories), while **total/cued recall stays largely intact until the late prodromal stage (~2–3 years
  before diagnosis), when cueing fails to normalize recall** — i.e., storage itself has failed
  `[single-study / preliminary]` (large longitudinal cohort, Grober et al.) [3].
- **Rapid forgetting / poor "savings": delayed recall degrades disproportionately vs immediate recall.**
  The delayed-recall (and savings = delayed ÷ immediate) measure is where AD shows its steepest deficit;
  30-minute delayed recall is the conventional gold-standard window [8]. `[well-established that delayed
  recall is the most discriminating index]` [8].
- **Accelerated long-term forgetting (ALF).** Material that is retained normally at 30 minutes can be
  lost abnormally fast over days to weeks. Extending the delay from 30 min to 1 week / 4 weeks improves
  identification of people who will decline, and ALF is present in *presymptomatic* autosomal-dominant AD
  mutation carriers — but this uses non-standard long delays and is `[single-study / preliminary]`
  [16][17].
- **Recall vs recognition dissociation, and intrusion / false-positive errors.** AD produces poor
  *discriminability* (hits minus false alarms) on recognition testing and elevated intrusion errors on
  recall — reflecting failed storage plus loss of the ability to reject lures, not merely a retrieval
  block. Recognition is impaired (not spared) in AD, and false-positive endorsements are elevated;
  false-memory/intrusion load is associated with underlying AD (amyloid-PET-positive) pathology in
  amnestic MCI `[single-study / preliminary — replicated concept, cohort-specific numbers]` [13][14][15].
- **Flat learning curve across trials.** On multi-trial list-learning (RAVLT, CERAD, CVLT), AD shows
  reduced acquisition across repetitions (a blunted learning slope) in addition to the delayed-recall and
  recognition deficits [5][8].

**Practical implication for a screening questionnaire:** the discriminating signal is not "did they
forget a word" but the *pattern* — poor **delayed** recall + **rapid forgetting (low savings)** +
**cueing/recognition failing to rescue** + **intrusions**. A design that captures immediate vs delayed
recall AND whether cues help is far more AD-specific than a single recall count.

---

## Detecting tasks (with sensitivity/specificity/AUC)

> Anchor figures come from a meta-analysis [8]; task-specific figures are from named cohorts and are
> flagged as single-study where relevant. Sens/spec depend heavily on the contrast (AD-vs-healthy is
> much easier than MCI-vs-healthy) — both are given where available.

**Meta-analytic anchors (Weissberger et al., 2017, *Neuropsychology Review*) `[well-established]` [8]:**

| Measure | AD vs Healthy | MCI vs Healthy |
|---|---|---|
| Overall delayed recall | Sens **89%**, Spec **89%** | Sens **75%**, Spec **81%** |
| Delayed list free recall | Sens **90%**, Spec **87%** | Sens **73%**, Spec **83%** |
| Delayed list **cued/selective reminding** (FCSRT-type) | Sens **91%**, Spec **92%** | Sens **72%**, Spec **85%** |
| Delayed story free recall (Logical Memory-type) | Sens **86%**, Spec **88%** | Sens **74%**, Spec **79%** |
| Delayed visual free recall | Sens **84%**, Spec **81%** | (not reported here) |

Takeaway: cued/selective-reminding (FCSRT) has the **highest specificity** for AD; all delayed-recall
measures drop markedly in sensitivity for MCI (the early target).

**Free and Cued Selective Reminding Test (FCSRT / FCSRT-IR):**
- Widely regarded as the most accurate single memory test for prodromal AD; its value is the
  encoding-controlled + semantic-cue design that exposes the storage deficit `[well-established
  concept]` [4][19].
- Differential-diagnosis cohort (ClinAD, Teichmann et al., 2017): FCSRT distinguished typical AD from all
  other conditions with **sensitivity 100%, specificity 75%** `[single-study]` [6].
- MCI-to-AD progression (Mazzeo et al., 2018): the five FCSRT indices had **sensitivity 56–81%,
  specificity 67–83%, AUC 0.69–0.76** (delayed free recall best, AUC **0.76**). Reported cutoffs for
  prodromal AD: free recall ≤17/48, total recall ≤40/48, index of cueing sensitivity <71%
  `[single-study]` [7].

**RAVLT (Rey Auditory Verbal Learning Test), 15-word, multi-trial:**
- Meta-analytic delayed-list-free-recall figures apply (above) [8].
- In MCI with CSF AD profile, verbal episodic-memory measures including RAVLT delayed recall reached
  **AUC ≈ 0.69** (sens 0.75, spec 0.58) alone, improving when combined with other verbal-memory measures
  `[single-study]` [5].
- FCSRT and RAVLT were **broadly equivalent** at detecting medial-temporal-lobe atrophy and tau
  `[single-study, 2025]` [9].

**CERAD Word List (10 words, learning + delayed recall + recognition):**
- CERAD compound scores discriminated progressive-MCI (prodromal AD) from controls with **AUC 0.95–0.96,
  sensitivity 87–89%, specificity 84–86%** (AddNeuroMed, Ehrensperger et al., 2010) `[single-study]` [10].
- CERAD immediate and delayed recall predicted incident AD dementia with **AUC ≈ 0.835–0.838** in primary
  care [11]; in a memory clinic, delayed recall gave **AUC 0.863 (sens 88%) for NC-vs-MCI** and **AUC
  0.987 (sens 88%) for NC-vs-dementia** `[single-study]` [12].

**Logical Memory (Wechsler story recall, delayed):**
- Meta-analytic delayed-story-recall figures above [8]. It is the memory criterion used to define MCI in
  ADNI, but is **less sensitive for MCI** than for AD dementia `[well-established]` [8].

**Summary ranking for AD-vs-healthy specificity/accuracy:** FCSRT (cued/selective reminding) ≈ CERAD
compound ≥ RAVLT/list free recall ≥ Logical Memory (story). For the harder MCI-vs-healthy contrast, all
lose sensitivity; FCSRT retains the best specificity.

---

## Remote / self-administered / unsupervised validity (+ gaming risks)

**What is genuinely validated for remote, unsupervised, self-administration:**

- **Cogstate Brief Battery (CBB)** — the strongest evidence base. In ADNI-2 (pilot, at-home, self-completed)
  performance was comparable to supervised in-clinic testing `[single-study pilot]` [10-Cogstate = source 21];
  in **ADNI-3 remote unsupervised** use it was valid, reliable, and sensitive to amyloid-associated
  impairment and decline `[single-study, larger]` [22]. Note: the CBB's memory task is a **visual
  card/One-Card-Learning paradigm**, which is harder to game than a verbal word list.
- **neotiv / remote digital memory composite (mnemonic-discrimination + object-in-scene tasks)** — Berron
  et al. (2024, BioFINDER-2): remote unsupervised assessments via personal mobile devices showed good
  construct validity vs standard neuropsychology, correlated with **tau-PET and MRI**, and predicted future
  decline (improved further with plasma p-tau217) `[single-study, well-conducted]` [18]; a companion
  memory-clinic study reported a remote digital memory composite detecting impairment in unsupervised
  settings `[single-study]` [19].
- **CANTAB Paired Associates Learning (PAL), unsupervised online (Brain Health Registry, Ashford et al.,
  2023)** — feasible with minimal support and construct-valid in a remote unsupervised setting; supervised
  PAL differentiates MCI from unimpaired at roughly **sens 83% / spec 82%** (supervised figure)
  `[single-study]` [20]. PAL is **visuospatial object-location**, again cheat-resistant.
- **Scoping review (npj Digital Medicine, 2025)** of remote/unsupervised digital cognitive assessment in
  *preclinical* AD — a good map of the evidence and its immaturity `[review]` [23].

**Important caveat on "tablet" tools that are NOT self-administered:** the **UCSF Brain Health Assessment
(BHA/TabCAT)** is often cited as a self-administrable digital test, but the validation paper explicitly
states it **cannot be self-administered** — it needs a staff member and a quiet room. Its accuracy
(overall .85; sens .88 / spec .80; at fixed 85% specificity, **100% sensitivity to dementia, 84% to MCI**;
AUC >.99 dementia, .94 MCI) is therefore **clinic-administered** performance, not unsupervised [24]. Do not
assume those numbers transfer to at-home use.

**The delayed-recall-timing problem when unsupervised.** The AD signature depends on a *controlled delay*
(e.g., immediate then ~20–30 min later, with distractor-filled intervening time). Unsupervised, you cannot
guarantee the participant waited the correct interval, did not rehearse during it, or did the delayed
portion at all. Batteries validated remotely (Cogstate, neotiv) solve this by scripting the delay in-app
and using filled intervals — a questionnaire that simply says "come back in 20 minutes" cannot control
this and its delayed-recall score will be unreliable. `[well-established design principle; see remote
protocols]` [18][21][22].

**Gaming / inflation risk — this is real and specific to VERBAL memory:**
- Verbal (word-list / story) recall tasks are **vulnerable to cheating because participants can write the
  words down or take notes**; visual memory tasks are much harder to cheat `[single-study, direct
  observation]` [25]. This is a first-order design constraint: an unsupervised, free-text word-recall task
  can be trivially inflated.
- Mitigations with evidence: (a) prefer **visual/associative paradigms** (mnemonic discrimination,
  object-location PAL, visual card learning) that don't lend themselves to note-taking [20][25]; (b)
  present stimuli **transiently and score input under time pressure**; (c) use **repeated sessions and
  average across them** — single-session unsupervised reliability is only poor-to-moderate but rises to
  moderate-to-good when two sessions are averaged `[single-study]` [26]; (d) accept that construct validity
  survives unstandardized environments (distractions, screen size, education did not materially change
  performance) but reliability must be built up over sessions [26].

**Bottom line for the product:** an at-home, free, self-administered memory task can carry real AD signal,
but a naive verbal word-recall questionnaire is both **gameable** (users write words down) and **cannot
control the delay**. The evidence favors app-scripted delays, visual/associative memory paradigms, and
repeated-session averaging over a one-shot verbal recall.

---

## Well-established vs. preliminary (a short list)

**Well-established (meta-analysis / replicated / guideline-level):**
- Episodic memory is the earliest and most prominent affected domain in typical AD, tied to early
  entorhinal/hippocampal (medial temporal lobe) tau pathology (Braak staging) [1][2].
- Delayed recall is the most discriminating memory index; AD-vs-healthy sens/spec ≈ **89% / 89%** overall;
  MCI-vs-healthy is substantially harder (~**75% / 81%**) [8].
- The AD signature = storage deficit in which **cueing and recognition do not rescue recall** (vs
  retrieval-only disorders that are helped by cues); FCSRT's encoding-controlled + cued design captures
  this and has the best specificity [3][4][8].
- Verbal recall tasks are gameable in unsupervised settings [25].

**Single-study / preliminary (use cautiously; cohort-specific):**
- Exact FCSRT cutoffs and AUCs (0.69–0.76; 100%/75% differential) [6][7].
- CERAD compound AUC 0.95–0.96 for prodromal AD [10]; memory-clinic AUCs [11][12].
- All specific remote/unsupervised validity numbers — Cogstate ADNI-2/3, neotiv/Berron, CANTAB-PAL
  online [18][19][20][21][22].
- Accelerated long-term forgetting as an early/preclinical marker [16][17].
- Intrusion / false-recognition load mapping onto AD pathology [14][15].

---

## Sources (numbered; each: Title — Authors (Year) — URL)

1. Neuropathology of Alzheimer's Disease — Serrano-Pozo A, Frosch MP, Masliah E, Hyman BT (2011) — https://pmc.ncbi.nlm.nih.gov/articles/PMC2918894/
2. Hippocampus and its involvement in Alzheimer's disease: a review — Rao YL et al. (2022) — https://pmc.ncbi.nlm.nih.gov/articles/PMC8807768/
3. Temporal unfolding of declining episodic memory on the FCSRT in the predementia phase of Alzheimer's disease — Grober E, Veroff AE, Lipton RB (2018), *Alzheimer's & Dementia: DADM* — https://pmc.ncbi.nlm.nih.gov/articles/PMC5852329/
4. Systematic review of Free and Cued Selective Reminding Test with Immediate Recall (FCSRT-IR) studies: normative data, clinical validity, and correlations with biomarkers — PMC systematic review (authors/year not confirmed in sources reviewed) — https://pmc.ncbi.nlm.nih.gov/articles/PMC12885474/ *(URL is the PMC systematic review; bibliographic details not individually verified)*
5. Predictive value for CSF Alzheimer's disease profile of different measures of verbal episodic memory in patients with MCI — (2024), PMC — https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11133313/
6. Free and Cued Selective Reminding Test – accuracy for the differential diagnosis of Alzheimer's and neurodegenerative diseases (ClinAD) — Teichmann M et al. (2017), *Alzheimer's & Dementia* — https://alz-journals.onlinelibrary.wiley.com/doi/10.1016/j.jalz.2016.12.014
7. Free and cued selective reminding test predicts progression to Alzheimer's disease in people with MCI — Mazzeo S et al. (2018), *Neurological Sciences* — https://link.springer.com/article/10.1007/s10072-018-3507-y
8. Diagnostic Accuracy of Memory Measures in Alzheimer's Dementia and Mild Cognitive Impairment: a Systematic Review and Meta-Analysis — Weissberger GH, Strong JV, Stefanidis KB, et al. (2017), *Neuropsychology Review* 27(4):354–388 — https://pmc.ncbi.nlm.nih.gov/articles/PMC5886311/
9. Equivalence of the FCSRT and RAVLT to detect medial temporal lobe atrophy and tauopathy — (2025), *Scientific Reports* — https://www.nature.com/articles/s41598-025-21260-7
10. CERAD neuropsychological compound scores are accurate in detecting prodromal Alzheimer's disease: a prospective AddNeuroMed study — Ehrensperger MM et al. (2010) — https://pubmed.ncbi.nlm.nih.gov/24246420/
11. Clinical validity of delayed recall tests as a gateway to biomarker-based diagnosis (CERAD delayed recall predicting incident AD) — ScienceDirect (accepted manuscript) — https://www.sciencedirect.com/science/article/am/pii/S019745801630149X
12. Accuracy of cognitive and functional screening tests to Clinical Dementia Rating in an Outpatient Memory Clinic (CERAD delayed recall AUCs) — (2024), PMC — https://www.ncbi.nlm.nih.gov/pmc/articles/PMC11710775/
13. False Recognition in Behavioral Variant Frontotemporal Dementia and Alzheimer's Disease—Disinhibition or Amnesia? — Flanagan EC et al. (2016), *Frontiers in Aging Neuroscience* — https://pmc.ncbi.nlm.nih.gov/articles/PMC4951525/
14. False Memory and Alzheimer's Disease Pathology in Patients with Amnestic MCI: A Study with Amyloid PET — (2021), *Dementia and Geriatric Cognitive Disorders Extra* — https://pmc.ncbi.nlm.nih.gov/articles/PMC8255744/
15. Recall discriminability: utility of a new CVLT-II measure in the differential diagnosis of dementia — Delis DC et al. (2005), *JINS* — https://pubmed.ncbi.nlm.nih.gov/16248906/
16. Accelerated long-term forgetting in healthy older adults predicts cognitive decline over 1 year — (2020), *Alzheimer's Research & Therapy* — https://pmc.ncbi.nlm.nih.gov/articles/PMC7523317/
17. Accelerated long-term forgetting in presymptomatic autosomal dominant Alzheimer's disease: a cross-sectional study — Weston PSJ et al. (2018) — https://pmc.ncbi.nlm.nih.gov/articles/PMC5958413/
18. Remote and unsupervised digital memory assessments can reliably detect cognitive impairment in Alzheimer's disease — Berron D et al. (2024), *Alzheimer's & Dementia* — https://pmc.ncbi.nlm.nih.gov/articles/PMC11709813/
19. A remote digital memory composite to detect cognitive impairment in memory clinic samples in unsupervised settings using mobile devices — (2024), *npj Digital Medicine* — https://www.nature.com/articles/s41746-024-00999-9
20. Performance of the CANTAB Paired Associates Learning task in an unsupervised online setting: Results from the Brain Health Registry — Ashford MT et al. (2023), *J Prev Alzheimers Dis* — https://link.springer.com/article/10.14283/jpad.2023.117
21. Pilot Evaluation of the Unsupervised, At-Home Cogstate Brief Battery in ADNI-2 — Edgar CJ, Siemers E, Maruff P, et al. (2021), *Journal of Alzheimer's Disease* — https://pmc.ncbi.nlm.nih.gov/articles/PMC8543269/
22. Remote, unsupervised assessment of cognitive impairment and decline in Alzheimer's disease using the Cogstate Brief Battery in ADNI-3 — Maruff P et al. (2026), *Alzheimer's & Dementia* — https://alz-journals.onlinelibrary.wiley.com/doi/10.1002/alz.71357
23. A scoping review of remote and unsupervised digital cognitive assessments in preclinical Alzheimer's disease — (2025), *npj Digital Medicine* — https://www.nature.com/articles/s41746-025-01583-5
24. The Brain Health Assessment for Detecting and Diagnosing Neurocognitive Disorders — Possin KL, Moskowitz T, Erlhoff SJ, et al. (2018), *Journal of the American Geriatrics Society* — https://pmc.ncbi.nlm.nih.gov/articles/PMC5889617/
25. Feasibility and reliability of online vs in-person cognitive testing in healthy older people (verbal tasks vulnerable to note-taking/cheating) — (2023), medRxiv preprint — https://www.medrxiv.org/content/10.1101/2023.07.05.23292229.full.pdf
26. Unsupervised mobile app-based cognitive testing in a population-based study of older adults born 1944 (reliability improves with averaged sessions) — (2022), PMC — https://www.ncbi.nlm.nih.gov/pmc/articles/PMC9679642/
