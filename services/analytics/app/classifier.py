"""Speech classifiers (§3). The CLASSIFIER is the part that needs labeled training data;
until we have it (DementiaBank/ADReSS access + a conversational-condition validation set),
these are TRANSPARENT, RULE-BASED PLACEHOLDERS. They never assert accuracy (`validated =
False`) and the engine down-weights whatever they emit.

They share one interface (`SpeechClassifier`) so a trained, validated model can drop in
without touching the analysis or the §2 fusion plumbing — `analyze_speech` depends only on
this protocol, not on any specific implementation.

A "speech signal" here can draw on two feature families:
  - linguistic — computed from the transcript today (phase0.linguistic, real features),
  - acoustic   — supplied as a pre-extracted feature dict (the audio -> features step,
                 openSMILE/parselmouth/librosa, is the documented deferred swap-in;
                 see phase0.acoustic.extract_acoustic_from_audio).
Both fold into ONE down-weighted speech signal (one modality -> one §2 fusion LR).
"""
from __future__ import annotations

from typing import Protocol, runtime_checkable

from .phase0.acoustic import ACOUSTIC_FEATURES


@runtime_checkable
class SpeechClassifier(Protocol):
    """Returns an impaired-likeness index (higher = more impaired-like). A trained model
    implements the same shape; `validated` flips to True only once it is validated on the
    conversational condition."""

    validated: bool

    def score(self, features: dict[str, float]) -> float: ...


# PLACEHOLDER reference midpoints + direction for the acoustic features. NOT calibrated —
# pending real data. `direction` is +1 when a HIGHER value is more impaired-like, -1 when a
# LOWER value is (word-finding difficulty -> slower speech, more/longer pauses, less
# phonation, more jitter/shimmer, lower harmonics-to-noise ratio).
_ACOUSTIC_REF: dict[str, float] = {
    "speech_rate": 3.5,
    "articulation_rate": 4.5,
    "pause_count": 5.0,
    "mean_pause_dur": 0.5,
    "phonation_ratio": 0.6,
    "jitter": 0.02,
    "shimmer": 0.06,
    "hnr": 15.0,
}
_ACOUSTIC_DIR: dict[str, int] = {
    "speech_rate": -1,
    "articulation_rate": -1,
    "pause_count": +1,
    "mean_pause_dur": +1,
    "phonation_ratio": -1,
    "jitter": +1,
    "shimmer": +1,
    "hnr": -1,
}

# How much the acoustic sub-index moves the combined index relative to linguistic. Kept
# modest (acoustic is the less-validated arm here); PLACEHOLDER pending calibration.
_ACOUSTIC_WEIGHT = 0.5


def linguistic_index(features: dict[str, float]) -> float:
    """The crude impaired-speech index: over-reliance on pronouns/indefinite terms, with
    fewer information units (lower coverage). Unchanged from the original placeholder."""
    return (
        features.get("ling_pronoun_ratio", 0.0)
        + features.get("ling_indefinite_rate", 0.0)
        - features.get("ling_info_unit_coverage", 0.0)
    )


def acoustic_index(features: dict[str, float]) -> float:
    """Signed, scale-relative mean over the acoustic features present. 0.0 when none are
    present (so a transcript-only sample is unaffected)."""
    contribs: list[float] = []
    for key in ACOUSTIC_FEATURES:
        if key not in features:
            continue
        ref = _ACOUSTIC_REF[key]
        if ref == 0:
            continue
        # Relative deviation from the reference midpoint, signed by impaired-direction.
        contribs.append(_ACOUSTIC_DIR[key] * (float(features[key]) - ref) / ref)
    if not contribs:
        return 0.0
    return sum(contribs) / len(contribs)


class PlaceholderSpeechClassifier:
    """Transparent rule-based stand-in. Combines the linguistic index with the acoustic
    sub-index when acoustic features are present. NEVER validated."""

    validated = False

    def score(self, features: dict[str, float]) -> float:
        idx = linguistic_index(features)
        ac = acoustic_index(features)
        if ac != 0.0:
            idx += _ACOUSTIC_WEIGHT * ac
        return idx


def has_acoustic_features(features: dict[str, float]) -> bool:
    return any(k in features for k in ACOUSTIC_FEATURES)
