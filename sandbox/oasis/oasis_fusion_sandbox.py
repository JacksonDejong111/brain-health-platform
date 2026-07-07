"""OASIS fusion-classifier SANDBOX  ──  THROWAWAY PROTOTYPE, NOT PRODUCTION.

WHAT THIS IS
    A scaffold to get the fusion-and-calibration METHOD working on real labeled data while access
    to the production datasets (DementiaBank/ADReSS for speech, NACC for a population cohort) is
    pending. It mirrors the live engine's shape: a demographic-prior risk combined with a cognitive
    signal, then a two-cutoff (rule-out / monitor / rule-in) calibration on the predicted probability.

WHAT THIS IS NOT
    - Not production training data. OASIS is small (~a few hundred subjects) and was recruited for an
      Alzheimer's IMAGING study, so dementia is far more common in it than in real life — the
      prevalence here is NOT a deployment base rate.
    - Not our actual signals. The cognitive score is a clinically-administered MMSE, not our
      self-administered Mini-Cog / serial-7s. There is NO speech and NO informant/functional data.
    - Not the real education feature. OASIS-1 codes education 1..5; OASIS-2 records years. They are
      harmonized to approximate years here (see EDUC_CODE_TO_YEARS) — a sandbox assumption, logged.

    Expect to THROW THE MODEL AWAY. We keep the METHOD (subject-level split, in-fold scaling, fusion
    structure, two-cutoff calibration, ablation). All thresholds/targets/seed below are PLACEHOLDERS
    pending real calibration data.

EXCLUDED ON PURPOSE
    eTIV, nWBV, ASF and anything imaging-derived. Our remote product can never collect these, so they
    must never be features. The imaging dictionary PDF is ignored.

Run (from repo root):
    services/analytics/.venv/Scripts/python.exe sandbox/oasis/oasis_fusion_sandbox.py
"""
from __future__ import annotations

import json
import sys
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import GradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import roc_auc_score
from sklearn.model_selection import StratifiedGroupKFold, cross_val_predict
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import StandardScaler

# ───────────────────────────── CONFIG (all placeholders) ──────────────────────────── #
SEED = 20260625
TEST_SIZE = 0.30           # subject-level holdout fraction
CV_FOLDS = 5               # stratified, grouped by subject

CDR_POSITIVE_THRESHOLD = 0.5   # CDR == 0 negative; CDR >= 0.5 positive

# Two-cutoff calibration targets on the predicted probability.
NPV_TARGET = 0.95          # rule-out cutoff: clear people while keeping NPV >= this
PPV_TARGET = 0.80          # rule-in cutoff: refer people while keeping PPV >= this

# OASIS-1 'Educ' is a 1..5 category; OASIS-2 'EDUC' is years. Harmonize to approx years (SANDBOX).
EDUC_CODE_TO_YEARS = {1: 10, 2: 12, 3: 14, 4: 16, 5: 18}

DEMO_FEATURES = ["age", "mf", "educ_years", "ses"]   # the demographic-prior feature group
COG_FEATURES = ["mmse"]                              # the cognitive-signal group (ablatable)

DATA_DIR = Path(__file__).resolve().parents[2] / "data"
CROSS_FILE = DATA_DIR / "oasis_cross-sectional-5708aa0a98d82080.xlsx"
LONG_FILE = DATA_DIR / "oasis_longitudinal_demographics-8d83e569fa2e2d30.xlsx"
# Structured output for the demo report page (served at /demo/oasis.json), like the other evals. The
# data/ dir is gitignored (DUA), so this file is produced by a LOCAL run; the report degrades when absent.
OUT = Path(__file__).resolve().parents[2] / "apps" / "demo" / "public" / "oasis.json"


