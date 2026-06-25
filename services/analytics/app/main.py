"""Analytics service (system-architecture §3, §4.2).

The asynchronous side of the system: baseline establishment and within-person
decline detection. In production these run as queued workers off the request path
(feature extraction can take seconds; detection is a periodic batch job). This
FastAPI surface exposes the detection logic synchronously for the API/worker to
call; wrapping it in the job queue (pg-boss) is a later step.
"""
from __future__ import annotations

from fastapi import FastAPI

from pydantic import BaseModel

from . import detection, speech
from .config import load_detection_config
from .models import (
    BaselineRequest,
    BaselineResponse,
    BaselineModel,
    DeclineEventModel,
    EvaluateRequest,
    EvaluateResponse,
)

app = FastAPI(title="dementia-prototype analytics", version="0.1.0")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


class SpeechRequest(BaseModel):
    transcript: str
    consented: bool = False
    # Optional pre-extracted acoustic features (the audio -> features step is the deferred
    # swap-in). When present, they fold into the same single speech signal.
    acoustic_features: dict[str, float] | None = None


class SpeechResponse(BaseModel):
    quality_status: str
    quality_reason: str | None = None
    speech_positive: bool | None = None
    lr_speech: float | None = None
    acoustic: bool = False
    validated: bool = False


@app.post("/speech/analyze", response_model=SpeechResponse)
def analyze_speech(req: SpeechRequest) -> SpeechResponse:
    """§3 consent-gated passive-speech analysis over the conversation transcript (and
    optional acoustic features). Returns LR_speech for the §2 fusion (down-weighted,
    unvalidated)."""
    result = speech.analyze_speech(
        req.transcript, consented=req.consented, acoustic_features=req.acoustic_features
    )
    return SpeechResponse(
        quality_status=result["quality_status"],
        quality_reason=result.get("quality_reason"),
        speech_positive=result.get("speech_positive"),
        lr_speech=result.get("lr_speech"),
        acoustic=result.get("acoustic", False),
        validated=result.get("validated", False),
    )


@app.post("/baseline", response_model=BaselineResponse)
def establish_baseline(req: BaselineRequest) -> BaselineResponse:
    config = load_detection_config()
    baselines = detection.establish_baselines([s.to_dc() for s in req.burnin_sessions], config)
    return BaselineResponse(baselines=[BaselineModel.from_dc(b) for b in baselines.values()])


@app.post("/evaluate", response_model=EvaluateResponse)
def evaluate(req: EvaluateRequest) -> EvaluateResponse:
    config = load_detection_config()
    baselines = {b.task: b.to_dc() for b in req.baselines}
    event = detection.evaluate(
        age_band=req.age_band,
        baselines=baselines,
        monitoring_sessions=[s.to_dc() for s in req.monitoring_sessions],
        config=config,
    )
    if event is None:
        return EvaluateResponse(decline_event=None)
    return EvaluateResponse(
        decline_event=DeclineEventModel(
            method=event.method,
            composite_z=event.composite_z,
            routed_tier=event.routed_tier,
            confirming_sessions=event.confirming_sessions,
        )
    )
