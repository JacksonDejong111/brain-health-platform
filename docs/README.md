# /docs — source-of-truth specs

The five specs that define this system (per `CLAUDE.md`). Place the spec documents here:

- `system-architecture.md` — service boundaries, sync/async split, repo structure, data flow
- `intake-scoring-spec.md` — Bayesian pre-test probability + likelihood-ratio update + routing tiers
- `longitudinal-data-model.md` — Postgres schema, baseline, RCI/slope decline detection
- `intake-questions-and-copy.md` — intake questions + safety-reviewed result strings (reuse verbatim)
- `phase0-signal-validation.md` — speech-feature validation prototype (gated on dataset access)

When `CLAUDE.md` and a spec conflict, ask — don't silently pick one.
