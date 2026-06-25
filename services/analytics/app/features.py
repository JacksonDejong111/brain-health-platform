"""Feature extraction — production seam onto the Phase 0 extractors.

This is the production home of the speech feature pipeline and the literal
continuation of the Phase 0 prototype (phase0-signal-validation §8: the
acoustic.py + linguistic.py extractors become this).

Status by stream:
  - LINGUISTIC: live. Delegates to app.phase0.linguistic — the same code Phase 0
    validates runs here on a (manual or ASR) transcript. No data dependency.
  - ACOUSTIC: deferred. Needs audio + the openSMILE/parselmouth/librosa stack and,
    for any accuracy claim, the DementiaBank/ADReSS validation. See
    app.phase0.acoustic.extract_acoustic_from_audio.

The full audio capture path stays unimplemented until Phase 0 clears the §1
go/no-go bar (combined subject-level AUC >= 0.80, leakage-free) ON REAL DATA.
"""
from __future__ import annotations

from typing import Any

from .phase0.linguistic import extract_linguistic


def extract_linguistic_features(transcript: str) -> dict[str, float]:
    """Live linguistic feature extraction from a transcript (manual or ASR)."""
    return extract_linguistic(transcript)


def extract_features(_capture: Any) -> dict[str, float]:
    """Full capture -> features (acoustic + linguistic + a detection raw_score).

    Deferred: the acoustic stream needs audio and the validated extractor stack,
    and a product accuracy claim needs Phase 0 to pass on real ADReSS data first.
    Use extract_linguistic_features() for the transcript-only path that is live today.
    """
    raise NotImplementedError(
        "Full audio feature extraction is deferred until Phase 0 validates the signal "
        "on DementiaBank/ADReSS (see phase0-signal-validation.md). The linguistic stream "
        "is available now via extract_linguistic_features()."
    )
