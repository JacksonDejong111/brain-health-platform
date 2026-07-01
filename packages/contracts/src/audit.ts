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

/** A recorded audit row (read side, for compliance review). */
export interface AuditRecord {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  entity: string | null;
  entityId: string | null;
  detail: unknown;
}

/** Filters for a compliance-review query over the audit log. */
export interface AuditQuery {
  /** Restrict to these actors (e.g. the clinician ids belonging to an organization). */
  actors?: string[];
  /** Restrict to these entity ids (e.g. a patient + their screening ids, for a subject-access export). */
  entityIds?: string[];
  action?: string;
  entity?: string;
  since?: string; // ISO timestamp lower bound
  limit?: number;
}

export interface AuditStore {
  record(entry: AuditEntry): Promise<void>;
  /** Read audit rows for a compliance review (append-only table; service connection). */
  list(query: AuditQuery): Promise<AuditRecord[]>;
}
