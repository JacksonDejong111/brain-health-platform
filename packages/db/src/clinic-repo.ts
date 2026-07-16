import type { DbClient, TxClient } from "./client.js";

/** A clinic screening row (doctor + patient clinical flow). */
export interface ClinicScreening {
  id: string;
  clinicianId: string;
  orgId: string | null;
  patientId: string;
  patientLabel: string;
  patientDob: string | null;
  token: string;
  status: "invited" | "completed";
  answers: unknown | null;
  result: unknown | null;
  createdAt: string;
  completedAt: string | null;
  /** The versioned consent record (jsonb). Surfaced so the audio routes can enforce the audioRecording
   *  biometric opt-in server-side (audit H1). Null until the patient accepts consent. */
  consent: unknown | null;
}

/** A patient — groups repeat screenings into one timeline for longitudinal monitoring. */
export interface ClinicPatient {
  id: string;
  clinicianId: string;
  orgId: string | null;
  mrn: string | null; // medical record number — the hospital's patient identifier (unique per org)
  label: string;
  dob: string | null;
  intervalDays: number | null; // clinician override for retest cadence; null = band default
  archived: boolean;
  createdAt: string;
  consentWithdrawnAt: string | null; // GDPR: set when the patient withdraws consent (else null)
  // Clinician disposition — the labeled outcome (reassured/kept out vs invited in). Null until recorded.
  disposition: string | null;
  dispositionNote: string | null;
  dispositionAt: string | null;
}

/** A patient plus their latest screening + counts (for the dashboard list). */
export interface PatientSummary {
  id: string;
  label: string;
  mrn: string | null;
  dob: string | null;
  intervalDays: number | null;
  createdAt: string;
  screeningCount: number;
  completedCount: number;
  /** Newest screening overall (may be a pending re-invite). */
  latest: ScreeningBrief | null;
  /** Newest COMPLETED screening — drives risk + next-due (ignores an outstanding invite). */
  latestCompleted: ScreeningBrief | null;
}
/** A screening joined with its patient's export-relevant fields (for the CSV data export). */
export interface ClinicExportRow extends ClinicScreening {
  mrn: string | null;
  disposition: string | null;
  consentWithdrawnAt: string | null;
  consent: unknown; // the versioned consent record (jsonb), not surfaced on ClinicScreening
}
export interface ScreeningBrief {
  id: string;
  status: "invited" | "completed";
  result: unknown | null;
  createdAt: string;
  completedAt: string | null;
  token: string;
}

/**
 * Persistence for the clinical product. Patients belong to an ORGANIZATION (hospital/clinic);
 * clinicians are members of an organization (clinician_org); a patient's MRN is unique within the
 * organization and is the identity used for patient-matching. RLS (migration 0015) scopes reads to
 * "rows I created OR rows in an org I belong to" — so READ methods take no explicit filter and rely
 * on RLS (run them AS the clinician via withPrincipal). WRITE methods run on the trusted service
 * connection and scope explicitly by organization. The patient step is gated by the unguessable token.
 */
export class PgClinicRepo {
  constructor(private readonly db: DbClient) {}

  /**
   * The repo's own (owner) connection, for the dev/in-memory path ONLY, where there is no per-request
   * principal transaction. Production reads always pass a `withPrincipal` tx so RLS scopes them; the PHI
   * read methods below make `exec` REQUIRED (audit) so a caller can never silently fall back to the
   * owner connection and bypass RLS by forgetting to scope.
   */
  get devExec(): DbClient {
    return this.db;
  }

  // --- Organization membership ---------------------------------------------------------------

  /** The clinician's primary organization id, or null if they belong to none yet. */
  async getClinicianOrgId(clinicianId: string, exec: TxClient = this.db): Promise<string | null> {
    const { rows } = await exec.query<{ org_id: string }>(
      `select org_id from clinician_org where clinician_id = $1 order by created_at asc limit 1`,
      [clinicianId],
    );
    return rows[0]?.org_id ?? null;
  }

