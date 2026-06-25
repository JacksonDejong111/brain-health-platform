"""Phase 0 — signal-validation harness (phase0-signal-validation.md).

Proves (or kills) the core assumption *before* a product is built: can an
engineered speech-feature pipeline separate impaired from healthy speakers at the
accuracy the literature reports, under honest, leakage-free evaluation?

This package is built to run on MOCK data now and swap to real ADReSS/DementiaBank
data later by changing one line (the DataSource). The mock path validates the
PIPELINE MECHANICS only — subject-level splitting, in-fold scaling, ablation,
metrics. A mock AUC is engineered and is NOT evidence of real-world accuracy; the
§1 go/no-go bar (combined subject-level AUC >= 0.80) can only be claimed on real data.
"""
