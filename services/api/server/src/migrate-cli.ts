/**
 * Migration runner for hosted Postgres / Supabase.
 *
 * The DATABASE_URL boot path does NOT auto-migrate (only the embedded PGlite dev path does),
 * so the hosted schema — including the confidentiality firewall (the `tenants` table, the
 * app_* roles, and all RLS policies in migration 0002) — must be applied here before the API
 * first boots. Run against the DIRECT or SESSION-pooler connection (multi-statement DDL; the
 * transaction pooler on :6543 rejects it).
 *
 *   # bash
 *   DATABASE_URL="postgresql://...:5432/postgres" npm run db:migrate -w @dp/api
 *
 *   # PowerShell
 *   $env:DATABASE_URL="postgresql://...:5432/postgres"; npm run db:migrate -w @dp/api
 *
 * Idempotent: migrations use `create table if not exists` / `drop policy if exists`, the role
 * grant and the governance upsert are safe to re-run. Applied files are recorded in
 * `schema_migrations`; running this against an already-migrated DB whose tracking table is empty
 * simply re-applies (idempotently) and baselines the table — which is exactly what clears the API's
 * "schema not up to date" boot guard.
 */
import { createPgClient, migrate, syncAppSettings } from "@dp/db";
import { getGovernanceConfig } from "@dp/config";

const url = process.env.DATABASE_URL;
if (!url) {
  // eslint-disable-next-line no-console
  console.error("DATABASE_URL is required (use the direct or session-pooler connection, not :6543).");
  process.exit(1);
}

// TLS: encrypted always; chain verification is opt-in (consistent with the API runtime). Managed
// poolers (Supabase/Railway) present a cert that doesn't chain to a public root, so verification is
// OFF by default and would otherwise fail with "self-signed certificate in certificate chain". Pin the
// host CA via PGSSL_CA (implies verify) or set PGSSL_STRICT=1 to enforce public-CA verification.
const ssl = process.env.DATABASE_SSL !== "false";
const db = createPgClient(url, {
  ssl,
  verify: process.env.PGSSL_STRICT === "1",
  ca: process.env.PGSSL_CA,
});

try {
  const applied = await migrate(db);
  // eslint-disable-next-line no-console
  console.log(`✓ applied ${applied.length} migration(s): ${applied.join(", ")}`);

  // withPrincipal does `set local role app_*` per request, so the CONNECTING user must be a
  // member of those roles. They're created (NOLOGIN) by migration 0002; grant them here so
  // the firewall is enforceable through the API. Idempotent.
  await db.exec(`grant app_employee, app_employer, app_clinician to current_user`);
  // eslint-disable-next-line no-console
  console.log("✓ granted app_employee, app_employer, app_clinician to the connecting user");

  // Sync the k-anonymity floor from /packages/config into app.settings (the aggregate view
  // reads it). The API also does this on boot; doing it here makes a fresh DB immediately safe.
  await syncAppSettings(db, { minAggregateCell: getGovernanceConfig().MIN_AGGREGATE_CELL });
  // eslint-disable-next-line no-console
  console.log("✓ synced governance settings (min_aggregate_cell)");

  // eslint-disable-next-line no-console
  console.log("Done. Remember to configure SUPABASE_URL (or SUPABASE_JWT_SECRET) before booting the API.");
} catch (err) {
  // eslint-disable-next-line no-console
  console.error("Migration failed:", err);
  process.exitCode = 1;
} finally {
  await db.close();
}
