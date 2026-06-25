"""Synthetic data source for Phase 0 (stand-in for ADReSS until the DUA lands).

Generates realistic-SHAPED data with a *planted* class signal, so the extraction
+ evaluation pipeline can be built and tested now. Three properties are engineered
on purpose, each to exercise a specific guard from phase0-signal-validation §6:

  1. A class signal in both transcript and acoustic features (so the harness can
     recover *something* — proves the plumbing works).
  2. A per-subject "voice" offset shared across a subject's utterances (so a
     record-level split LEAKS and inflates AUC, while a subject-level split does
     not — this is what the leakage test demonstrates).
  3. An age confound: impaired speakers skew older, and one acoustic feature drifts
     with age (so the confound check has something to find).

NONE of this implies real-world accuracy. The numbers are invented.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .datasource import Utterance

# Cookie-Theft content / information units (phase0 §5): richer use => healthier.
_INFO_UNITS = [
    "boy", "girl", "cookie", "jar", "stool", "mother", "woman", "dishes",
    "sink", "water", "kitchen", "window", "curtain", "plate",
]
_VERBS = ["taking", "falling", "standing", "washing", "reaching", "drying", "looking"]
_FUNCTION = ["the", "a", "is", "and", "on", "there", "with"]
_PRONOUNS = ["he", "she", "it", "they", "this", "that"]
_INDEFINITE = ["thing", "stuff", "something", "someone", "somewhere"]
_FILLERS = ["um", "uh", "er"]


@dataclass
class MockConfig:
    n_subjects: int = 120
    utterances_per_subject: int = 3
    impaired_fraction: float = 0.5
    seed: int = 7
    # Effect sizes (engineered, not measured). Tuned so the combined AUC lands in the
    # literature range (~0.80-0.87) rather than a trivial 1.0 — and so the per-subject
    # voice offset is large enough that a record-level split visibly leaks.
    class_signal: float = 0.5
    subject_voice: float = 1.6   # per-subject offset magnitude (the leakage vehicle)
    noise: float = 1.7


class MockDataSource:
    def __init__(self, config: MockConfig | None = None) -> None:
        self.config = config or MockConfig()

    def name(self) -> str:
        return "mock"

    def is_mock(self) -> bool:
        return True

    def utterances(self) -> list[Utterance]:
        c = self.config
        rng = np.random.RandomState(c.seed)
        out: list[Utterance] = []

        n_impaired = int(round(c.n_subjects * c.impaired_fraction))
        labels = np.array([1] * n_impaired + [0] * (c.n_subjects - n_impaired))
        rng.shuffle(labels)

        for i, label in enumerate(labels):
            # Confound: impaired skew ~5 years older.
            age = float(rng.normal(73 if label else 68, 6))
            sex = "F" if rng.rand() < 0.5 else "M"
            # Per-subject voice offset, shared by all this subject's utterances.
            voice = rng.normal(0, c.subject_voice, size=8)
            # Per-subject lexical tendency (filler-proneness), also shared. Class
            # effect scaled by class_signal so the whole signal is tunable.
            subj_filler = float(
                np.clip(rng.normal(0.05 + 0.08 * label * c.class_signal, 0.03), 0, 0.5)
            )

            for u in range(c.utterances_per_subject):
                sid = f"S{i:04d}"
                transcript = self._make_transcript(rng, label, subj_filler)
                acoustic = self._make_acoustic(rng, label, age, voice)
                out.append(
                    Utterance(
                        subject_id=sid,
                        label=int(label),
                        age=age,
                        sex=sex,
                        transcript=transcript,
                        asr_transcript=_degrade(transcript, rng),
                        acoustic=acoustic,
                    )
                )
        return out

    def _make_transcript(self, rng: np.random.RandomState, label: int, subj_filler: float) -> str:
        """Impaired speech: fewer info units, more pronouns/indefinite terms, more
        fillers and repetition, shorter utterances (phase0 §5)."""
        c = self.config
        # Impaired => shorter MLU.
        n_sentences = max(2, int(rng.normal(7 - 2.0 * label * c.class_signal, 1.5)))
        # Probability the "object" of a clause is a concrete info unit vs a vague filler.
        p_info = float(np.clip(0.7 - 0.4 * label * c.class_signal, 0.1, 0.95))
        sentences = []
        last_word = None
        for _ in range(n_sentences):
            tokens = [rng.choice(_FUNCTION)]
            # subject: control uses nouns more; impaired leans on pronouns. Gap scaled
            # by class_signal so linguistic separability is tunable (not a fixed 0.7/0.4).
            p_pronoun = 0.4 + 0.3 * label * c.class_signal
            if rng.rand() < p_pronoun:
                tokens.append(rng.choice(_PRONOUNS))
            else:
                tokens.append(rng.choice(_INFO_UNITS))
            tokens.append(rng.choice(_VERBS))
            obj = rng.choice(_INFO_UNITS) if rng.rand() < p_info else rng.choice(_INDEFINITE)
            tokens.append(obj)
            # Repetition: impaired more likely to repeat the previous content word.
            if last_word and rng.rand() < (0.18 * label * c.class_signal):
                tokens.append(last_word)
            last_word = obj
            # Sprinkle fillers per subject tendency.
            tokens = _insert_fillers(tokens, subj_filler, rng)
            sentences.append(" ".join(tokens))
        return ". ".join(sentences) + "."

    def _make_acoustic(self, rng, label: int, age: float, voice: np.ndarray) -> dict[str, float]:
        """8 acoustic features with planted class effects, the per-subject voice
        offset, an age effect on HNR, and noise."""
        c = self.config
        s = c.class_signal
        n = c.noise
        # Sign chosen so impaired = slower, more/longer pauses, breathier voice.
        return {
            "speech_rate": float(3.5 - 0.6 * label * s + 0.15 * voice[0] + rng.normal(0, 0.3 * n)),
            "articulation_rate": float(4.5 - 0.4 * label * s + 0.15 * voice[1] + rng.normal(0, 0.3 * n)),
            "pause_count": float(8 + 4.0 * label * s + 0.5 * voice[2] + rng.normal(0, 1.5 * n)),
            "mean_pause_dur": float(0.4 + 0.20 * label * s + 0.05 * voice[3] + rng.normal(0, 0.08 * n)),
            "phonation_ratio": float(0.70 - 0.10 * label * s + 0.02 * voice[4] + rng.normal(0, 0.05 * n)),
            "jitter": float(0.010 + 0.004 * label * s + 0.001 * voice[5] + rng.normal(0, 0.002 * n)),
            "shimmer": float(0.040 + 0.010 * label * s + 0.003 * voice[6] + rng.normal(0, 0.004 * n)),
            # HNR drifts down with age (the confound) AND with impairment.
            "hnr": float(20 - 0.15 * (age - 70) - 2.0 * label * s + 0.4 * voice[7] + rng.normal(0, 1.0 * n)),
        }


def _insert_fillers(tokens: list[str], rate: float, rng: np.random.RandomState) -> list[str]:
    out: list[str] = []
    for tok in tokens:
        if rng.rand() < rate:
            out.append(rng.choice(_FILLERS))
        out.append(tok)
    return out


def _degrade(transcript: str, rng: np.random.RandomState, wer: float = 0.12) -> str:
    """Crude ASR-degradation stand-in: drop/duplicate some tokens to mimic the
    accuracy hit of real ASR vs manual transcripts (phase0 §6 ASR-degradation test)."""
    words = transcript.split()
    out = []
    for w in words:
        r = rng.rand()
        if r < wer * 0.5:
            continue  # deletion
        out.append(w)
        if r > 1 - wer * 0.5:
            out.append(w)  # insertion/duplication
    return " ".join(out) if out else transcript
