"""Passive conversational-speech analysis (Spec Amendments v3 §3).

The chatbot conversation is itself a language sample. With explicit consent, run the
Phase 0 LINGUISTIC extractor over the transcript and (optionally) fold in pre-extracted
ACOUSTIC features to produce:
  - LR_speech  -> feeds the §2 independent-signal fusion (down-weighted until validated),
  - features   -> persisted for the §4 within-person longitudinal speech stream.

What is and isn't built (deliberate):
  - Linguistic features are computed here from the transcript (real features).
  - Acoustic features are accepted as a pre-extracted dict; the audio -> features step
    (openSMILE/parselmouth/librosa + VAD) is the documented swap-in and needs audio capture
    + its own conversational-condition validation (phase0.acoustic.extract_acoustic_from_audio).
  - The CLASSIFIER (the part that needs labeled training data) is a TRANSPARENT PLACEHOLDER
    (see classifier.py), so LR_speech is down-weighted, consent-gated, and validated=False.
    Do not trust it for any decision until validated. A trained model drops in via the
    `SpeechClassifier` protocol with no change here.
"""
from __future__ import annotations

from typing import Any

from .classifier import PlaceholderSpeechClassifier, SpeechClassifier, has_acoustic_features
from .config import load_scoring_config
from .phase0.linguistic import extract_linguistic

# Quality gate: too-short samples don't enter the statistics (§4 "quality-gate aggressively").
MIN_TOKENS = 20
# PLACEHOLDER decision threshold on a crude impaired-speech index. NOT calibrated.
_PLACEHOLDER_THRESHOLD = 0.12

_DEFAULT_CLASSIFIER = PlaceholderSpeechClassifier()


def analyze_speech(
    transcript: str,
    *,
    consented: bool,
    acoustic_features: dict[str, float] | None = None,
    classifier: SpeechClassifier | None = None,
    scoring_config: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Returns the speech signal for one consented sample. Refuses if not consented.

    `acoustic_features` is an optional pre-extracted acoustic dict (see phase0.acoustic);
    when present it folds into the same single speech signal (one modality -> one fusion LR).
    `classifier` lets a validated model be injected; defaults to the placeholder.
    """
    if not consented:
        return {"quality_status": "refused", "quality_reason": "no_consent"}

    config = scoring_config or load_scoring_config()
    clf = classifier or _DEFAULT_CLASSIFIER

    features: dict[str, float] = dict(extract_linguistic(transcript))
    n_tokens = features["ling_token_count"]
    if n_tokens < MIN_TOKENS:
        return {"quality_status": "discarded", "quality_reason": "too_short", "features": features}

    used_acoustic = bool(acoustic_features) and has_acoustic_features(acoustic_features)
    if acoustic_features:
        features.update({k: float(v) for k, v in acoustic_features.items()})

    index = clf.score(features)
    speech_positive = index > _PLACEHOLDER_THRESHOLD
    lr_speech = config["fusion"]["lr_speech"]["pos" if speech_positive else "neg"]

    return {
        "quality_status": "valid",
        "speech_positive": speech_positive,
        "lr_speech": lr_speech,
        "index": index,
        "acoustic": used_acoustic,
        "features": features,
        # never assert accuracy until validated on the conversational condition;
        # honour the injected classifier's own flag (a trained model may set it True).
        "validated": bool(getattr(clf, "validated", False)),
    }
