"""Linguistic feature extraction from a transcript (phase0-signal-validation §5).

Dependency-light on purpose (regex + collections, no spaCy/NLTK) so it runs anywhere
and stays fast. These are REAL features computed from the text — the same code runs
on mock transcripts now and on CHAT/ASR transcripts later. The production version
(§5 tooling) adds POS-based ratios, dependency-parse complexity, CPIDR idea density,
embedding-based coherence, and LM perplexity; the feature *keys* here are the stable core.

Reduced informativeness, pronoun over-reliance, vague-term substitution, and
disfluency are the hallmark impaired-speech markers this captures.
"""
from __future__ import annotations

import re
from collections import Counter

# Closed word lists (lowercase). A production POS tagger would generalize these.
_PRONOUNS = {"he", "she", "it", "they", "them", "this", "that", "him", "her"}
_INDEFINITE = {"thing", "things", "stuff", "something", "someone", "somewhere", "anything"}
_FILLERS = {"um", "uh", "er", "erm", "uhh"}
# Cookie-Theft information units (content words). Coverage of these = informativeness.
_INFO_UNITS = {
    "boy", "girl", "cookie", "cookies", "jar", "stool", "mother", "woman", "dishes",
    "sink", "water", "kitchen", "window", "curtain", "plate", "plates", "falling", "overflow",
}

_WORD_RE = re.compile(r"[a-zA-Z']+")

LINGUISTIC_FEATURES = [
    "ling_token_count",
    "ling_ttr",
    "ling_mattr",
    "ling_pronoun_ratio",
    "ling_indefinite_rate",
    "ling_filler_rate",
    "ling_repetition_rate",
    "ling_mean_utterance_len",
    "ling_info_unit_coverage",
    "ling_info_units_per_token",
]


def extract_linguistic(transcript: str) -> dict[str, float]:
    tokens = [t.lower() for t in _WORD_RE.findall(transcript)]
    n = len(tokens)
    if n == 0:
        return {k: 0.0 for k in LINGUISTIC_FEATURES}

    counts = Counter(tokens)
    types = len(counts)

    utterances = [u for u in re.split(r"[.!?]+", transcript) if u.strip()]
    utter_lens = [len(_WORD_RE.findall(u)) for u in utterances] or [n]

    info_present = {w for w in tokens if w in _INFO_UNITS}

    return {
        "ling_token_count": float(n),
        "ling_ttr": types / n,
        "ling_mattr": _moving_average_ttr(tokens, window=20),
        "ling_pronoun_ratio": sum(counts[w] for w in _PRONOUNS) / n,
        "ling_indefinite_rate": sum(counts[w] for w in _INDEFINITE) / n,
        "ling_filler_rate": sum(counts[w] for w in _FILLERS) / n,
        "ling_repetition_rate": _adjacent_repetition_rate(tokens),
        "ling_mean_utterance_len": sum(utter_lens) / len(utter_lens),
        "ling_info_unit_coverage": len(info_present) / len(_INFO_UNITS),
        "ling_info_units_per_token": sum(counts[w] for w in _INFO_UNITS) / n,
    }


def _moving_average_ttr(tokens: list[str], window: int) -> float:
    """Length-robust TTR: mean unique/total over sliding windows (Covington's MATTR)."""
    if len(tokens) <= window:
        return len(set(tokens)) / len(tokens)
    ratios = []
    for i in range(len(tokens) - window + 1):
        chunk = tokens[i : i + window]
        ratios.append(len(set(chunk)) / window)
    return sum(ratios) / len(ratios)


def _adjacent_repetition_rate(tokens: list[str]) -> float:
    if len(tokens) < 2:
        return 0.0
    repeats = sum(1 for a, b in zip(tokens, tokens[1:]) if a == b)
    return repeats / (len(tokens) - 1)
