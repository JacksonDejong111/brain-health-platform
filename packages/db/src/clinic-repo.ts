import type { DbClient, TxClient } from "./client.js";

/** A clinic screening row (doctor + patient clinical flow). */
export interface ClinicScreening {
  id: string;
  clinicianId: string;
  patientId: string;
  patientLabel: string;
  patientDob: string | null;
  token: string;
  status: "invited" | "completed";
  answers: unknown | null;
  result: unknown | null;
  createdAt: string;
  completedAt: string | null;
}

/** A patient — groups repeat screenings into one timeline for longitudinal monitoring. */
export interface ClinicPatient {
  id: string;
  clinicianId: string;
  label: string;
  dob: string | null;
  intervalDays: number | null; // clinician override for retest cadence; null = band default
  archived: boolean;
  createdAt: string;
}

/** A patient plus their latest screening + counts (for the dashboard list). */
export interface PatientSummary {
  id: string;
  label: string;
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
export interface ScreeningBrief {
  id: string;
  status: "invited" | "completed";
  result: unknown | null;
  createdAt: string;
  completedAt: string | null;
  token: string;
}

/**
 * Persistence for the clinical product. The tables are under RLS (migration 0014): the clinician
 * role can SELECT only its own rows; employer/employee get zero privilege. READ methods accept an
 * optional `exec` executor so callers can run them AS the clinician via `withPrincipal` — then the
 * data layer (RLS), not just the in-handler `clinician_id` filter, enforces scoping (defense in
 * depth). WRITE methods stay on the trusted service connection (SELECT-only grant model); the
 * patient step is gated by the unguessable token.
 */
export class PgClinicRepo {
  constructor(private readonly db: DbClient) {}

