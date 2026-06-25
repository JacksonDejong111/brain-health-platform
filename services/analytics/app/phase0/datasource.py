"""Data access for Phase 0 (phase0-signal-validation §2, §8).

A `DataSource` yields `Utterance` records. The mock and real (ADReSS) sources share
this interface, so swapping is a one-line change once the DementiaBank DUA lands.

Note the unit: one *utterance* per record, each tagged with a `subject_id`. A subject
may contribute several utterances. Subject-level splitting (never letting one
speaker land in both train and test) is the single most important guard against
fraudulently inflated accuracy (§6 point 1) — so the split key is `subject_id`, never
the row index.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Protocol


@dataclass
class Utterance:
    subject_id: str
    label: int                      # 1 = cognitively impaired, 0 = healthy control
    age: float                      # years — a confound to check, never a feature
    sex: str                        # 'M' | 'F' — a confound to check
    transcript: str                 # manual (CHAT-derived) transcript text
    asr_transcript: str             # ASR (Whisper) transcript — for the degradation test
    acoustic: dict[str, float] = field(default_factory=dict)  # pre-extracted acoustic features


class DataSource(Protocol):
    def utterances(self) -> list[Utterance]: ...
    def name(self) -> str: ...
    def is_mock(self) -> bool: ...


class ADReSSDataSource:
    """Real ADReSS/ADReSSo loader — DEFERRED until the DementiaBank DUA is granted.

    When unblocked this reads the .wav + .cha files, derives manual transcripts from
    the CHAT files, runs Whisper for the ASR-degradation arm, and extracts acoustic
    features (openSMILE eGeMAPS + parselmouth). It must use the predefined ADReSS
    train/test split and subject-ID-aware folds. Until then it raises, by design.
    """

    def __init__(self, root: str) -> None:
        self.root = root

    def name(self) -> str:
        return "ADReSS"

    def is_mock(self) -> bool:
        return False

    def utterances(self) -> list[Utterance]:
        raise NotImplementedError(
            "ADReSS data requires a DementiaBank/TalkBank data-use agreement "
            "(see phase0-signal-validation §2.2). Use MockDataSource until access "
            "is granted; this loader is the one-line swap-in."
        )
