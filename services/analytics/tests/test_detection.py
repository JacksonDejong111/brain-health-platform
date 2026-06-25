"""Tests for the decline-detection engine (longitudinal-data-model §5-8).

These encode the safety guarantees: a wrong baseline poisons everything, a single
bad day must never alert, and practice gains must not mask decline.
"""
from __future__ import annotations

import pytest

from app import detection
from app.config import load_detection_config

CONFIG = load_detection_config()


def task(name: str, score: float) -> detection.TaskResult:
    return detection.TaskResult(task=name, raw_score=score)


def session(idx: int, score: float, *, phase="monitoring", quality="valid", task_name="delayed_recall", elapsed=None) -> detection.Session:
    return detection.Session(
        session_id=f"s{idx}",
        sequence_index=idx,
        phase=phase,
        quality_status=quality,
        elapsed_days=float(idx * 30 if elapsed is None else elapsed),
        task_results=[task(task_name, score)],
    )


# --------------------------------------------------------------------------- #
# §5 Baseline
# --------------------------------------------------------------------------- #
def test_baseline_discards_session_one():
    burnin = [
        session(1, 2.0, phase="burnin"),   # practice ramp — must be excluded
        session(2, 10.0, phase="burnin"),
        session(3, 10.0, phase="burnin"),
    ]
    baselines = detection.establish_baselines(burnin, CONFIG)
    # Mean reflects sessions 2 & 3 only (10.0), not the depressed session 1.
    assert baselines["delayed_recall"].mean == pytest.approx(10.0)


def test_baseline_sd_floor_applied():
    burnin = [
        session(1, 9.0, phase="burnin"),
        session(2, 10.0, phase="burnin"),
        session(3, 10.0, phase="burnin"),   # identical -> observed SD 0
    ]
    baselines = detection.establish_baselines(burnin, CONFIG)
    assert baselines["delayed_recall"].sd == CONFIG["SD_FLOOR"]


def test_baseline_excludes_discarded_sessions():
    burnin = [
        session(1, 5.0, phase="burnin"),
        session(2, 10.0, phase="burnin"),
        session(3, 1.0, phase="burnin", quality="discarded"),  # excluded
        session(4, 10.0, phase="burnin"),
    ]
    baselines = detection.establish_baselines(burnin, CONFIG)
    assert baselines["delayed_recall"].mean == pytest.approx(10.0)


# --------------------------------------------------------------------------- #
# §7.2 RCI band
# --------------------------------------------------------------------------- #
def test_reliable_drop_inside_band_is_noise():
    base = detection.Baseline("delayed_recall", mean=10.0, sd=2.0, n_sessions=2)
    # SE_diff = 2 * sqrt(2*(1-0.78)) ~= 1.327; band = 1.645 * 1.327 ~= 2.18
    assert detection.reliable_drop(base, current_score=8.5, r_task=0.78, z_crit=1.645) is False


def test_reliable_drop_beyond_band_is_change():
    base = detection.Baseline("delayed_recall", mean=10.0, sd=2.0, n_sessions=2)
    assert detection.reliable_drop(base, current_score=7.0, r_task=0.78, z_crit=1.645) is True


# --------------------------------------------------------------------------- #
# §7.4 Confirmation rule — the false-positive guard
# --------------------------------------------------------------------------- #
BASELINE = {"delayed_recall": detection.Baseline("delayed_recall", mean=10.0, sd=2.0, n_sessions=2)}


def test_single_breach_never_alerts():
    sessions = [
        session(4, 3.0),    # a big drop, but only one session
        session(5, 10.0),   # back to baseline
    ]
    assert detection.evaluate("75-79", BASELINE, sessions, CONFIG) is None


def test_two_consecutive_breaches_confirm():
    sessions = [
        session(4, 3.0),
        session(5, 3.0),    # second consecutive breach -> confirmed
    ]
    event = detection.evaluate("75-79", BASELINE, sessions, CONFIG)
    assert event is not None
    assert event.method in ("rci", "both")
    assert event.confirming_sessions == ["s4", "s5"]
    assert event.routed_tier >= 1


def test_non_consecutive_breaches_do_not_confirm():
    sessions = [
        session(4, 3.0),    # breach
        session(5, 10.0),   # valid non-breach resets the chain
        session(6, 3.0),    # breach again, but streak restarted
    ]
    assert detection.evaluate("75-79", BASELINE, sessions, CONFIG) is None


def test_discarded_session_does_not_break_the_chain():
    sessions = [
        session(4, 3.0),                       # breach
        session(5, 99.0, quality="discarded"), # excluded entirely
        session(6, 3.0),                       # consecutive valid breach -> confirms
    ]
    event = detection.evaluate("75-79", BASELINE, sessions, CONFIG)
    assert event is not None
    assert event.confirming_sessions == ["s4", "s6"]


# --------------------------------------------------------------------------- #
# §6 Practice-effect handling
# --------------------------------------------------------------------------- #
def test_residual_practice_zero_at_burnin_and_monotonic():
    burnin_n = CONFIG["BURNIN_N"]
    assert detection.residual_practice(burnin_n, CONFIG) == pytest.approx(0.0)
    # Strictly increases past burn-in as residual gain accrues (then plateaus).
    assert detection.residual_practice(burnin_n + 2, CONFIG) > detection.residual_practice(burnin_n + 1, CONFIG)


def test_route_from_decline_maps_magnitude_to_tier():
    assert detection.route_from_decline(-2.5, CONFIG) == 3
    assert detection.route_from_decline(-1.7, CONFIG) == 2
    assert detection.route_from_decline(-0.5, CONFIG) == 1
