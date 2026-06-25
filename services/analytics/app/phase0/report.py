"""Phase 0 report runner (phase0-signal-validation §8-9).

Runs the full harness on a DataSource and assembles the numbers the §1 decision
needs: the ablation table, the leakage check, the confound check, the ASR penalty,
and the go/no-go verdict.

QUARANTINE NOTE (CLAUDE.md Phase 0: "don't fake data to pass it"): on a mock source
this is a PIPELINE SELF-TEST, not signal validation. It proves the extraction +
leakage-safe evaluation machinery runs end to end on synthetic data; the AUC reflects
a planted signal and is meaningless as evidence of real-world accuracy. A real go/no-go
verdict requires a real DataSource (ADReSSDataSource) — `go_no_go` refuses to certify
on mock (`valid_claim=False`). Run as a module to print the report:

    python -m app.phase0.report            # mock => PIPELINE SELF-TEST banner
"""
from __future__ import annotations

from .assemble import build_matrix
from .datasource import DataSource
from .evaluate import ablation, asr_degradation, confound_check, go_no_go, leakage_demo
from .mockgen import MockDataSource


def build_report(source: DataSource) -> dict:
    utterances = source.utterances()
    fm = build_matrix(utterances)
    abl = ablation(fm)
    return {
        "source": source.name(),
        "is_mock": source.is_mock(),
        "mode": "pipeline_self_test" if source.is_mock() else "signal_validation",
        "n_utterances": len(utterances),
        "n_subjects": len({u.subject_id for u in utterances}),
        "ablation": {k: vars(v) for k, v in abl.items()},
        "leakage": leakage_demo(fm),
        "confound": confound_check(fm),
        "asr": asr_degradation(utterances),
        "decision": go_no_go(abl["combined"].auc, source.is_mock()),
    }


def render_markdown(r: dict) -> str:
    a = r["ablation"]
    banner = (
        ">>> PIPELINE SELF-TEST (MOCK DATA) — NOT signal validation. "
        "AUC reflects a planted signal; meaningless as real-world accuracy. <<<"
        if r["is_mock"]
        else "Signal-validation run (real data)."
    )
    title = (
        "Phase 0 PIPELINE SELF-TEST" if r["is_mock"] else "Phase 0 signal-validation report"
    )
    lines = [
        f"# {title} — source: {r['source']}",
        "",
        banner,
        "",
        f"- subjects: {r['n_subjects']}  utterances: {r['n_utterances']}",
        "",
        "## Ablation (AUC [95% CI], subject-level CV)",
        "| stream | AUC | 95% CI | sens | spec |",
        "|---|---|---|---|---|",
    ]
    for stream in ("acoustic", "linguistic", "combined"):
        m = a[stream]
        ci = m["auc_ci"]
        lines.append(
            f"| {stream} | {m['auc']:.3f} | [{ci[0]:.3f}, {ci[1]:.3f}] | "
            f"{m['sensitivity']:.2f} | {m['specificity']:.2f} |"
        )
    lk = r["leakage"]
    cf = r["confound"]
    asr = r["asr"]
    d = r["decision"]
    lines += [
        "",
        "## Guards",
        f"- Leakage check: subject-level AUC {lk['subject_level_auc']:.3f} vs "
        f"record-level {lk['record_level_auc']:.3f} (inflation {lk['leakage_inflation']:+.3f})",
        f"- Confound check: mean age impaired {cf['mean_age_impaired']:.1f} vs "
        f"control {cf['mean_age_control']:.1f} (gap {cf['age_gap']:+.1f}y)",
        f"- ASR degradation: manual {asr['manual_auc']:.3f} -> ASR {asr['asr_auc']:.3f} "
        f"(drop {asr['drop']:+.3f})",
        "",
        "## Decision",
        f"- combined AUC: {d['combined_auc']:.3f}  verdict: **{d['verdict']}**  "
        f"valid_claim: {d['valid_claim']}",
        f"- {d['note']}",
    ]
    return "\n".join(lines)


if __name__ == "__main__":  # pragma: no cover
    print(render_markdown(build_report(MockDataSource())))
