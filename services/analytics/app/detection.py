"""Within-person decline detection (longitudinal-data-model §5-8).

Pure functions over simple dataclasses — no I/O, no framework. Answers "is this
person declining from their OWN baseline?", which sidesteps the base-rate problem
that a single low score suffers from. A decline is only ever flagged when a
reliable change is confirmed across consecutive valid sessions — never on one bad day.

This module is decision-support, not diagnosis: it recommends clinical evaluation
and never asserts a cause.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from math import sqrt
from typing import Any, Optional


# --------------------------------------------------------------------------- #
# Data shapes (mirror the schema in longitudinal-data-model §3)
# --------------------------------------------------------------------------- #
@dataclass
class TaskResult:
    task: str
    raw_score: float


@dataclass
class Session:
    session_id: str
    sequence_index: int            # 1,2,3... per participant
    phase: str                     # 'burnin' | 'monitoring'
    quality_status: str            # 'valid' | 'discarded' | 'pending'
    elapsed_days: float            # days since the participant's first session (slope x-axis)
    task_results: list[TaskResult]


@dataclass
class Baseline:
    task: str
    mean: float
    sd: float
    n_sessions: int


@dataclass
class DeclineEvent:
    method: str                    # 'rci' | 'slope' | 'both'
    composite_z: float
    routed_tier: int
    confirming_sessions: list[str] = field(default_factory=list)


# --------------------------------------------------------------------------- #
# §5 Baseline establishment (burn-in)
# --------------------------------------------------------------------------- #
def establish_baselines(burnin_sessions: list[Session], config: dict[str, Any]) -> dict[str, Baseline]:
    """Compute a per-task baseline from burn-in sessions.

    Discards session 1 (largest practice-effect distortion, §5 step 2) and any
    invalid session, then per task: mean = mean raw score, sd = max(observed SD,
    SD_FLOOR). The floor stops a falsely tiny SD (from too few sessions) making
    trivial dips look "reliable".
    """
    sd_floor = float(config["SD_FLOOR"])

    # Drop the first-ever session (sequence_index == 1) and non-valid sessions.
    usable = [
        s for s in burnin_sessions
        if s.sequence_index != 1 and s.quality_status == "valid"
    ]

    by_task: dict[str, list[float]] = {}
    for s in usable:
        for tr in s.task_results:
            by_task.setdefault(tr.task, []).append(tr.raw_score)

    baselines: dict[str, Baseline] = {}
    for task, scores in by_task.items():
        if not scores:
            continue
        mean = sum(scores) / len(scores)
        baselines[task] = Baseline(
            task=task,
            mean=mean,
            sd=max(_sample_sd(scores), sd_floor),
            n_sessions=len(scores),
        )
    return baselines


def _sample_sd(values: list[float]) -> float:
    n = len(values)
    if n < 2:
        return 0.0
    mean = sum(values) / n
    var = sum((v - mean) ** 2 for v in values) / (n - 1)
    return sqrt(var)


# --------------------------------------------------------------------------- #
# §7.1 Within-person z-score
# --------------------------------------------------------------------------- #
def within_person_z(raw_score: float, baseline: Baseline) -> float:
    """Negative = below the person's own baseline."""
    return (raw_score - baseline.mean) / baseline.sd


def composite_z(task_zs: dict[str, float], weights: dict[str, float]) -> float:
    num = 0.0
    den = 0.0
    for task, z in task_zs.items():
        w = float(weights.get(task, 1.0))
        num += w * z
        den += w
    return num / den if den else 0.0


# --------------------------------------------------------------------------- #
# §7.2 Reliable Change Index (catches step changes)
# --------------------------------------------------------------------------- #
def reliable_drop(baseline: Baseline, current_score: float, r_task: float, z_crit: float) -> bool:
    """A drop larger than the reliable-change band is a real change, not noise."""
    se_diff = baseline.sd * sqrt(2 * (1 - r_task))
    if se_diff == 0:
        return False
    return (baseline.mean - current_score) > z_crit * se_diff


# --------------------------------------------------------------------------- #
# §6 Practice-effect expectation (subtracted before testing for decline)
# --------------------------------------------------------------------------- #
def residual_practice(sequence_index: int, config: dict[str, Any]) -> float:
    """Expected residual practice gain at a monitoring session, beyond what the
    baseline already absorbed.

    Models a decaying gain (largest 1->2, §6) as cumulative E(k) = sum_{i=2..k}
    gain * decay^(i-2), then subtracts the portion already baked into the baseline
    (sessions 2..BURNIN_N). So a plateauing practice effect isn't read as decline.
    CALIBRATION TODO: replace this closed form with a curve fit on real retest data.
    """
    curve = config["PRACTICE_CURVE"]
    gain = float(curve["gain_1_to_2"])
    decay = float(curve["decay"])
    burnin_n = int(config["BURNIN_N"])

    def cumulative(k: int) -> float:
        return sum(gain * (decay ** (i - 2)) for i in range(2, k + 1)) if k >= 2 else 0.0

    return max(cumulative(sequence_index) - cumulative(burnin_n), 0.0)


