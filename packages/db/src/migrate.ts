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
 * Apply all `*.sql` migrations in lexical order. Idempotent at the statement
 * level — the schema uses `create table if not exists`. For a real deployment,
 * track applied migrations in a table; this is sufficient for the cold-start schema.
 */
export async function migrate(client: DbClient, migrationsDir = defaultMigrationsDir()): Promise<string[]> {
  const entries = await readdir(migrationsDir);
  const files = entries.filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), "utf8");
    await client.exec(sql);
  }
  return files;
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
