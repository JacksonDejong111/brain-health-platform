# Backup & disaster recovery

Procurement will ask for this; it's short because the platform relies on managed Postgres (Supabase).

## Data stores

- **Postgres (Supabase)** holds all PHI + config. This is the only stateful store; the API and the
  static clients are stateless and redeployable from `main`.
- **pg-boss** job queue lives in the same Postgres, so it's covered by the same backups.

## Backups (Supabase-managed)

- Enable **Point-in-Time Recovery (PITR)** on the project (Pro/Enterprise). Target **RPO ≤ 5 min**
  (PITR granularity) and restore to any point in the retention window.
- Daily automated backups are retained per the Supabase plan; PITR covers the gap between them.
- The **append-only `audit_log`** (migration 0017) is included in every backup and cannot be mutated
  in place, so the compliance trail is preserved across restores.

## Restore / RTO

- **RTO target: ≤ 1 hour.** Restore via Supabase PITR (dashboard or API) to a new/!existing project,
  then point `DATABASE_URL` at it and redeploy the API (Railway redeploy from `main`).
- After any restore, run `npm run db:migrate -w @dp/api` — it's idempotent and run-once tracked
  (`schema_migrations`), so it only applies anything the restore point was missing and re-grants the
  app roles.
- Health check: `GET /health` verifies the DB connection (`select 1`) and returns `503` if the
  instance can't reach Postgres — use it as the orchestrator readiness probe.

## Secrets

- All secrets are environment variables (`DATABASE_URL`, `SUPABASE_*`, `ANTHROPIC_API_KEY`,
  `FHIR_*`, `FAST_TRACK_CLINICIAN_ID`) held in the platform's secret store, not in the repo. On DR,
  re-inject them into the new environment. Rotate `DATABASE_URL`/JWT secret if a restore was prompted
  by a suspected compromise.

## Not covered / follow-up

- Cross-region/cross-provider replication (beyond Supabase's built-in) is not configured.
- A periodic **restore drill** (prove the backup actually restores) should be scheduled — documented
  here as a process, not automated.