# ──────────────────────────────────── LOADER ─────────────────────────────────────── #
def load_and_merge() -> pd.DataFrame:
    """Merge both OASIS tables into one tidy frame, derive the binary label, and LOG every row
    dropped for a missing value (never drop silently)."""
    print("=" * 78)
    print("LOADER")
    print("=" * 78)

    # --- OASIS-1 cross-sectional ---
    cs = pd.read_excel(CROSS_FILE)
    cs = pd.DataFrame(
        {
            "subject_id": cs["ID"].str.replace(r"_MR\d+$", "", regex=True),  # collapse reliability rescans
            "source": "OASIS-1",
            "mf": cs["M/F"].map({"M": 1, "F": 0}),
            "age": cs["Age"],
            "educ_years": cs["Educ"].map(EDUC_CODE_TO_YEARS),   # 1..5 code -> approx years
            "ses": cs["SES"],
            "mmse": cs["MMSE"],
            "cdr": cs["CDR"],
            "group": np.nan,   # no Group column in OASIS-1
        }
    )

    # --- OASIS-2 longitudinal (multiple visits per subject) ---
    lg = pd.read_excel(LONG_FILE)
    lg = pd.DataFrame(
        {
            "subject_id": lg["Subject ID"],
            "source": "OASIS-2",
            "mf": lg["M/F"].map({"M": 1, "F": 0}),
            "age": lg["Age"],
            "educ_years": lg["EDUC"],   # already years
            "ses": lg["SES"],
            "mmse": lg["MMSE"],
            "cdr": lg["CDR"],
            "group": lg["Group"],
        }
    )

    df = pd.concat([cs, lg], ignore_index=True)
    print(f"Loaded OASIS-1: {len(cs)} rows, OASIS-2: {len(lg)} rows  ->  merged {len(df)} rows")

    # --- Derive label from CDR; drop rows with no CDR (no label) ---
    n0 = len(df)
    no_cdr = df["cdr"].isna().sum()
    df = df[df["cdr"].notna()].copy()
    print(f"Dropped {no_cdr} rows with missing CDR (no label; e.g. OASIS-1 subjects <60 not assessed)")
    df["label"] = (df["cdr"] >= CDR_POSITIVE_THRESHOLD).astype(int)

    # --- Cross-check the CDR label against the Group column where present ---
    chk = df[df["group"].isin(["Nondemented", "Demented"])]
    expected = (chk["group"] == "Demented").astype(int)
    mism = int((expected.values != chk["label"].values).sum())
    print(f"Group cross-check (OASIS-2 Nondemented/Demented rows): {mism} / {len(chk)} disagree with CDR label")
    print("  (Converted rows excluded from the check — per-visit CDR is the authoritative label there.)")

    # --- Drop rows missing any USED feature, logging per-column counts ---
    used = DEMO_FEATURES + COG_FEATURES
    print("Missing values among used features (before drop):")
    for col in used:
        print(f"    {col:12s} {int(df[col].isna().sum())} missing")
    before = len(df)
    df = df.dropna(subset=used).copy()
    print(f"Dropped {before - len(df)} rows missing >=1 used feature  ->  {len(df)} rows remain "
          f"(of {n0} merged)")

    pos = int(df["label"].sum())
    print(f"Final cohort: {len(df)} visit-rows, {df['subject_id'].nunique()} subjects, "
          f"{pos} positive ({pos / len(df):.1%}) — ENRICHED, not a population base rate.")
    print()
    return df.reset_index(drop=True)


