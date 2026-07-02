import pg from "pg";
import type { DbClient, TxClient } from "./client.js";

export interface PgClientOptions {
  /** Enable TLS. Supabase requires it; set true for any hosted Postgres. */
  ssl?: boolean;
  /**
   * ENFORCE server-certificate verification (chain check). Default FALSE — managed Postgres poolers
   * (Supabase Supavisor, Railway) present a certificate that does NOT chain to a public root, so
   * verify-by-default fails the connection outright ("self-signed certificate in certificate chain")
   * and bricks the deploy. The connection is ALWAYS encrypted when `ssl` is on; this flag only controls
   * whether the chain is validated. Turn it on when you can verify — either against a pinned root via
   * `ca`, or against public CAs via `verify:true` (env `PGSSL_STRICT=1`). Providing `ca` implies verify.
   * (Audit H1 wanted verify-by-default; that is infeasible on the Supabase pooler, so verification is
   * opt-in here and hardened via a pinned CA when the deployment target supports it.)
   */
  verify?: boolean;
  /** PEM CA certificate(s) to trust (e.g. the Supabase/hospital root). Providing this enforces verification. */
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
  // TLS: encrypted always (when ssl on); chain verification is OPT-IN. Verify against a pinned CA if
  // provided, else against public CAs when `verify` is set, else connect encrypted-but-unverified — the
  // only posture that works against the Supabase/Railway poolers (their cert is not publicly chainable).
  const ssl = options.ssl
    ? options.ca
      ? { rejectUnauthorized: true, ca: options.ca }
      : options.verify
        ? { rejectUnauthorized: true }
        : { rejectUnauthorized: false }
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
