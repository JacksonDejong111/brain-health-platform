"""Pydantic request/response models for the analytics API.

These are the wire contract; they convert to the plain dataclasses in detection.py
(which stays framework-free and unit-testable on its own).
"""
from __future__ import annotations

from pydantic import BaseModel, Field

from . import detection


class TaskResultIn(BaseModel):
    task: str
    raw_score: float


class SessionIn(BaseModel):
    session_id: str
    sequence_index: int
    phase: str = "monitoring"
    quality_status: str = "valid"
    elapsed_days: float = 0.0
    task_results: list[TaskResultIn] = Field(default_factory=list)

    def to_dc(self) -> detection.Session:
        return detection.Session(
            session_id=self.session_id,
            sequence_index=self.sequence_index,
            phase=self.phase,
            quality_status=self.quality_status,
            elapsed_days=self.elapsed_days,
            task_results=[detection.TaskResult(task=t.task, raw_score=t.raw_score) for t in self.task_results],
        )


class BaselineModel(BaseModel):
    task: str
    mean: float
    sd: float
    n_sessions: int

    def to_dc(self) -> detection.Baseline:
        return detection.Baseline(task=self.task, mean=self.mean, sd=self.sd, n_sessions=self.n_sessions)

    @classmethod
    def from_dc(cls, b: detection.Baseline) -> "BaselineModel":
        return cls(task=b.task, mean=b.mean, sd=b.sd, n_sessions=b.n_sessions)


class BaselineRequest(BaseModel):
    burnin_sessions: list[SessionIn]


class BaselineResponse(BaseModel):
    baselines: list[BaselineModel]


class EvaluateRequest(BaseModel):
    age_band: str
    baselines: list[BaselineModel]
    monitoring_sessions: list[SessionIn]


class DeclineEventModel(BaseModel):
    method: str
    composite_z: float
    routed_tier: int
    confirming_sessions: list[str]


class EvaluateResponse(BaseModel):
    decline_event: DeclineEventModel | None