# ───────────────────────── SUBJECT-LEVEL TRAIN/TEST SPLIT ─────────────────────────── #
def subject_level_split(df: pd.DataFrame, seed: int = SEED, test_size: float = TEST_SIZE):
    """Split on SUBJECT, never on row — the longitudinal file has multiple visits per subject, so a
    row-level split would leak a subject across train and test. This is the key correctness guard."""
    rng = np.random.default_rng(seed)
    subjects = df["subject_id"].drop_duplicates().to_numpy(dtype=object)
    rng.shuffle(subjects)
    n_test = int(round(len(subjects) * test_size))
    test_subjects = set(subjects[:n_test])
    test_mask = df["subject_id"].isin(test_subjects)
    train_df = df[~test_mask].reset_index(drop=True)
    test_df = df[test_mask].reset_index(drop=True)

    overlap = set(train_df["subject_id"]) & set(test_df["subject_id"])
    assert not overlap, f"SUBJECT LEAK between train and test: {overlap}"
    print("=" * 78)
    print("SUBJECT-LEVEL SPLIT")
    print("=" * 78)
    print(f"Train: {len(train_df)} rows / {train_df['subject_id'].nunique()} subjects   "
          f"Test: {len(test_df)} rows / {test_df['subject_id'].nunique()} subjects")
    print(f"Subject overlap: {len(overlap)}  (must be 0)\n")
    return train_df, test_df


# ─────────────────────────────── MODEL / FUSION ──────────────────────────────────── #
def make_pipeline(kind: str = "logreg") -> Pipeline:
    """Scaling lives INSIDE the pipeline, so it is refit within each CV fold — never on the full
    dataset. Logistic regression keeps the fusion interpretable (log-odds add)."""
    if kind == "gboost":
        # Trees don't need scaling, but we keep the scaler for a uniform interface.
        clf = GradientBoostingClassifier(random_state=SEED)
    else:
        clf = LogisticRegression(max_iter=1000, random_state=SEED)
    return Pipeline([("scale", StandardScaler()), ("clf", clf)])


def _logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return np.log(p / (1 - p))


class FusionModel:
    """Mirrors the live engine's `intake-prior × cognitive-signal` shape, kept as SEPARATE swappable
    inputs: a demographic-prior model and an MMSE-only cognitive model, fused by a small logistic
    meta-model on their log-odds (adding log-odds ≈ multiplying odds, like prior_odds × LR).

    Either input can be ablated by reading `.demo_proba` or `.cog_proba` alone.
    """

    def __init__(self, kind: str = "logreg"):
        self.demo = make_pipeline(kind)
        self.cog = make_pipeline(kind)
        self.fusion = LogisticRegression(max_iter=1000, random_state=SEED)

    def fit(self, train: pd.DataFrame):
        Xd, Xc, y = train[DEMO_FEATURES], train[COG_FEATURES], train["label"].values
        groups = train["subject_id"].values
        cv = StratifiedGroupKFold(n_splits=CV_FOLDS, shuffle=True, random_state=SEED)
        # Out-of-fold base predictions on TRAIN feed the meta-model -> no leakage into the fusion fit.
        oof_d = cross_val_predict(self.demo, Xd, y, groups=groups, cv=cv, method="predict_proba")[:, 1]
        oof_c = cross_val_predict(self.cog, Xc, y, groups=groups, cv=cv, method="predict_proba")[:, 1]
        self.fusion.fit(np.column_stack([_logit(oof_d), _logit(oof_c)]), y)
        # Refit base models on the full training set for test-time inference.
        self.demo.fit(Xd, y)
        self.cog.fit(Xc, y)
        return self

    def demo_proba(self, df: pd.DataFrame) -> np.ndarray:
        return self.demo.predict_proba(df[DEMO_FEATURES])[:, 1]

    def cog_proba(self, df: pd.DataFrame) -> np.ndarray:
        return self.cog.predict_proba(df[COG_FEATURES])[:, 1]

    def fused_proba(self, df: pd.DataFrame) -> np.ndarray:
        z = np.column_stack([_logit(self.demo_proba(df)), _logit(self.cog_proba(df))])
        return self.fusion.predict_proba(z)[:, 1]


