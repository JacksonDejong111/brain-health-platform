"""Phase 0 harness tests.

These validate the PIPELINE, not the signal (the data is synthetic). The key
assertions mirror the §6 guards: the loader/extractors run, the harness recovers a
planted signal, and a record-level split demonstrably leaks vs a subject-level one.
"""
from __future__ import annotations

import numpy as np
import pytest

from app.phase0.assemble import build_matrix
from app.phase0.datasource import ADReSSDataSource
from app.phase0.evaluate import ablation, asr_degradation, confound_check, go_no_go, leakage_demo
from app.phase0.linguistic import LINGUISTIC_FEATURES, extract_linguistic
from app.phase0.mockgen import MockConfig, MockDataSource


def _source(**kw) -> MockDataSource:
    cfg = MockConfig(n_subjects=120, utterances_per_subject=2, seed=7, **kw)
    return MockDataSource(cfg)


def test_mock_source_shape_and_balance():
    us = _source().utterances()
    assert len(us) == 240
    subjects = {u.subject_id for u in us}
    assert len(subjects) == 120
    # every utterance of a subject shares that subject's label
    by_subj: dict[str, set[int]] = {}
    for u in us:
        by_subj.setdefault(u.subject_id, set()).add(u.label)
    assert all(len(v) == 1 for v in by_subj.values())
    labels = [next(iter(v)) for v in by_subj.values()]
    assert 0 < sum(labels) < len(labels)  # both classes present


def test_linguistic_extractor_keys_and_range():
    feats = extract_linguistic("the boy is taking a cookie. he um took the thing thing.")
    assert set(feats) == set(LINGUISTIC_FEATURES)
    assert 0.0 <= feats["ling_ttr"] <= 1.0
    assert feats["ling_filler_rate"] > 0       # 'um' present
    assert feats["ling_repetition_rate"] > 0   # 'thing thing'
    assert feats["ling_info_unit_coverage"] > 0  # 'boy', 'cookie'


def test_empty_transcript_is_safe():
    feats = extract_linguistic("")
    assert feats["ling_token_count"] == 0.0
    assert all(v == 0.0 for v in feats.values())


def test_linguistic_features_discriminate_planted_classes():
    """On the planted data, impaired transcripts should show higher pronoun /
    indefinite / filler rates and lower info-unit coverage on average."""
    us = _source().utterances()
    imp = [extract_linguistic(u.transcript) for u in us if u.label == 1]
    ctl = [extract_linguistic(u.transcript) for u in us if u.label == 0]

    def mean(rows, k):
        return float(np.mean([r[k] for r in rows]))

    assert mean(imp, "ling_pronoun_ratio") > mean(ctl, "ling_pronoun_ratio")
    assert mean(imp, "ling_indefinite_rate") > mean(ctl, "ling_indefinite_rate")
    assert mean(imp, "ling_info_unit_coverage") < mean(ctl, "ling_info_unit_coverage")


def test_harness_recovers_planted_signal():
    fm = build_matrix(_source().utterances())
    abl = ablation(fm, n_splits=5)
    # A planted signal should be recoverable well above chance under honest CV.
    assert abl["combined"].auc > 0.75
    # CI is populated and ordered.
    lo, hi = abl["combined"].auc_ci
    assert lo <= abl["combined"].auc <= hi


def test_subject_level_split_prevents_leakage_inflation():
    """§6 guard #1: the per-subject voice offset makes a record-level split leak.
    Subject-level AUC must be no higher than record-level (usually clearly lower)."""
    fm = build_matrix(_source(subject_voice=1.5).utterances())
    res = leakage_demo(fm, n_splits=5)
    assert res["record_level_auc"] >= res["subject_level_auc"]
    assert res["leakage_inflation"] >= 0.0


def test_confound_check_finds_the_planted_age_gap():
    fm = build_matrix(_source().utterances())
    cf = confound_check(fm)
    assert cf["age_gap"] > 0  # impaired planted ~5y older


def test_asr_degradation_runs_and_reports_a_drop():
    res = asr_degradation(_source().utterances(), n_splits=5)
    assert "manual_auc" in res and "asr_auc" in res
    # ASR usually degrades or matches; just assert the arm runs and yields finite numbers.
    assert np.isfinite(res["manual_auc"]) and np.isfinite(res["asr_auc"])


def test_go_no_go_refuses_to_certify_on_mock():
    verdict = go_no_go(0.92, is_mock=True)
    assert verdict["valid_claim"] is False
    assert "MOCK" in verdict["note"]
    real = go_no_go(0.92, is_mock=False)
    assert real["valid_claim"] is True
    assert real["verdict"] == "signal_confirmed"


def test_real_adress_source_is_a_clear_stub():
    with pytest.raises(NotImplementedError):
        ADReSSDataSource(root="/data/adress").utterances()
