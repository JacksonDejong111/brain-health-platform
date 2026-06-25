import pg from "pg";
import type { DbClient, TxClient } from "./client.js";

export interface PgClientOptions {
  /** Enable TLS. Supabase requires it; set true for any hosted Postgres. */
  ssl?: boolean;
  /** Max pool connections. Keep small for a single-VPS deployment. */
  max?: number;
}

/**
 * node-postgres-backed client for Supabase / hosted Postgres (system-arch §3).
 * Satisfies the same `DbClient` interface as the embedded PGlite client, so
 * `PgScreeningStore` runs unchanged against either.
 *
 * Use the Supabase connection string (Project Settings → Database). For the API
 * runtime prefer the pooled connection (pgBouncer, port 6543); for migrations
 * use the direct connection (port 5432), since pooled mode rejects multi-statement
 * DDL.
 */
export function createPgClient(connectionString: string, options: PgClientOptions = {}): DbClient {
  const pool = new pg.Pool({
    connectionString,
    ssl: options.ssl ? { rejectUnauthorized: false } : undefined,
    max: options.max ?? 10,
  });

  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await pool.query(sql, params as unknown[] | undefined);
      return { rows: res.rows as T[] };
    },
    async exec(sql: string) {
      // Simple-query protocol (no params) supports multiple statements — used for migrations/policies.
      await pool.query(sql);
    },
    async transaction<T>(fn: (tx: TxClient) => Promise<T>): Promise<T> {
      const c = await pool.connect();
      try {
        await c.query("begin");
        const wrapped: TxClient = {
          async query<R = Record<string, unknown>>(sql: string, params?: unknown[]) {
            const res = await c.query(sql, params as unknown[] | undefined);
            return { rows: res.rows as R[] };
          },
        };
        const result = await fn(wrapped);
        await c.query("commit");
        return result;
      } catch (err) {
        await c.query("rollback");
        throw err;
      } finally {
        c.release();
      }
    },
    async close() {
      await pool.end();
    },
  };
}