# ───────────────────────── TWO-CUTOFF CALIBRATION ────────────────────────────────── #
def find_cutoffs(prob: np.ndarray, y: np.ndarray, npv_target: float, ppv_target: float):
    """Pick a high-NPV rule-out cutoff and a high-PPV rule-in cutoff on the predicted probability,
    chosen on TRAINING data only. Below rule-out = clear; at/above rule-in = refer; between = monitor."""
    thresholds = np.unique(np.concatenate([[0.0, 1.0], prob]))

    # rule-out: the HIGHEST t whose 'below t' group still keeps NPV >= target (clear as many as safe).
    rule_out = 0.0
    for t in thresholds:
        below = prob < t
        if below.sum() == 0:
            continue
        npv = (y[below] == 0).mean()
        if npv >= npv_target:
            rule_out = t
    # rule-in: the LOWEST t whose 'at/above t' group reaches PPV >= target (refer as many as precise).
    rule_in = 1.0
    for t in thresholds:
        atabove = prob >= t
        if atabove.sum() == 0:
            continue
        ppv = (y[atabove] == 1).mean()
        if ppv >= ppv_target:
            rule_in = t
            break
    if rule_in <= rule_out:   # keep a sane ordering if the targets collide on this data
        rule_in = max(rule_out, rule_in)
    return float(rule_out), float(rule_in)


def binary_metrics(prob: np.ndarray, y: np.ndarray, thr: float) -> dict:
    """Treat prob >= thr as a positive call. Returns the 2x2 and the rate quartet."""
    pred = (prob >= thr).astype(int)
    tp = int(((pred == 1) & (y == 1)).sum())
    fp = int(((pred == 1) & (y == 0)).sum())
    tn = int(((pred == 0) & (y == 0)).sum())
    fn = int(((pred == 0) & (y == 1)).sum())
    sens = tp / (tp + fn) if (tp + fn) else float("nan")
    spec = tn / (tn + fp) if (tn + fp) else float("nan")
    ppv = tp / (tp + fp) if (tp + fp) else float("nan")
    npv = tn / (tn + fn) if (tn + fn) else float("nan")
    return dict(tp=tp, fp=fp, tn=tn, fn=fn, sens=sens, spec=spec, ppv=ppv, npv=npv)


def zone_summary(prob: np.ndarray, y: np.ndarray, rule_out: float, rule_in: float) -> dict:
    out = prob < rule_out
    rin = prob >= rule_in
    mon = ~out & ~rin
    cases = int(y.sum())
    missed = int(y[out].sum())   # true cases that landed in the cleared zone (the safety-critical metric)
    return dict(
        n=len(y),
        ruleout_frac=out.mean(),
        monitor_frac=mon.mean(),
        rulein_frac=rin.mean(),
        missed_case_rate=(missed / cases) if cases else float("nan"),
        missed=missed,
        cases=cases,
    )


# ──────────────────────────────────── REPORT ─────────────────────────────────────── #
def pct(x: float) -> str:
    return "  n/a" if x != x else f"{x * 100:5.1f}%"