  /** Get the clinician's org, creating a personal organization + membership if they have none.
   *  Lazy provisioning: a brand-new clinician gets their own org on first patient registration. */
  async ensureClinicianOrgId(clinicianId: string): Promise<string> {
    const existing = await this.getClinicianOrgId(clinicianId);
    if (existing) return existing;
    const org = await this.db.query<{ id: string }>(
      `insert into organizations (name) values ($1) returning id`,
      [`Clinic ${clinicianId}`],
    );
    const orgId = org.rows[0]!.id;
    await this.db.query(
      `insert into clinician_org (clinician_id, org_id) values ($1, $2) on conflict do nothing`,
      [clinicianId, orgId],
    );
    return orgId;
  }

  /** Clinician ids belonging to an organization (for org_admin: membership list + audit scoping). */
  async listOrgClinicianIds(orgId: string): Promise<string[]> {
    const { rows } = await this.db.query<{ clinician_id: string }>(
      `select clinician_id from clinician_org where org_id = $1 order by created_at asc`,
      [orgId],
    );
    return rows.map((r) => r.clinician_id);
  }

  /** Read-only organization overview for org self-management: name, members (with display names), and
   *  AGGREGATE patient/screening counts. Membership + counts are org metadata, NOT PHI — firewall-safe. */
  async getOrgOverview(orgId: string): Promise<{ id: string; name: string; patientCount: number; screeningCount: number; members: Array<{ clinicianId: string; displayName: string | null }> } | null> {
    const org = (await this.db.query<{ name: string }>(`select name from organizations where id = $1`, [orgId])).rows[0];
    if (!org) return null;
    const counts = (await this.db.query<{ patients: string; screenings: string }>(
      `select (select count(*) from patients where org_id = $1) as patients,
              (select count(*) from clinic_screenings where org_id = $1 and status = 'completed') as screenings`,
      [orgId],
    )).rows[0]!;
    const members = (
      await this.db.query<{ clinician_id: string; display_name: string | null }>(
        `select co.clinician_id, cp.display_name
           from clinician_org co left join clinician_profiles cp on cp.clinician_id = co.clinician_id
          where co.org_id = $1 order by co.created_at asc`,
        [orgId],
      )
    ).rows.map((r) => ({ clinicianId: r.clinician_id, displayName: r.display_name ?? null }));
    return { id: orgId, name: org.name, patientCount: Number(counts.patients), screeningCount: Number(counts.screenings), members };
  }

