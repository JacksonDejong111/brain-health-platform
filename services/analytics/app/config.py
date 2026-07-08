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

def _find_repo_root() -> Path:
    """Find the repo root (the dir containing packages/config/src) by walking UP from this file.
    Robust to layout: in the monorepo it's a few parents up; in the transcription-only Docker image
    (which ships just `app/`, not packages/config) it won't be found -> we fall back to the filesystem
    root so IMPORT never crashes. The lazy loaders below only fail if actually CALLED, and the
    /transcribe endpoint never calls them."""
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "packages" / "config" / "src").is_dir():
            return parent
    return here.parents[-1]


_REPO_ROOT = _find_repo_root()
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
