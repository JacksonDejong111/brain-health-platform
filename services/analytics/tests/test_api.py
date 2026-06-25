"""API-surface tests (FastAPI TestClient) for the analytics service."""
from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app

client = TestClient(app)


def test_health():
    assert client.get("/health").json() == {"status": "ok"}


def test_baseline_endpoint_discards_session_one():
    body = {
        "burnin_sessions": [
            {"session_id": "s1", "sequence_index": 1, "phase": "burnin",
             "task_results": [{"task": "delayed_recall", "raw_score": 2.0}]},
            {"session_id": "s2", "sequence_index": 2, "phase": "burnin",
             "task_results": [{"task": "delayed_recall", "raw_score": 10.0}]},
            {"session_id": "s3", "sequence_index": 3, "phase": "burnin",
             "task_results": [{"task": "delayed_recall", "raw_score": 10.0}]},
        ]
    }
    res = client.post("/baseline", json=body).json()
    assert res["baselines"][0]["mean"] == 10.0


def test_evaluate_endpoint_confirms_decline():
    body = {
        "age_band": "75-79",
        "baselines": [{"task": "delayed_recall", "mean": 10.0, "sd": 2.0, "n_sessions": 2}],
        "monitoring_sessions": [
            {"session_id": "s4", "sequence_index": 4, "elapsed_days": 120,
             "task_results": [{"task": "delayed_recall", "raw_score": 3.0}]},
            {"session_id": "s5", "sequence_index": 5, "elapsed_days": 150,
             "task_results": [{"task": "delayed_recall", "raw_score": 3.0}]},
        ],
    }
    res = client.post("/evaluate", json=body).json()
    assert res["decline_event"] is not None
    assert res["decline_event"]["confirming_sessions"] == ["s4", "s5"]


def test_evaluate_endpoint_no_decline_on_single_breach():
    body = {
        "age_band": "75-79",
        "baselines": [{"task": "delayed_recall", "mean": 10.0, "sd": 2.0, "n_sessions": 2}],
        "monitoring_sessions": [
            {"session_id": "s4", "sequence_index": 4, "elapsed_days": 120,
             "task_results": [{"task": "delayed_recall", "raw_score": 3.0}]},
            {"session_id": "s5", "sequence_index": 5, "elapsed_days": 150,
             "task_results": [{"task": "delayed_recall", "raw_score": 10.0}]},
        ],
    }
    res = client.post("/evaluate", json=body).json()
    assert res["decline_event"] is None
