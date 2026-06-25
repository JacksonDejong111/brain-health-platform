import { PGlite } from "@electric-sql/pglite";

/**
 * Minimal database client interface. Both PGlite (embedded, for local/dev/test)
 * and node-postgres `Pool` (for Supabase/production) satisfy this shape, so the
 * repositories below are storage-engine agnostic.
 */
/** A query interface scoped to a single transaction. */
export interface TxClient {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

export interface DbClient {
  query<T = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
  /** Run a multi-statement SQL string (migrations). */
  exec(sql: string): Promise<void>;
  /** Run `fn` inside a single transaction (commit on resolve, rollback on throw). */
  transaction<T>(fn: (tx: TxClient) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/**
 * Embedded PGlite client. `dataDir` omitted → ephemeral in-memory database
 * (used by the test suite); pass a path to persist locally.
 */
export function createPgliteClient(dataDir?: string): DbClient {
  const db = dataDir ? new PGlite(dataDir) : new PGlite();
  return {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const res = await db.query<T>(sql, params as unknown[] | undefined);
      return { rows: res.rows };
    },
    async exec(sql: string) {
      await db.exec(sql);
    },
    async transaction<T>(fn: (tx: TxClient) => Promise<T>): Promise<T> {
      return db.transaction(async (tx) => {
        const wrapped: TxClient = {
          async query<R = Record<string, unknown>>(sql: string, params?: unknown[]) {
            const res = await tx.query<R>(sql, params as unknown[] | undefined);
            return { rows: res.rows };
          },
        };
        return fn(wrapped);
      }) as Promise<T>;
    },
    async close() {
      await db.close();
    },
  };
}
