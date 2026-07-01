/**
 * The authenticated request principal (CLAUDE.md stack: "Node API — auth").
 *
 * The Node API is the trusted layer that verifies the JWT and maps it to one of the
 * three product roles. For database access on behalf of a principal, the API opens a
 * transaction, `set local role`s to the matching app_* Postgres role, and sets the
 * `request.jwt.claims` GUC — so the confidentiality firewall's RLS applies even through
 * the API (defense in depth). See @dp/db.withPrincipal.
 */
export type PrincipalRole = "employee" | "employer_admin" | "clinician" | "org_admin" | "service";

export interface Principal {
  role: PrincipalRole;
  /** Raw verified JWT claims, passed to Postgres as request.jwt.claims for RLS. */
  claims: Record<string, string>;
  /** Convenience accessors derived from claims. */
  authUserId?: string; // employee: claims.sub
  tenantId?: string; // employee/employer: claims.tenant_id
  clinicianId?: string; // clinician: claims.clinician_id
  orgId?: string; // clinician/org_admin: claims.org_id (organization scope for the clinical product)
}

/**
 * Map a product role to its Postgres role. `service` => null (owner/service, bypasses RLS).
 * `org_admin` => null: admin endpoints (audit review, retention, org membership) operate on
 * BACKEND-ONLY tables (audit_log, organizations, clinician_org) via the service connection and are
 * gated in-handler by role + scoped by the admin's org_id claim — they must never be routed through
 * withPrincipal for RLS-protected PHI (the role checks on those routes reject org_admin anyway).
 */
export const APP_ROLE: Record<PrincipalRole, string | null> = {
  employee: "app_employee",
  employer_admin: "app_employer",
  clinician: "app_clinician",
  org_admin: null,
  service: null,
};
