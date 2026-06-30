import type { DbClient } from "./client.js";

/** A clinic screening row (doctor + patient clinical flow). */
export interface ClinicScreening {
  id: string;
  clinicianId: string;
  patientLabel: string;
  patientDob: string | null;
  token: string;
  status: "invited" | "completed";
  answers: unknown | null;
  result: unknown | null;
  createdAt: string;
  completedAt: string | null;
}

/**
 * Persistence for the clinical product. Uses the trusted service connection only — the table has
 * no app-role grants (backend-only, like audit_log), and the routes gate access in-handler:
 * a clinician reads rows where clinician_id matches their token claim; the patient step is gated
 * by the unguessable token. RLS hardening can be layered on later without changing this surface.
 */
export class PgClinicRepo {
  constructor(private readonly db: DbClient) {}

  async create(input: {
    clinicianId: string;
    patientLabel: string;
    patientDob: string | null;
    token: string;
  }): Promise<ClinicScreening> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `insert into clinic_screenings (clinician_id, patient_label, patient_dob, token)
         values ($1, $2, $3, $4)
       returning *`,
      [input.clinicianId, input.patientLabel, input.patientDob, input.token],
    );
    return mapRow(rows[0]!);
  }

  async listByClinician(clinicianId: string): Promise<ClinicScreening[]> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
      `select * from clinic_screenings where clinician_id = $1 order by created_at desc`,
      [clinicianId],
    );
    return rows.map(mapRow);
  }

  async getByIdForClinician(id: string, clinicianId: string): Promise<ClinicScreening | null> {
    const { rows } = await this.db.query<ClinicScreeningRow>(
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
  patient_label: string;
  patient_dob: string | null;
  token: string;
  status: string;
  answers: unknown | null;
  result: unknown | null;
  created_at: string | Date;
  completed_at: string | Date | null;
}

const iso = (v: string | Date | null): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

function mapRow(r: ClinicScreeningRow): ClinicScreening {
  return {
    id: r.id,
    clinicianId: r.clinician_id,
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
