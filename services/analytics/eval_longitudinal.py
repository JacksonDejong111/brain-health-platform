"""Longitudinal decline-detection evaluation — DESIGN VERIFICATION + FACE VALIDITY ONLY.

Drives synthetic monitoring histories through the REAL within-person detector
(app.detection — the same code the production worker calls) and reports true/false
flag rates, detection latency, and the effect of the CONFIRM_CONSECUTIVE rule.

This is NOT clinical validation: the "decliners" and "stable" people are simulated, not
diagnosed. It demonstrates that the detector (a) flags people who genuinely fall from their
OWN baseline, (b) rarely flags stable people, and (c) that requiring a breach to persist across
consecutive sessions materially cuts false alarms. Real performance requires labeled outcomes.

Run from services/analytics:  python eval_longitudinal.py
"""
from __future__ import annotations

import copy
import json
import random
from pathlib import Path
from typing import Any

from app import detection
from app.config import load_detection_config

# Output where the demo report page can fetch it (served at /demo/longitudinal.json).
OUT = Path(__file__).resolve().parents[2] / "apps" / "demo" / "public" / "longitudinal.json"

AGE_BAND = "70-74"
N_PER_GROUP = 2000
BURNIN_SESSIONS = 4      # sequence 1..4; establish_baselines drops #1 -> 3 usable
MONITORING_SESSIONS = 8  # sequence 5..12, monthly
NOISE_SD = 0.7
TASKS = ("delayed_recall", "clock_draw")
BASELINE = {"delayed_recall": 8.0, "clock_draw": 4.2}


def _clamp(x: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, x))


def make_person(rng: random.Random, *, declining: bool) -> list[detection.Session]:
    """One participant's full session history (burn-in + monitoring)."""
    base = {
        "delayed_recall": _clamp(rng.gauss(BASELINE["delayed_recall"], 0.6), 4.0, 10.0),
        "clock_draw": _clamp(rng.gauss(BASELINE["clock_draw"], 0.4), 2.5, 5.0),
    }
    # Per-month decline (only for decliners); varied so sensitivity isn't trivially 100%.
    drop = {
        "delayed_recall": rng.uniform(0.25, 0.7) if declining else 0.0,
        "clock_draw": 0.0,
    }
    drop["clock_draw"] = drop["delayed_recall"] * 0.4

    sessions: list[detection.Session] = []
    # Burn-in: at baseline, no decline yet.
    for idx in range(1, BURNIN_SESSIONS + 1):
        sessions.append(
            detection.Session(
                session_id=f"b{idx}",
                sequence_index=idx,
                phase="burnin",
                quality_status="valid",
                elapsed_days=float(idx * 30),
                task_results=[
                    detection.TaskResult(t, _clamp(rng.gauss(base[t], NOISE_SD), 0.0, 10.0)) for t in TASKS
                ],
            )
        )
    # Monitoring: decline accrues from the first monitoring month onward.
    for m in range(1, MONITORING_SESSIONS + 1):
        idx = BURNIN_SESSIONS + m
        sessions.append(
            detection.Session(
                session_id=f"m{m}",
                sequence_index=idx,
                phase="monitoring",
                quality_status="valid",
                elapsed_days=float(idx * 30),
                task_results=[
                    detection.TaskResult(
                        t, _clamp(rng.gauss(base[t] - drop[t] * m, NOISE_SD), 0.0, 10.0)
                    )
                    for t in TASKS
                ],
            )
        )
    return sessions


def evaluate_group(rng: random.Random, config: dict[str, Any], *, declining: bool) -> dict[str, Any]:
    flagged = 0
    latencies: list[int] = []
    methods: dict[str, int] = {}
    for _ in range(N_PER_GROUP):
        sessions = make_person(rng, declining=declining)
        burnin = [s for s in sessions if s.phase == "burnin"]
        monitoring = [s for s in sessions if s.phase == "monitoring"]
        baselines = detection.establish_baselines(burnin, config)
        event = detection.evaluate(AGE_BAND, baselines, monitoring, config)
        if event is not None:
            flagged += 1
            methods[event.method] = methods.get(event.method, 0) + 1
            # Latency = monitoring-session number of the LAST confirming session (when the flag fires).
            last = event.confirming_sessions[-1]  # e.g. "m4"
            if last.startswith("m"):
                latencies.append(int(last[1:]))
    return {
        "n": N_PER_GROUP,
        "flagged": flagged,
        "flag_rate": round(flagged / N_PER_GROUP, 4),
        "mean_latency_sessions": round(sum(latencies) / len(latencies), 2) if latencies else None,
        "methods": methods,
    }


def main() -> None:
    base_config = load_detection_config()

    # Real rule (CONFIRM_CONSECUTIVE = 2, from config).
    rng = random.Random(20260625)
    decliners = evaluate_group(rng, base_config, declining=True)
    stable = evaluate_group(rng, base_config, declining=False)

    # Counterfactual: relax to a single breach (no confirmation) — shows the false-alarm cost.
    relaxed = copy.deepcopy(base_config)
    relaxed["CONFIRM_CONSECUTIVE"] = 1
    rng2 = random.Random(20260625)
    decliners_relaxed = evaluate_group(rng2, relaxed, declining=True)
    stable_relaxed = evaluate_group(rng2, relaxed, declining=False)

    report = {
        "disclaimer": (
            "DESIGN VERIFICATION + FACE VALIDITY ONLY — not clinical validation. Decliners and stable "
            "people are simulated. Shows the within-person detector flags genuine fallers, seldom flags "
            "stable people, and that the consecutive-session confirmation rule cuts false alarms."
        ),
        "configVersion": base_config.get("version"),
        "ageBand": AGE_BAND,
        "design": {
            "perGroup": N_PER_GROUP,
            "burninSessions": BURNIN_SESSIONS,
            "monitoringSessions": MONITORING_SESSIONS,
            "noiseSd": NOISE_SD,
            "confirmConsecutive": base_config["CONFIRM_CONSECUTIVE"],
        },
        "ruleConfirmTwo": {
            "decliners": decliners,
            "stable": stable,
            "detectionRate": decliners["flag_rate"],
            "falseAlarmRate": stable["flag_rate"],
        },
        "ruleConfirmOne": {
            "decliners": decliners_relaxed,
            "stable": stable_relaxed,
            "detectionRate": decliners_relaxed["flag_rate"],
            "falseAlarmRate": stable_relaxed["flag_rate"],
        },
    }

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2), encoding="utf-8")

    print("\n=== Longitudinal decline detection — synthetic evaluation ===")
    print("(DESIGN VERIFICATION + FACE VALIDITY ONLY — not clinical validation)\n")
    print(f"Per group: {N_PER_GROUP}   monitoring sessions: {MONITORING_SESSIONS}\n")
    print("Confirm = 2 consecutive sessions (the real rule):")
    print(f"  decline detection rate (true decliners flagged): {decliners['flag_rate']*100:.1f}%")
    print(f"  false-alarm rate (stable people flagged):        {stable['flag_rate']*100:.1f}%")
    print(f"  mean detection latency:                          {decliners['mean_latency_sessions']} monitoring sessions")
    print("\nCounterfactual — confirm = 1 (no confirmation):")
    print(f"  decline detection rate: {decliners_relaxed['flag_rate']*100:.1f}%")
    print(f"  false-alarm rate:       {stable_relaxed['flag_rate']*100:.1f}%")
    print(f"\nThe 2-session rule changes false alarms {stable_relaxed['flag_rate']*100:.1f}% -> {stable['flag_rate']*100:.1f}%.")
    print(f"\nWrote {OUT}\n")


if __name__ == "__main__":
    main()
