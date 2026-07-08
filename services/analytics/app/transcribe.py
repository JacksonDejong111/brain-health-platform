"""Self-hosted speech-to-text for cross-browser voice input (Priority 1).

Runs faster-whisper IN-HOUSE so patient voice never leaves the platform's own
infrastructure — the confidentiality-first alternative to a third-party STT API. It's
the transcription fallback for browsers whose Web Speech API doesn't work (Edge,
Firefox) or is flaky; the transcript feeds the SAME deterministic scorer as typed
text, so speech-to-text is only an INPUT method here, never a decision-maker.

The model is loaded lazily (first request) and cached; CPU int8 is fine for the short
recall / fluency clips. faster-whisper decodes the browser's webm/opus through its
bundled PyAV, so no separate system ffmpeg is required.
"""
from __future__ import annotations

import io
import os
import threading

_model = None
_lock = threading.Lock()

# The screening languages; anything else -> let Whisper auto-detect.
_LANGS = {"en", "es", "fr", "de"}


def _get_model():
    """Lazily construct + cache the Whisper model. Imported lazily so the service still
    starts (health, detection) even if faster-whisper isn't installed."""
    global _model
    if _model is None:
        with _lock:
            if _model is None:
                from faster_whisper import WhisperModel

                size = os.environ.get("WHISPER_MODEL", "base")
                device = os.environ.get("WHISPER_DEVICE", "cpu")
                compute = os.environ.get("WHISPER_COMPUTE", "int8")
                _model = WhisperModel(size, device=device, compute_type=compute)
    return _model


def transcribe_audio(data: bytes, language: str | None = None) -> str:
    """Transcribe a short audio clip (webm/opus/m4a/wav bytes) to text. Returns "" on empty
    input. Raises if faster-whisper isn't installed or decoding fails — the caller treats
    transcription as best-effort and falls back to typing."""
    if not data:
        return ""
    model = _get_model()
    lang = language if language in _LANGS else None
    segments, _info = model.transcribe(
        io.BytesIO(data),
        language=lang,
        beam_size=1,  # greedy — fast, and plenty for short clinical clips (words / animal names)
        vad_filter=False,
    )
    return " ".join(seg.text.strip() for seg in segments).strip()
