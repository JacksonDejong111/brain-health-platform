/**
 * One-shot schema setup for a real Postgres / Supabase database.
 *
 *   DATABASE_URL=postgres://...  npm run migrate --workspace @dp/db
 *
 * Applies db/migrations, then db/policies (RLS). Use the DIRECT connection
 * (port 5432), not the pooled one — pooled mode rejects multi-statement DDL.
 * Set DATABASE_SSL=false to disable TLS (local Postgres only).
 */
import { createPgClient } from "./pg-client.js";
import { applyPolicies, migrate } from "./migrate.js";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL is required (the direct Postgres connection string).");
  process.exit(1);
}

const client = createPgClient(url, { ssl: process.env.DATABASE_SSL !== "false" });

try {
  const migrations = await migrate(client);
  console.log(`Applied migrations: ${migrations.join(", ")}`);
  const policies = await applyPolicies(client);
  console.log(`Applied policies: ${policies.join(", ")}`);
  console.log("Done.");
} catch (err) {
  console.error("Migration failed:", err);
  process.exitCode = 1;
} finally {
  await client.close();
}