  /** Rename the caller's organization (org self-management). The name is not PHI. */
  async renameOrg(orgId: string, name: string): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(`update organizations set name = $2 where id = $1 returning id`, [orgId, name]);
    return rows.length > 0;
  }

  /** A clinician's own profile (display name / credentials / license), or null if unset. */
  async getClinicianProfile(clinicianId: string): Promise<{ displayName: string | null; credentials: string | null; licenseNo: string | null } | null> {
    const { rows } = await this.db.query<{ display_name: string | null; credentials: string | null; license_no: string | null }>(
      `select display_name, credentials, license_no from clinician_profiles where clinician_id = $1`,
      [clinicianId],
    );
    const r = rows[0];
    return r ? { displayName: r.display_name, credentials: r.credentials, licenseNo: r.license_no } : null;
  }

  /** Upsert a clinician's own profile. */
  async setClinicianProfile(clinicianId: string, p: { displayName: string | null; credentials: string | null; licenseNo: string | null }): Promise<void> {
    await this.db.query(
      `insert into clinician_profiles (clinician_id, display_name, credentials, license_no, updated_at)
         values ($1, $2, $3, $4, now())
       on conflict (clinician_id) do update set
         display_name = excluded.display_name, credentials = excluded.credentials,
         license_no = excluded.license_no, updated_at = now()`,
      [clinicianId, p.displayName, p.credentials, p.licenseNo],
    );
  }

  /** Add a clinician to an organization (org_admin provisioning). Idempotent. */
  async addClinicianToOrg(clinicianId: string, orgId: string): Promise<void> {
    await this.db.query(
      `insert into clinician_org (clinician_id, org_id) values ($1, $2) on conflict do nothing`,
      [clinicianId, orgId],
    );
  }

  /** Remove a clinician from an organization. Returns whether a membership row was removed. */
  async removeClinicianFromOrg(clinicianId: string, orgId: string): Promise<boolean> {
    const { rows } = await this.db.query<{ clinician_id: string }>(
      `delete from clinician_org where clinician_id = $1 and org_id = $2 returning clinician_id`,
      [clinicianId, orgId],
    );
    return rows.length > 0;
  }

  // --- Registration (writes; service connection, org-scoped) ---------------------------------

  /**
   * Register a patient and mint their first screening. Patient-matching: if an MRN is given and a
   * patient with that MRN already exists in the organization, a new screening is added to THAT
   * patient (no duplicate) — the hospital-grade "match on MRN" behaviour. Otherwise a new patient
   * is created.
   */
  async create(input: {
    clinicianId: string;
    orgId: string;
    patientLabel: string;
    patientDob: string | null;
    mrn: string | null;
    token: string;
  }): Promise<ClinicScreening> {
    if (input.mrn) {
      const match = await this.db.query<{ id: string }>(
        `select id from patients where org_id = $1 and mrn = $2 limit 1`,
        [input.orgId, input.mrn],
      );
      if (match.rows[0]) {
        const screening = await this.createScreeningForPatient(match.rows[0].id, input.orgId, input.clinicianId, input.token);
        if (screening) return screening;
      }
    }
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `with p as (
         insert into patients (clinician_id, org_id, label, dob, mrn) values ($1, $5, $2, $3, $6) returning id
       )
       insert into clinic_screenings (clinician_id, org_id, patient_label, patient_dob, token, patient_id)
         select $1, $5, $2, $3, $4, p.id from p
       returning *`,
      [input.clinicianId, input.patientLabel, input.patientDob, input.token, input.orgId, input.mrn],
    );
    return mapRow(rows[0]!);
  }

  /** Re-invite: mint a new screening for an existing patient in the caller's organization (joins
   *  their timeline). Null if the patient isn't in that org. */
  async createScreeningForPatient(patientId: string, orgId: string, clinicianId: string, token: string): Promise<ClinicScreening | null> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `insert into clinic_screenings (clinician_id, org_id, patient_label, patient_dob, token, patient_id)
         select $3, p.org_id, p.label, p.dob, $4, p.id
         from patients p where p.id = $1 and p.org_id = $2
       returning *`,
      [patientId, orgId, clinicianId, token],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  // --- Reads (rely on RLS org-scoping; run via withPrincipal) --------------------------------

  /** Patients visible to the caller (RLS: created-by-me OR in-my-org), each with latest + counts. */
  async listPatients(exec: TxClient): Promise<PatientSummary[]> {
    const { rows: pats } = await exec.query<PatientRow>(`select * from patients where archived = false`);
    const { rows: scrs } = await exec.query<ClinicScreeningRow>(`select * from clinic_screenings`);
    const byPatient = new Map<string, ClinicScreening[]>();
    for (const r of scrs) {
      const s = mapRow(r);
      const arr = byPatient.get(s.patientId) ?? [];
      arr.push(s);
      byPatient.set(s.patientId, arr);
    }
    const when = (s: ClinicScreening) => new Date(s.completedAt ?? s.createdAt).getTime();
    const brief = (s: ClinicScreening | undefined): ScreeningBrief | null =>
      s ? { id: s.id, status: s.status, result: s.result, createdAt: s.createdAt, completedAt: s.completedAt, token: s.token } : null;
    const out = pats.map((p) => {
      const list = (byPatient.get(p.id) ?? []).slice().sort((a, b) => when(b) - when(a));
      return {
        id: p.id,
        label: p.label,
        mrn: p.mrn,
        dob: p.dob,
        intervalDays: p.interval_days,
        createdAt: iso(p.created_at)!,
        screeningCount: list.length,
        completedCount: list.filter((s) => s.status === "completed").length,
        latest: brief(list[0]),
        latestCompleted: brief(list.find((s) => s.status === "completed")),
      } satisfies PatientSummary;
    });
    const activity = (p: PatientSummary) => new Date(p.latest?.completedAt ?? p.latest?.createdAt ?? p.createdAt).getTime();
    return out.sort((a, b) => activity(b) - activity(a));
  }

  /** A patient + their full screening timeline (oldest -> newest). RLS scopes visibility. */
  async getPatientDetail(patientId: string, exec: TxClient): Promise<{ patient: ClinicPatient; screenings: ClinicScreening[] } | null> {
    const { rows: pats } = await exec.query<PatientRow>(`select * from patients where id = $1`, [patientId]);
    if (!pats[0]) return null;
    const p = pats[0];
    const { rows: scrs } = await exec.query<ClinicScreeningRow>(
      `select * from clinic_screenings where patient_id = $1 order by created_at asc`,
      [patientId],
    );
    return {
      patient: {
        id: p.id, clinicianId: p.clinician_id, orgId: p.org_id, mrn: p.mrn, label: p.label, dob: p.dob,
        intervalDays: p.interval_days, archived: p.archived, createdAt: iso(p.created_at)!,
        consentWithdrawnAt: iso(p.consent_withdrawn_at),
        disposition: p.disposition ?? null, dispositionNote: p.disposition_note ?? null, dispositionAt: iso(p.disposition_at),
      },
      screenings: scrs.map(mapRow),
    };
  }

  /** All screenings joined with their patient fields (mrn/disposition/consent), for the data export.
   *  RLS-scoped when run via withPrincipal. Includes the raw consent jsonb (not on ClinicScreening). */
  async listExportRows(exec: TxClient): Promise<ClinicExportRow[]> {
    const { rows } = await exec.query<ClinicScreeningRow & { mrn: string | null; disposition: string | null; consent_withdrawn_at: string | Date | null; consent: unknown }>(
      `select s.*, p.mrn, p.disposition, p.consent_withdrawn_at
         from clinic_screenings s join patients p on p.id = s.patient_id
        order by p.label asc, coalesce(s.completed_at, s.created_at) asc`,
    );
    return rows.map((r) => ({
      ...mapRow(r),
      mrn: r.mrn ?? null,
      disposition: r.disposition ?? null,
      consentWithdrawnAt: iso(r.consent_withdrawn_at),
      consent: r.consent ?? null,
    }));
  }

  async listScreenings(exec: TxClient): Promise<ClinicScreening[]> {
    const { rows } = await exec.query<ClinicScreeningRow>(`select * from clinic_screenings order by created_at desc`);
    return rows.map(mapRow);
  }

  async getScreeningById(id: string, exec: TxClient): Promise<ClinicScreening | null> {
    const { rows } = await exec.query<ClinicScreeningRow>(`select * from clinic_screenings where id = $1`, [id]);
    return rows[0] ? mapRow(rows[0]) : null;
  }

  // --- Mutations (writes; service connection, org-scoped) ------------------------------------

  /** Set/clear a patient's retest-cadence override, scoped to the caller's organization. */
  async setPatientInterval(patientId: string, orgId: string, intervalDays: number | null): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update patients set interval_days = $3 where id = $1 and org_id = $2 returning id`,
      [patientId, orgId, intervalDays],
    );
    return rows.length > 0;
  }

  /** Delete patients (and their screenings, via cascade), scoped to the caller's organization. */
  async deletePatientsByIdsForOrg(ids: string[], orgId: string): Promise<number> {
    if (!ids.length) return 0;
    const { rows } = await this.db.query<{ id: string }>(
      `delete from patients where org_id = $1 and id = any($2::uuid[]) returning id`,
      [orgId, ids],
    );
    return rows.length;
  }

  /** Delete screenings by id, scoped to the caller's organization. */
  async deleteScreeningsByIdsForOrg(ids: string[], orgId: string): Promise<number> {
    if (!ids.length) return 0;
    const { rows } = await this.db.query<{ id: string }>(
      `delete from clinic_screenings where org_id = $1 and id = any($2::uuid[]) returning id`,
      [orgId, ids],
    );
    return rows.length;
  }

  /** GDPR: record that a patient has withdrawn consent (org-scoped). Returns whether it matched. */
  async withdrawConsent(patientId: string, orgId: string): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update patients set consent_withdrawn_at = now()
        where id = $1 and org_id = $2 and consent_withdrawn_at is null returning id`,
      [patientId, orgId],
    );
    return rows.length > 0;
  }

  /** Patients in an org whose latest completed screening is older than their retest interval
   *  (override `interval_days`, else `defaultIntervalDays`). Drives retest-due reminders. */
  async listDuePatientsForOrg(orgId: string, defaultIntervalDays: number): Promise<Array<{ id: string; clinicianId: string }>> {
    const { rows } = await this.db.query<{ id: string; clinician_id: string }>(
      `select p.id, p.clinician_id
         from patients p
        where p.org_id = $1 and p.archived = false
          and (select max(coalesce(s.completed_at, s.created_at))
                 from clinic_screenings s
                where s.patient_id = p.id and s.status = 'completed')
              < now() - (coalesce(p.interval_days, $2)::int * interval '1 day')`,
      [orgId, defaultIntervalDays],
    );
    return rows.map((r) => ({ id: r.id, clinicianId: r.clinician_id }));
  }

  /** Record the clinician's disposition (reassured/invited) for a patient. Org-scoped. The labeled
   *  outcome the calibration loop consumes + the visit-reduction metric. */
  async setDisposition(patientId: string, orgId: string, clinicianId: string, disposition: string, note: string | null): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update patients set disposition = $3, disposition_note = $4, disposition_by = $5, disposition_at = now()
        where id = $1 and org_id = $2 returning id`,
      [patientId, orgId, disposition, note, clinicianId],
    );
    return rows.length > 0;
  }

  /** Read the answers + engine result of a patient's latest completed screening. Org-scoped. Used by the
   *  informant-AD8 endpoint to compute the self-vs-informant awareness discrepancy against the stored
   *  self-report before persisting it (the engine math lives in the server layer, not here). */
  async getLatestCompletedScreeningPayload(patientId: string, orgId: string): Promise<{ answers: unknown; result: unknown } | null> {
    const { rows } = await this.db.query<{ answers: unknown; result: unknown }>(
      `select s.answers, s.result from clinic_screenings s join patients p on p.id = s.patient_id
        where s.patient_id = $1 and p.org_id = $2 and s.status = 'completed'
        order by coalesce(s.completed_at, s.created_at) desc limit 1`,
      [patientId, orgId],
    );
    return rows[0] ?? null;
  }

  /** Completed screenings in an org that can be re-scored (answers present). Service connection; the caller
   *  resolves the org from the authenticated clinician, so this is org-scoped. Used by the cognitive-profile
   *  backfill endpoint to bring EXISTING screenings up to a new engine output. */
  async listCompletedForRescore(orgId: string): Promise<Array<{ id: string; token: string; patientDob: string | null; answers: unknown }>> {
    const { rows } = await this.db.query<{ id: string; token: string; patientDob: string | null; answers: unknown }>(
      `select id, token, patient_dob as "patientDob", answers from clinic_screenings
        where org_id = $1 and status = 'completed' and answers is not null`,
      [orgId],
    );
    return rows;
  }

  /** ADDITIVELY set result.cognitiveProfile on one completed screening (org-scoped) via jsonb_set — NEVER a
   *  full overwrite. Tier/zone and any clinician-entered keys (informant AD8, workup, disposition) are left
   *  untouched, so the backfill only makes the new panel appear. `profile` is the engine output (or null for
   *  a rule-out). Idempotent. */
  async backfillCognitiveProfile(screeningId: string, orgId: string, profile: unknown): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update clinic_screenings
          set result = jsonb_set(coalesce(result, '{}'::jsonb), '{cognitiveProfile}', $3::jsonb, true)
        where id = $1 and org_id = $2 and status = 'completed'
        returning id`,
      [screeningId, orgId, JSON.stringify(profile ?? null)],
    );
    return rows.length > 0;
  }

  /** Attach a clinician-recorded informant AD8 to the patient's latest completed screening, namespaced
   *  under result.informant (kept clearly separate from the deterministic engine output). Org-scoped.
   *  AD8 is an INFORMANT instrument — entered by the clinician from the informant interview, not the
   *  patient — and is NOT fused into the tier (informant concern already sits in the pre-test prior).
   *  `extra` optionally patches additional top-level result keys in the SAME update (the server layer
   *  passes the engine-computed insightDiscrepancy + the flipped worriedWell); keys are bound params,
   *  never concatenated, so they cannot inject. */
  async recordInformantAd8(patientId: string, orgId: string, ad8: unknown, extra?: Record<string, unknown>): Promise<boolean> {
    const params: unknown[] = [patientId, orgId, JSON.stringify({ ad8 })];
    let expr = `jsonb_set(coalesce(result, '{}'::jsonb), '{informant}', $3::jsonb, true)`;
    for (const [key, val] of Object.entries(extra ?? {})) {
      params.push(key);
      const pathIdx = params.length;
      params.push(JSON.stringify(val));
      const valIdx = params.length;
      expr = `jsonb_set(${expr}, ARRAY[$${pathIdx}]::text[], $${valIdx}::jsonb, true)`;
    }
    const { rows } = await this.db.query<{ id: string }>(
      `update clinic_screenings
          set result = ${expr}
        where id = (
          select s.id from clinic_screenings s join patients p on p.id = s.patient_id
           where s.patient_id = $1 and p.org_id = $2 and s.status = 'completed'
           order by coalesce(s.completed_at, s.created_at) desc limit 1
        )
        returning id`,
      params,
    );
    return rows.length > 0;
  }

  /** Attach the clinician's CLINICAL WORKUP (reversible-cause bloods, an imaging REPORT reference, and a
   *  coarse outcome) to the patient's latest completed screening, under result.workup. Org-scoped. Imaging
   *  is reference-only (never ingested/analyzed); nothing here is used by the scoring engine. */
  async recordWorkup(patientId: string, orgId: string, workup: unknown): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update clinic_screenings
          set result = jsonb_set(coalesce(result, '{}'::jsonb), '{workup}', $3::jsonb, true)
        where id = (
          select s.id from clinic_screenings s join patients p on p.id = s.patient_id
           where s.patient_id = $1 and p.org_id = $2 and s.status = 'completed'
           order by coalesce(s.completed_at, s.created_at) desc limit 1
        )
        returning id`,
      [patientId, orgId, JSON.stringify(workup)],
    );
    return rows.length > 0;
  }

  /**
   * Backend CALIBRATION-job read (the calibration loop). Returns every completed screening that carries
   * a LABELED workup outcome, as `{ result, outcome }`. Runs on the SERVICE connection and is
   * deliberately cross-org — like the audit log and `calibration_samples`, calibration is trusted
   * backend work, NOT a principal-scoped route; there is no HTTP surface for it. Only labeled outcomes
   * are returned ('pending' / absent / empty are excluded); the caller maps ONLY the per-signal
   * outcomes + the label into `calibration_samples` (de-identified — no patient/org id, no free text).
   *
   * SECONDARY-USE GATE (GDPR Art. 9): fitting/validating the tool on outcomes is secondary processing,
   * so only screenings whose patient EXPLICITLY opted into secondary use (`consent.secondaryUse = true`)
   * and who have NOT withdrawn consent (`patients.consent_withdrawn_at is null`) are eligible. The
   * absence of an opt-in excludes the row (fail-closed) — the service connection bypasses RLS, so this
   * consent filter is the only gate.
   */
  async listWorkupOutcomesForCalibration(): Promise<Array<{ result: unknown; outcome: string }>> {
    const { rows } = await this.db.query<{ result: unknown; outcome: string }>(
      `select s.result, s.result->'workup'->>'outcome' as outcome
         from clinic_screenings s
         join patients p on p.id = s.patient_id
        where s.status = 'completed'
          and s.result->'workup'->>'outcome' is not null
          and s.result->'workup'->>'outcome' not in ('', 'pending')
          and (s.consent->>'secondaryUse')::boolean is true
          and p.consent_withdrawn_at is null`,
    );
    return rows;
  }

  /** Retention: delete completed screenings older than `before` in an org. Returns how many. */
  async purgeOldScreenings(orgId: string, before: string): Promise<number> {
    const { rows } = await this.db.query<{ id: string }>(
      `delete from clinic_screenings
        where org_id = $1 and status = 'completed' and coalesce(completed_at, created_at) < $2
      returning id`,
      [orgId, before],
    );
    return rows.length;
  }

  // --- Patient-side (token-gated; no clinician/org context) ----------------------------------

  /** Load an open screening by its token (no clinician scoping — the token is the key). */
  async getByToken(token: string): Promise<ClinicScreening | null> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `select * from clinic_screenings where token = $1`,
      [token],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /** Persist the patient's consent record (incl. the audioRecording biometric opt-in) EARLY — when they
   *  accept consent, before any spoken task — so the audio routes can enforce audio-storage consent at
   *  the data layer (audit H1), not just trust client JS. Only matches an invited (not completed) token;
   *  the final consent record overwrites this at complete(). Returns whether a row matched. */
  async recordScreeningConsent(token: string, consent: unknown): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update clinic_screenings set consent = $2::jsonb
         where token = $1 and status <> 'completed' returning id`,
      [token, JSON.stringify(consent)],
    );
    return rows.length > 0;
  }

  /** Record answers + the engine result + the patient's versioned GDPR consent, and mark complete. */
  async complete(token: string, answers: unknown, result: unknown, consent: unknown): Promise<void> {
    await this.db.query(
      `update clinic_screenings
          set answers = $2::jsonb, result = $3::jsonb, consent = $4::jsonb, status = 'completed', completed_at = now()
        where token = $1 and status <> 'completed'`,
      [token, JSON.stringify(answers), JSON.stringify(result), consent == null ? null : JSON.stringify(consent)],
    );
  }
}