# --------------------------------------------------------------------------- #
# §7.3 Slope (catches gradual drift)
# --------------------------------------------------------------------------- #
def _ols(xs: list[float], ys: list[float]) -> tuple[float, float]:
    """Ordinary least squares: returns (slope, standard_error_of_slope)."""
    n = len(xs)
    xm = sum(xs) / n
    ym = sum(ys) / n
    sxx = sum((x - xm) ** 2 for x in xs)
    if sxx == 0:
        return 0.0, float("inf")
    slope = sum((x - xm) * (y - ym) for x, y in zip(xs, ys)) / sxx
    intercept = ym - slope * xm
    resid_ss = sum((y - (intercept + slope * x)) ** 2 for x, y in zip(xs, ys))
    if n <= 2:
        return slope, float("inf")
    se_slope = sqrt((resid_ss / (n - 2)) / sxx)
    return slope, se_slope


def slope_breach(
    points: list[tuple[float, float]],
    expected_aging_slope: float,
    config: dict[str, Any],
) -> bool:
    """Flag if the fitted slope of composite_z over time is significantly more
    negative than the expected aging slope (everyone declines a little; we want
    *faster* than expected). One-sided test at Z_CRIT.
    """
    if len(points) < int(config["MIN_SLOPE_SESSIONS"]):
        return False
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    slope, se = _ols(xs, ys)
    if se in (0.0, float("inf")):
        return False
    return (slope - expected_aging_slope) / se < -float(config["Z_CRIT"])


# --------------------------------------------------------------------------- #
# §7.4 + §8 Evaluation and confirmation
# --------------------------------------------------------------------------- #
def route_from_decline(composite_z_value: float, config: dict[str, Any]) -> int:
    for band in config["decline_tier_thresholds"]:
        if composite_z_value <= float(band["z_at_most"]):
            return int(band["tier"])
    return 1


def evaluate(
    age_band: str,
    baselines: dict[str, Baseline],
    monitoring_sessions: list[Session],
    config: dict[str, Any],
) -> Optional[DeclineEvent]:
    """Walk the monitoring history (§8). A breach (RCI or slope) must persist
    across CONFIRM_CONSECUTIVE consecutive *valid* sessions before a decline_event
    is created. Discarded sessions never enter the statistics and don't break the
    consecutive chain.
    """
    z_crit = float(config["Z_CRIT"])
    r_map = config["r"]
    weights = config["w"]
    min_tasks = int(config["MIN_TASKS_BREACHED"])
    confirm = int(config["CONFIRM_CONSECUTIVE"])
    # Expected aging slope is a per-band CLINICAL reference (audit M16). If this age band has no
    # configured slope we SKIP the slope arm rather than substitute a wrong-signed literal — the RCI
    # arm still runs. Every monitored band must get a calibrated value in detection.v0_1.json before
    # the slope arm covers it (PLACEHOLDER; missing bands = no slope detection, not a guessed slope).
    slope_by_band = config["expected_aging_slope"]
    expected_slope = float(slope_by_band[age_band]) if age_band in slope_by_band else None

    valid = [s for s in monitoring_sessions if s.quality_status == "valid"]
    valid.sort(key=lambda s: s.sequence_index)

    series: list[tuple[float, float]] = []   # (elapsed_days, practice-adjusted composite_z)
    streak: list[tuple[str, str, float]] = []  # (session_id, method, composite_z) of consecutive breaches

    for s in valid:
        task_zs: dict[str, float] = {}
        n_breached = 0
        for tr in s.task_results:
            base = baselines.get(tr.task)
            if base is None:
                continue
            task_zs[tr.task] = within_person_z(tr.raw_score, base)
            # Reliable-change needs a task-specific test-retest reliability r (audit M18). A task with a
            # baseline but no configured r is NOT scored for RCI at a fabricated 0.8 — it still feeds the
            # composite/slope, but can't trip the reliable-change count on a guessed coefficient. Every
            # scored task must get an r in detection.v0_1.json (PLACEHOLDER pending calibration).
            r_task = r_map.get(tr.task)
            if r_task is not None and reliable_drop(base, tr.raw_score, float(r_task), z_crit):
                n_breached += 1

        cz = composite_z(task_zs, weights)
        adjusted = cz - residual_practice(s.sequence_index, config)
        series.append((s.elapsed_days, adjusted))

        rci = n_breached >= min_tasks
        # Skip the slope arm when this band has no calibrated expected slope (M16); RCI still applies.
        slope = slope_breach(series, expected_slope, config) if expected_slope is not None else False

        if rci or slope:
            method = "both" if (rci and slope) else ("rci" if rci else "slope")
            streak.append((s.session_id, method, cz))
            if len(streak) >= confirm:
                methods = {m for _, m, _ in streak}
                event_method = "both" if methods == {"rci", "slope"} or "both" in methods else methods.pop()
                worst_z = min(z for _, _, z in streak)
                return DeclineEvent(
                    method=event_method,
                    composite_z=worst_z,
                    routed_tier=route_from_decline(worst_z, config),
                    confirming_sessions=[sid for sid, _, _ in streak],
                )
        else:
            streak = []  # a valid non-breach resets the confirmation chain

    return None
