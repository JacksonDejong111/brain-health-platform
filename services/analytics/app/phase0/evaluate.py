"""Leakage-safe evaluation (phase0-signal-validation §6-7).

"This section is more important than the feature lists." Three non-negotiable guards:
  1. Subject-level splitting — a speaker never appears in both train and test.
  2. Confound check — verify the classes don't differ systematically in age/sex.
  3. No fitting on the full dataset — scaling lives INSIDE a Pipeline, fit per fold.

Model: L2 logistic regression (interpretable; the dataset is small). Primary metric:
AUC-ROC, with a subject-cluster bootstrap CI. Ablation reports acoustic-only /
linguistic-only / combined (expectation: linguistic > acoustic, combined best).
"""
from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold, KFold, cross_val_predict
from sklearn.metrics import roc_auc_score
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

from .assemble import FeatureMatrix, build_matrix
from .datasource import Utterance


def _pipeline() -> Pipeline:
    # Scaler is fit inside each CV fold (on train only) — no full-dataset leakage.
    return Pipeline(
        [
            ("scale", StandardScaler()),
            ("clf", LogisticRegression(max_iter=1000, C=1.0)),
        ]
    )


@dataclass
class Metrics:
    auc: float
    accuracy: float
    sensitivity: float
    specificity: float
    f1: float
    auc_ci: tuple[float, float]
    n: int


def _oof_proba(X: np.ndarray, y: np.ndarray, groups: np.ndarray | None, n_splits: int) -> np.ndarray:
    """Out-of-fold positive-class probabilities. Subject-level folds when groups given."""
    if groups is not None:
        cv = GroupKFold(n_splits=n_splits)
        proba = cross_val_predict(_pipeline(), X, y, cv=cv, groups=groups, method="predict_proba")
    else:
        cv = KFold(n_splits=n_splits, shuffle=True, random_state=0)
        proba = cross_val_predict(_pipeline(), X, y, cv=cv, method="predict_proba")
    return proba[:, 1]


def evaluate(
    X: np.ndarray,
    y: np.ndarray,
    groups: np.ndarray | None,
    n_splits: int = 5,
    n_boot: int = 200,
    seed: int = 0,
) -> Metrics:
    proba = _oof_proba(X, y, groups, n_splits)
    pred = (proba >= 0.5).astype(int)

    auc = float(roc_auc_score(y, proba))
    tp = int(((pred == 1) & (y == 1)).sum())
    tn = int(((pred == 0) & (y == 0)).sum())
    fp = int(((pred == 1) & (y == 0)).sum())
    fn = int(((pred == 0) & (y == 1)).sum())
    sens = tp / (tp + fn) if (tp + fn) else 0.0
    spec = tn / (tn + fp) if (tn + fp) else 0.0
    prec = tp / (tp + fp) if (tp + fp) else 0.0
    f1 = (2 * prec * sens / (prec + sens)) if (prec + sens) else 0.0
    acc = (tp + tn) / len(y)

    lo, hi = _bootstrap_auc_ci(y, proba, groups, n_boot=n_boot, seed=seed)
    return Metrics(auc, acc, sens, spec, f1, (lo, hi), len(y))


def _bootstrap_auc_ci(y, proba, groups, n_boot: int, seed: int) -> tuple[float, float]:
    """Cluster bootstrap: resample SUBJECTS (not rows) so the CI respects the
    subject-level structure. Falls back to row resampling when no groups."""
    rng = np.random.RandomState(seed)
    aucs = []
    if groups is not None:
        uniq = np.unique(groups)
        idx_by_subj = {s: np.where(groups == s)[0] for s in uniq}
        for _ in range(n_boot):
            chosen = rng.choice(uniq, size=len(uniq), replace=True)
            rows = np.concatenate([idx_by_subj[s] for s in chosen])
            if len(np.unique(y[rows])) < 2:
                continue
            aucs.append(roc_auc_score(y[rows], proba[rows]))
    else:
        n = len(y)
        for _ in range(n_boot):
            rows = rng.randint(0, n, size=n)
            if len(np.unique(y[rows])) < 2:
                continue
            aucs.append(roc_auc_score(y[rows], proba[rows]))
    if not aucs:
        return (float("nan"), float("nan"))
    return (float(np.percentile(aucs, 2.5)), float(np.percentile(aucs, 97.5)))


def ablation(fm: FeatureMatrix, n_splits: int = 5) -> dict[str, Metrics]:
    """Acoustic-only / linguistic-only / combined — tells you where the signal lives
    and flags a stream doing nothing (a bug signal)."""
    return {
        "acoustic": evaluate(fm.X[:, fm.columns_for("acoustic")], fm.y, fm.groups, n_splits),
        "linguistic": evaluate(fm.X[:, fm.columns_for("linguistic")], fm.y, fm.groups, n_splits),
        "combined": evaluate(fm.X, fm.y, fm.groups, n_splits),
    }


def leakage_demo(fm: FeatureMatrix, n_splits: int = 5) -> dict[str, float]:
    """Demonstrate guard #1: a record-level split lets the model learn the speaker's
    voice (since a subject's utterances straddle the split) and inflates AUC, while
    the subject-level split does not. The gap is the leakage."""
    subject_level = float(roc_auc_score(fm.y, _oof_proba(fm.X, fm.y, fm.groups, n_splits)))
    record_level = float(roc_auc_score(fm.y, _oof_proba(fm.X, fm.y, None, n_splits)))
    return {
        "subject_level_auc": subject_level,
        "record_level_auc": record_level,
        "leakage_inflation": record_level - subject_level,
    }


def confound_check(fm: FeatureMatrix) -> dict[str, float]:
    """Guard #2: do the classes differ systematically in age? (ADReSS is pre-matched;
    mock plants an age gap on purpose so this has something to find.)"""
    age_impaired = fm.age[fm.y == 1]
    age_control = fm.age[fm.y == 0]
    return {
        "mean_age_impaired": float(age_impaired.mean()),
        "mean_age_control": float(age_control.mean()),
        "age_gap": float(age_impaired.mean() - age_control.mean()),
    }


def asr_degradation(utterances: list[Utterance], n_splits: int = 5) -> dict[str, float]:
    """Guard/diagnostic: rerun the linguistic stream on ASR transcripts; the AUC drop
    is the realistic product penalty (§6)."""
    manual = build_matrix(utterances, use_asr=False)
    asr = build_matrix(utterances, use_asr=True)
    lcols = manual.columns_for("linguistic")
    manual_auc = evaluate(manual.X[:, lcols], manual.y, manual.groups, n_splits).auc
    asr_auc = evaluate(asr.X[:, lcols], asr.y, asr.groups, n_splits).auc
    return {"manual_auc": manual_auc, "asr_auc": asr_auc, "drop": manual_auc - asr_auc}


def go_no_go(combined_auc: float, is_mock: bool) -> dict[str, object]:
    """Apply the §1 bar — but REFUSE to certify on mock data. A mock AUC validates
    the harness, not the signal; the real bar can only be claimed on real data."""
    if combined_auc >= 0.80:
        verdict = "signal_confirmed"
    elif combined_auc >= 0.70:
        verdict = "marginal"
    else:
        verdict = "insufficient"
    return {
        "combined_auc": combined_auc,
        "verdict": verdict,
        "valid_claim": not is_mock,
        "note": (
            "MOCK DATA — this AUC reflects a planted signal and is NOT evidence of "
            "real-world accuracy. Re-run on ADReSS before reading the verdict as real."
            if is_mock
            else "Real data: §1 go/no-go bar applies."
        ),
    }
