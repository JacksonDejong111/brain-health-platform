/**
 * Audit log (Brief constraint 10: "audit log for every consent grant and clinician
 * handoff"). Written by the trusted service connection only — `audit_log` has no app-role
 * grants and no RLS policy, so no employee/employer/clinician principal can read or write
 * it; it is structurally a backend-only table.
 */
export interface AuditEntry {
  /** Who performed the action — an auth user id, clinician id, or "system". */
  actor?: string;
  /** e.g. 'consent_grant' | 'consent_revoke' | 'clinician_delivery' | 'config_promotion'. */
  action: string;
  /** The affected table/entity, e.g. 'consent_records'. */
  entity?: string;
  entityId?: string;
  /** Structured context (never raw health data — keep it to ids, scopes, recipients). */
  detail?: unknown;
}

export interface AuditStore {
  record(entry: AuditEntry): Promise<void>;
}
