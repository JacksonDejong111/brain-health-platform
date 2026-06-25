import type { DbClient } from "./client.js";

/**
 * Sync governance settings from /packages/config into the DB (app.settings), so the
 * firewall's aggregate view reads a single source of truth rather than a hardcoded
 * constant. Called on boot / after migrate. Idempotent (upsert).
 */
export async function syncAppSettings(
  db: DbClient,
  settings: { minAggregateCell: number },
): Promise<void> {
  await db.query(
    `insert into app.settings (key, value) values ('min_aggregate_cell', $1)
     on conflict (key) do update set value = excluded.value`,
    [settings.minAggregateCell],
  );
}
