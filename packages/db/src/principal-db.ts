import { APP_ROLE, type Principal } from "@dp/contracts";
import type { DbClient, TxClient } from "./client.js";

/**
 * Run `fn` against the database AS a principal, so the confidentiality firewall's RLS
 * applies even through the trusted API (defense in depth). Opens a transaction,
 * `set local role`s to the principal's app_* Postgres role, and sets the
 * `request.jwt.claims` GUC the RLS policies read.
 *
 * `service` principals run with no role switch (owner/service connection) — the
 * trusted backend path that bypasses RLS for writes/jobs.
 *
 * Deployment note: the API's database user must be granted the app roles
 * (`grant app_employee, app_employer, app_clinician to <api_user>`) so it can SET ROLE.
 * In Supabase, `request.jwt.claims` is populated from the JWT automatically; here the
 * API sets it explicitly from the verified principal.
 */
export async function withPrincipal<T>(
  db: DbClient,
  principal: Principal,
  fn: (tx: TxClient) => Promise<T>,
): Promise<T> {
  const role = APP_ROLE[principal.role];
  return db.transaction(async (tx) => {
    if (role) {
      // role comes from a fixed internal map (APP_ROLE), never user input.
      await tx.query(`set local role ${role}`);
    }
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify(principal.claims ?? {}),
    ]);
    return fn(tx);
  });
}
