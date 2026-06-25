"""Load versioned constants from the shared source of truth (packages/config).

The detection constants live alongside the scoring constants so the whole system
has one place for tunable numbers (system-architecture §6). This module reads the
JSON directly — no duplication of values in Python.
"""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

# services/analytics/app/config.py -> repo root is three parents up.
_REPO_ROOT = Path(__file__).resolve().parents[3]
_CONFIG_DIR = _REPO_ROOT / "packages" / "config" / "src"


def _load(prefix: str, version: str) -> dict[str, Any]:
    # Files are keyed by major.minor (e.g. 0.1.0 -> <prefix>.v0_1.json), matching
    # the TS config package's naming convention.
    stem = "_".join(version.split(".")[:2])
    path = _CONFIG_DIR / f"{prefix}.v{stem}.json"
    with path.open(encoding="utf-8") as fh:
        return json.load(fh)


@lru_cache(maxsize=None)
def load_detection_config(version: str = "0.1.0") -> dict[str, Any]:
    return _load("detection", version)


@lru_cache(maxsize=None)
def load_scoring_config(version: str = "0.1.0") -> dict[str, Any]:
    """Scoring config — the single source of truth for lr_speech (the §2 fusion LR the
    speech classifier emits) lives here alongside the other statistical constants."""
    return _load("scoring", version)
