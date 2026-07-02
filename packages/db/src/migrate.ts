import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import type { DbClient } from "./client.js";

/** Default migrations directory: repo-root/db/migrations, resolved from this file. */
export function defaultMigrationsDir(): string {
  // packages/db/src/migrate.ts -> ../../../db/migrations
  return fileURLToPath(new URL("../../../db/migrations", import.meta.url));
}

/** Default policies directory: repo-root/db/policies. */
export function defaultPoliciesDir(): string {
  return fileURLToPath(new URL("../../../db/policies", import.meta.url));
}

/**
 * Apply pending `*.sql` migrations in lexical order, exactly once each. Applied migrations are
 * recorded in `schema_migrations` (filename PK), so re-running only runs new files.
 *
 * Baseline for an already-migrated database: the first run with tracking finds `schema_migrations`
 * empty and re-applies the whole set — which is safe because every migration is written to be
 * idempotent (`create table/index if not exists`, `drop policy if exists`, guarded `add constraint`,
 * `add column if not exists`, guarded backfills). After that run each file is recorded and skipped.
 *
 * Returns the filenames applied on THIS run (empty when everything is already recorded).
 */
export async function migrate(client: DbClient, migrationsDir = defaultMigrationsDir()): Promise<string[]> {
  const entries = await readdir(migrationsDir);
  const files = entries.filter((f) => f.endsWith(".sql")).sort();

  await client.exec(
    `create table if not exists schema_migrations (filename text primary key, applied_at timestamptz not null default now());`,
  );
  const { rows } = await client.query<{ filename: string }>(`select filename from schema_migrations`);
  const applied = new Set(rows.map((r) => r.filename));

  const ran: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(migrationsDir, file), "utf8");
    await client.exec(sql);
    await client.query(`insert into schema_migrations (filename) values ($1) on conflict do nothing`, [file]);
    ran.push(file);
  }
  return ran;
}

/**
 * Which migration files have NOT been applied yet (present on disk, absent from schema_migrations).
 * Read-only — applies nothing. Used as a boot guard on the DATABASE_URL path (which does NOT auto-run
 * migrations) so the server fails with a clear "run db:migrate" message instead of crashing later when
 * an expected table/column is missing. Returns all files if schema_migrations doesn't exist yet.
 */
export async function pendingMigrations(client: DbClient, migrationsDir = defaultMigrationsDir()): Promise<string[]> {
  const entries = await readdir(migrationsDir);
  const files = entries.filter((f) => f.endsWith(".sql")).sort();
  let applied = new Set<string>();
  try {
    const { rows } = await client.query<{ filename: string }>(`select filename from schema_migrations`);
    applied = new Set(rows.map((r) => r.filename));
  } catch {
    // schema_migrations doesn't exist -> nothing applied.
  }
  return files.filter((f) => !applied.has(f));
}

/**
 * Apply the RLS policies (db/policies). Supabase / hosted Postgres only — the
 * policies reference `auth.uid()`/`auth.jwt()`, so this is NOT run against the
 * PGlite harness. Idempotent (each policy is dropped-if-exists before creation).
 */
export async function applyPolicies(client: DbClient, policiesDir = defaultPoliciesDir()): Promise<string[]> {
  const entries = await readdir(policiesDir);
  const files = entries.filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(join(policiesDir, file), "utf8");
    await client.exec(sql);
  }
  return files;
}
