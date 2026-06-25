"""Assemble the per-utterance feature matrix (phase0-signal-validation §8 features.py).

Combines the acoustic and linguistic streams into one matrix, keeping a `groups`
array (subject_id per row) for subject-level splitting and a `feature_groups` map
(which columns are acoustic vs linguistic) for the ablation.
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .acoustic import ACOUSTIC_FEATURES, extract_acoustic_from_features
from .datasource import Utterance
from .linguistic import LINGUISTIC_FEATURES, extract_linguistic


@dataclass
class FeatureMatrix:
    X: np.ndarray                      # (n_utterances, n_features)
    y: np.ndarray                      # (n_utterances,) labels
    groups: np.ndarray                 # (n_utterances,) subject_id per row
    age: np.ndarray                    # (n_utterances,) for the confound check
    feature_names: list[str]
    feature_groups: dict[str, list[int]]  # 'acoustic' | 'linguistic' -> column indices

    def columns_for(self, *groups: str) -> list[int]:
        cols: list[int] = []
        for g in groups:
            cols.extend(self.feature_groups[g])
        return sorted(cols)


def build_matrix(utterances: list[Utterance], use_asr: bool = False) -> FeatureMatrix:
    """use_asr=True extracts the linguistic stream from the ASR transcript instead
    of the manual one — the ASR-degradation arm (§6)."""
    feature_names = list(ACOUSTIC_FEATURES) + list(LINGUISTIC_FEATURES)
    acoustic_cols = list(range(len(ACOUSTIC_FEATURES)))
    linguistic_cols = list(range(len(ACOUSTIC_FEATURES), len(feature_names)))

    rows, y, groups, age = [], [], [], []
    for u in utterances:
        ac = extract_acoustic_from_features(u.acoustic)
        text = u.asr_transcript if use_asr else u.transcript
        ling = extract_linguistic(text)
        rows.append([ac[k] for k in ACOUSTIC_FEATURES] + [ling[k] for k in LINGUISTIC_FEATURES])
        y.append(u.label)
        groups.append(u.subject_id)
        age.append(u.age)

    return FeatureMatrix(
        X=np.asarray(rows, dtype=float),
        y=np.asarray(y, dtype=int),
        groups=np.asarray(groups, dtype=object),
        age=np.asarray(age, dtype=float),
        feature_names=feature_names,
        feature_groups={"acoustic": acoustic_cols, "linguistic": linguistic_cols},
    )
