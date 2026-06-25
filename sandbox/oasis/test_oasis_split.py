"""Correctness guard for the OASIS sandbox: the train/test split must NEVER put the same subject in
both sides. The longitudinal file has multiple visits per subject, so a naive row-level split would
leak a subject across the boundary and inflate every metric. This is the single most important test.

Run:  services/analytics/.venv/Scripts/python.exe -m pytest sandbox/oasis/test_oasis_split.py -q
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from oasis_fusion_sandbox import load_and_merge, subject_level_split  # noqa: E402


def test_zero_subject_overlap():
    df = load_and_merge()
    train, test = subject_level_split(df)
    overlap = set(train["subject_id"]) & set(test["subject_id"])
    assert overlap == set(), f"subject leak: {overlap}"


def test_split_covers_all_rows_and_subjects():
    df = load_and_merge()
    train, test = subject_level_split(df)
    # Partition is exhaustive and disjoint at the row level.
    assert len(train) + len(test) == len(df)
    assert train["subject_id"].nunique() + test["subject_id"].nunique() == df["subject_id"].nunique()
    # Both sides are non-empty and carry both classes (otherwise AUC is undefined).
    assert len(train) > 0 and len(test) > 0
    assert train["label"].nunique() == 2 and test["label"].nunique() == 2