def evaluate(model: FusionModel, train: pd.DataFrame, test: pd.DataFrame) -> dict:
    yte = test["label"].values
    ytr = train["label"].values

    arms = {
        "demographics-only": (model.demo_proba(train), model.demo_proba(test)),
        "MMSE-only": (model.cog_proba(train), model.cog_proba(test)),
        "fused (demo × MMSE)": (model.fused_proba(train), model.fused_proba(test)),
    }

    print("=" * 78)
    print("ABLATION — AUC-ROC on the held-out test set (primary metric)")
    print("=" * 78)
    print(f"{'arm':24s}{'test AUC':>10s}")
    ablation = {}
    for name, (_, pte) in arms.items():
        auc = float(roc_auc_score(yte, pte))
        ablation[name] = round(auc, 3)
        print(f"{name:24s}{auc:>10.3f}")
    print()

    arms_out: list = []

    def _r(x):
        return None if x != x else round(float(x), 4)

    for name, (ptr, pte) in arms.items():
        rule_out, rule_in = find_cutoffs(ptr, ytr, NPV_TARGET, PPV_TARGET)
        ro = binary_metrics(pte, yte, rule_out)   # quality of the rule-OUT decision (NPV matters)
        ri = binary_metrics(pte, yte, rule_in)    # quality of the rule-IN decision (PPV matters)
        z = zone_summary(pte, yte, rule_out, rule_in)

        print("-" * 78)
        print(f"{name}   (cutoffs chosen on train: rule_out={rule_out:.3f}, rule_in={rule_in:.3f}; "
              f"targets NPV>={NPV_TARGET}, PPV>={PPV_TARGET})")
        print("-" * 78)
        print(f"  zones on test:  rule_out {pct(z['ruleout_frac'])}   "
              f"monitor {pct(z['monitor_frac'])}   rule_in {pct(z['rulein_frac'])}")
        print(f"  RULE-OUT cutoff:  NPV {pct(ro['npv'])}  (specificity {pct(ro['spec'])}, "
              f"sensitivity {pct(ro['sens'])})")
        print(f"  RULE-IN  cutoff:  PPV {pct(ri['ppv'])}  (sensitivity {pct(ri['sens'])}, "
              f"specificity {pct(ri['spec'])})")
        print(f"  MISSED-CASE RATE: {pct(z['missed_case_rate'])}  "
              f"({z['missed']} of {z['cases']} true cases cleared at the rule-out cutoff)")
        print(f"  confusion @ rule_in  (refer if prob≥{rule_in:.3f}):  "
              f"TP={ri['tp']} FP={ri['fp']} TN={ri['tn']} FN={ri['fn']}")
        print(f"  confusion @ rule_out (clear if prob< {rule_out:.3f}):  "
              f"TP={ro['tp']} FP={ro['fp']} TN={ro['tn']} FN={ro['fn']}")
        print()

        arms_out.append({
            "name": name,
            "testAuc": ablation[name],
            "ruleOut": round(rule_out, 3),
            "ruleIn": round(rule_in, 3),
            "zones": {"ruleOut": _r(z["ruleout_frac"]), "monitor": _r(z["monitor_frac"]), "ruleIn": _r(z["rulein_frac"])},
            "ruleOutNpv": _r(ro["npv"]),
            "ruleInPpv": _r(ri["ppv"]),
            "ruleInSens": _r(ri["sens"]),
            "missedCaseRate": _r(z["missed_case_rate"]),
            "missed": int(z["missed"]),
            "cases": int(z["cases"]),
        })

    return {"ablation": ablation, "arms": arms_out}


DISCLAIMER = (
    "Design verification on real labeled data — NOT a deployment accuracy claim. OASIS is small and "
    "ENRICHED for dementia (an imaging-study cohort), so its prevalence is not a population base rate; "
    "the cognitive signal is a clinician-administered MMSE, not our self-administered tasks; and there "
    "is no speech or informant data. The MODEL is throwaway — the METHOD (subject-level split, in-fold "
    "scaling, prior x cognitive fusion, two-cutoff calibration, ablation) is the deliverable. All "
    "constants are placeholders pending real calibration data."
)


def main():
    # Windows consoles default to cp1252, which can't encode some glyphs we print; force UTF-8.
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    df = load_and_merge()
    train, test = subject_level_split(df)
    model = FusionModel(kind="logreg").fit(train)
    report = evaluate(model, train, test)
    pos = int(df["label"].sum())
    report["cohort"] = {
        "rows": int(len(df)),
        "subjects": int(df["subject_id"].nunique()),
        "positives": pos,
        "prevalence": round(pos / len(df), 4),
        "enriched": True,
    }
    report["meta"] = {
        "generated": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "seed": SEED,
        "npvTarget": NPV_TARGET,
        "ppvTarget": PPV_TARGET,
        "disclaimer": DISCLAIMER,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"\nWrote structured report -> {OUT}")
    print("Done. SANDBOX prototype — model is throwaway; the METHOD is the deliverable. "
          "All constants are placeholders pending real calibration data.")


if __name__ == "__main__":
    main()