  /** Register a NEW patient and mint their first screening in one shot (1:1 to start). */
  async create(input: {
    clinicianId: string;
    patientLabel: string;
    patientDob: string | null;
    token: string;
  }): Promise<ClinicScreening> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `with p as (
         insert into patients (clinician_id, label, dob) values ($1, $2, $3) returning id
       )
       insert into clinic_screenings (clinician_id, patient_label, patient_dob, token, patient_id)
         select $1, $2, $3, $4, p.id from p
       returning *`,
      [input.clinicianId, input.patientLabel, input.patientDob, input.token],
    );
    return mapRow(rows[0]!);
  }

  /** Re-invite: mint a new screening for an EXISTING patient (joins their timeline). Null if the
   *  patient isn't this clinician's. */
  async createScreeningForPatient(patientId: string, clinicianId: string, token: string): Promise<ClinicScreening | null> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `insert into clinic_screenings (clinician_id, patient_label, patient_dob, token, patient_id)
         select p.clinician_id, p.label, p.dob, $3, p.id
         from patients p where p.id = $1 and p.clinician_id = $2
       returning *`,
      [patientId, clinicianId, token],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /** Patients for the dashboard list, each with their latest screening + counts. */
  async listPatientsByClinician(clinicianId: string, exec: TxClient = this.db): Promise<PatientSummary[]> {
    const { rows: pats } = await exec.query<PatientRow>(
      `select * from patients where clinician_id = $1 and archived = false`,
      [clinicianId],
    );
    const { rows: scrs } = await exec.query<ClinicScreeningRow>(
      `select * from clinic_screenings where clinician_id = $1`,
      [clinicianId],
    );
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
        dob: p.dob,
        intervalDays: p.interval_days,
        createdAt: iso(p.created_at)!,
        screeningCount: list.length,
        completedCount: list.filter((s) => s.status === "completed").length,
        latest: brief(list[0]),
        latestCompleted: brief(list.find((s) => s.status === "completed")),
      } satisfies PatientSummary;
    });
    // Most-recently-active patients first.
    const activity = (p: PatientSummary) => new Date(p.latest?.completedAt ?? p.latest?.createdAt ?? p.createdAt).getTime();
    return out.sort((a, b) => activity(b) - activity(a));
  }

  /** A patient + their full screening timeline (oldest -> newest), scoped to the clinician. */
  async getPatientDetail(patientId: string, clinicianId: string, exec: TxClient = this.db): Promise<{ patient: ClinicPatient; screenings: ClinicScreening[] } | null> {
    const { rows: pats } = await exec.query<PatientRow>(
      `select * from patients where id = $1 and clinician_id = $2`,
      [patientId, clinicianId],
    );
    if (!pats[0]) return null;
    const p = pats[0];
    const { rows: scrs } = await exec.query<ClinicScreeningRow>(
      `select * from clinic_screenings where patient_id = $1 order by created_at asc`,
      [patientId],
    );
    return {
      patient: { id: p.id, clinicianId: p.clinician_id, label: p.label, dob: p.dob, intervalDays: p.interval_days, archived: p.archived, createdAt: iso(p.created_at)! },
      screenings: scrs.map(mapRow),
    };
  }

  /** Set/clear a patient's retest-cadence override (null = use the band default). Scoped. */
  async setPatientInterval(patientId: string, clinicianId: string, intervalDays: number | null): Promise<boolean> {
    const { rows } = await this.db.query<{ id: string }>(
      `update patients set interval_days = $3 where id = $1 and clinician_id = $2 returning id`,
      [patientId, clinicianId, intervalDays],
    );
    return rows.length > 0;
  }

  /** Delete patients (and their screenings, via ON DELETE CASCADE), scoped to the clinician. */
  async deletePatientsByIdsForClinician(ids: string[], clinicianId: string): Promise<number> {
    if (!ids.length) return 0;
    const { rows } = await this.db.query<{ id: string }>(
      `delete from patients where clinician_id = $1 and id = any($2::uuid[]) returning id`,
      [clinicianId, ids],
    );
    return rows.length;
  }

  async listByClinician(clinicianId: string, exec: TxClient = this.db): Promise<ClinicScreening[]> {
    const { rows } = await exec.query<ClinicScreeningRow>(
      `select * from clinic_screenings where clinician_id = $1 order by created_at desc`,
      [clinicianId],
    );
    return rows.map(mapRow);
  }

  async getByIdForClinician(id: string, clinicianId: string, exec: TxClient = this.db): Promise<ClinicScreening | null> {
    const { rows } = await exec.query<ClinicScreeningRow>(
      `select * from clinic_screenings where id = $1 and clinician_id = $2`,
      [id, clinicianId],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /** Delete screenings by id, scoped to the clinician (rows owned by others are silently ignored). Returns how many were removed. */
  async deleteByIdsForClinician(ids: string[], clinicianId: string): Promise<number> {
    if (!ids.length) return 0;
    const { rows } = await this.db.query<{ id: string }>(
      `delete from clinic_screenings where clinician_id = $1 and id = any($2::uuid[]) returning id`,
      [clinicianId, ids],
    );
    return rows.length;
  }

  /** Patient-side: load an open screening by its token (no clinician scoping — the token is the key). */
  async getByToken(token: string): Promise<ClinicScreening | null> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `select * from clinic_screenings where token = $1`,
      [token],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  }

  /** Patient-side: record answers + the engine result and mark complete. */
  async complete(token: string, answers: unknown, result: unknown): Promise<void> {
    await this.db.query(
      `update clinic_screenings
          set answers = $2::jsonb, result = $3::jsonb, status = 'completed', completed_at = now()
        where token = $1 and status <> 'completed'`,
      [token, JSON.stringify(answers), JSON.stringify(result)],
    );
  }
}

interface ClinicScreeningRow {
  id: string;
  clinician_id: string;
  patient_id: string;
  patient_label: string;
  patient_dob: string | null;
  token: string;
  status: string;
  answers: unknown | null;
  result: unknown | null;
  created_at: string | Date;
  completed_at: string | Date | null;
}

interface PatientRow {
  id: string;
  clinician_id: string;
  label: string;
  dob: string | null;
  interval_days: number | null;
  archived: boolean;
  created_at: string | Date;
}

const iso = (v: string | Date | null): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

function mapRow(r: ClinicScreeningRow): ClinicScreening {
  return {
    id: r.id,
    clinicianId: r.clinician_id,
    patientId: r.patient_id,
    patientLabel: r.patient_label,
    patientDob: r.patient_dob,
    token: r.token,
    status: r.status === "completed" ? "completed" : "invited",
    answers: r.answers,
    result: r.result,
    createdAt: iso(r.created_at)!,
    completedAt: iso(r.completed_at),
  };
}
