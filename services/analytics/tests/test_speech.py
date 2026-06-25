"""Passive-speech analysis tests (§3). Transcript-only; classifier is a placeholder."""
from __future__ import annotations

from fastapi.testclient import TestClient

from app.main import app
from app.speech import analyze_speech

client = TestClient(app)

# Impaired-leaning: heavy pronoun/indefinite use, few information units (> 20 tokens).
IMPAIRED = (
    "he was doing the thing and she had the stuff and it was something there um the thing "
    "again you know that one and then they did it with the other thing too"
)
# Healthy-leaning: rich information units (Cookie Theft content).
HEALTHY = (
    "the boy is taking a cookie from the jar while the girl reaches up and the mother "
    "is washing dishes at the sink as the water overflows onto the kitchen floor"
)


def test_refuses_without_consent():
    out = analyze_speech(IMPAIRED, consented=False)
    assert out["quality_status"] == "refused"
    assert out["quality_reason"] == "no_consent"


def test_discards_too_short_samples():
    out = analyze_speech("um yeah no", consented=True)
    assert out["quality_status"] == "discarded"
    assert out["quality_reason"] == "too_short"


def test_produces_a_down_weighted_lr_for_a_valid_sample():
    out = analyze_speech(HEALTHY, consented=True)
    assert out["quality_status"] == "valid"
    assert out["lr_speech"] is not None
    assert out["validated"] is False  # never trusted until the conversational condition is validated


def test_impaired_vs_healthy_index_direction():
    imp = analyze_speech(IMPAIRED, consented=True)
    hc = analyze_speech(HEALTHY, consented=True)
    # The placeholder index should be higher (more impaired-like) for the pronoun-heavy sample.
    assert imp["index"] > hc["index"]


def test_endpoint_consent_gate_and_response():
    refused = client.post("/speech/analyze", json={"transcript": HEALTHY, "consented": False})
    assert refused.status_code == 200
    assert refused.json()["quality_status"] == "refused"

    ok = client.post("/speech/analyze", json={"transcript": HEALTHY, "consented": True})
    assert ok.status_code == 200
    body = ok.json()
    assert body["quality_status"] == "valid"
    assert body["lr_speech"] is not None
    assert body["acoustic"] is False
    assert body["validated"] is False


# --- Acoustic arm (prototype; audio -> features step is the deferred swap-in) ---------------

# Impaired-leaning acoustics: slow speech, many/long pauses, low phonation, high jitter/shimmer, low HNR.
IMPAIRED_ACOUSTIC = {
    "speech_rate": 2.0,
    "articulation_rate": 3.0,
    "pause_count": 12.0,
    "mean_pause_dur": 1.2,
    "phonation_ratio": 0.4,
    "jitter": 0.05,
    "shimmer": 0.12,
    "hnr": 8.0,
}
HEALTHY_ACOUSTIC = {
    "speech_rate": 4.5,
    "articulation_rate": 5.5,
    "pause_count": 2.0,
    "mean_pause_dur": 0.3,
    "phonation_ratio": 0.75,
    "jitter": 0.01,
    "shimmer": 0.03,
    "hnr": 20.0,
}


def test_acoustic_features_fold_into_the_speech_signal():
    base = analyze_speech(HEALTHY, consented=True)
    with_ac = analyze_speech(HEALTHY, consented=True, acoustic_features=IMPAIRED_ACOUSTIC)
    assert base["acoustic"] is False
    assert with_ac["acoustic"] is True
    # Impaired-like acoustics raise the impaired index above the transcript-only baseline.
    assert with_ac["index"] > base["index"]
    # Acoustic feature keys are persisted alongside the linguistic ones.
    assert with_ac["features"]["speech_rate"] == IMPAIRED_ACOUSTIC["speech_rate"]


def test_healthy_acoustics_do_not_inflate_the_index():
    healthy_ac = analyze_speech(HEALTHY, consented=True, acoustic_features=HEALTHY_ACOUSTIC)
    impaired_ac = analyze_speech(HEALTHY, consented=True, acoustic_features=IMPAIRED_ACOUSTIC)
    assert impaired_ac["index"] > healthy_ac["index"]


def test_a_validated_classifier_can_be_injected_and_is_honoured():
    class FakeTrainedClassifier:
        validated = True

        def score(self, features):  # noqa: ARG002 - fixed score for the test
            return 0.99

    out = analyze_speech(HEALTHY, consented=True, classifier=FakeTrainedClassifier())
    assert out["validated"] is True  # the injected model's own flag is honoured
    assert out["speech_positive"] is True  # 0.99 > threshold


def test_endpoint_accepts_acoustic_features():
    res = client.post(
        "/speech/analyze",
        json={"transcript": HEALTHY, "consented": True, "acoustic_features": IMPAIRED_ACOUSTIC},
    )
    assert res.status_code == 200
    assert res.json()["acoustic"] is True
