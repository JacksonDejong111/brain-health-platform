import pg from "pg";
import type { DbClient, TxClient } from "./client.js";

export interface PgClientOptions {
  /** Enable TLS. Supabase requires it; set true for any hosted Postgres. */
  ssl?: boolean;
  /**
   * Skip TLS certificate verification. DANGEROUS — leaves the PHI connection open to an active MITM
   * (encrypted but unauthenticated). Off by default; only for local/self-signed dev, set explicitly via
   * the `PGSSL_NO_VERIFY=1` env by the caller. A CA bundle can be supplied via `PGSSL_CA` for pinning.
   */
  noVerify?: boolean;
  /** PEM CA certificate(s) to trust (e.g. the Supabase/hospital root), for `rejectUnauthorized` pinning. */
  ca?: string;
  /** Max pool connections. Keep small for a single-VPS deployment. */
  max?: number;
}

/**
 * node-postgres-backed client for Supabase / hosted Postgres (system-arch §3).
 * Satisfies the same `DbClient` interface as the embedded PGlite client, so
 * `PgScreeningStore` runs unchanged against either.
 *
 * Use the Supabase connection string (Project Settings → Database). For BOTH the API runtime AND
 * migrations use the DIRECT or SESSION-pooler connection (port 5432) — NOT the transaction pooler
 * (port 6543): pg-boss needs LISTEN/NOTIFY + advisory locks and DDL needs multi-statement, neither of
 * which works over the transaction pooler.
 */
export function createPgClient(connectionString: string, options: PgClientOptions = {}): DbClient {
  // TLS: verify the server certificate by default (audit H1 — `rejectUnauthorized: false` made the
  // encrypted PHI connection MITM-able). Verification is disabled ONLY when the caller explicitly opts
  // out (`noVerify`), mirroring the maintenance scripts' PGSSL_NO_VERIFY pattern.
  const ssl = options.ssl
    ? options.noVerify
      ? { rejectUnauthorized: false }
      : { rejectUnauthorized: true, ...(options.ca ? { ca: options.ca } : {}) }
    : undefined;
  const pool = new pg.Pool({
    connectionString,
    ssl,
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