interface ClinicScreeningRow {
  id: string;
  clinician_id: string;
  org_id: string | null;
  patient_id: string;
  patient_label: string;
  patient_dob: string | null;
  token: string;
  status: string;
  answers: unknown | null;
  result: unknown | null;
  created_at: string | Date;
  completed_at: string | Date | null;
  consent: unknown | null;
}

interface PatientRow {
  id: string;
  clinician_id: string;
  org_id: string | null;
  mrn: string | null;
  label: string;
  dob: string | null;
  interval_days: number | null;
  archived: boolean;
  created_at: string | Date;
  consent_withdrawn_at: string | Date | null;
  disposition: string | null;
  disposition_note: string | null;
  disposition_at: string | Date | null;
}

const iso = (v: string | Date | null): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

function mapRow(r: ClinicScreeningRow): ClinicScreening {
  return {
    id: r.id,
    clinicianId: r.clinician_id,
    orgId: r.org_id,
    patientId: r.patient_id,
    patientLabel: r.patient_label,
    patientDob: r.patient_dob,
    token: r.token,
    status: r.status === "completed" ? "completed" : "invited",
    answers: r.answers,
    result: r.result,
    createdAt: iso(r.created_at)!,
    completedAt: iso(r.completed_at),
    consent: r.consent ?? null,
  };
}
