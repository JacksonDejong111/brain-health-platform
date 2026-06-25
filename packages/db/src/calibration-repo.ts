import type { CalibrationSample, CalibrationStore, SignalOutcome } from "@dp/contracts";
import type { DbClient } from "./client.js";

/**
 * Calibration dataset persistence (the calibration loop). Backend-only — `calibration_samples`
 * has no app-role grant, so this is reachable only through the trusted service connection /
 * offline calibration job, never as a principal.
 */
export class PgCalibrationRepo implements CalibrationStore {
  constructor(private readonly db: DbClient) {}

  async add(sample: CalibrationSample): Promise<void> {
    await this.db.query(
      `insert into calibration_samples (source, reference_standard, case_status, signals)
         values ($1, $2, $3, $4::jsonb)`,
      [sample.source ?? null, sample.referenceStandard, sample.caseStatus, JSON.stringify(sample.signals ?? {})],
    );
  }

  async all(): Promise<CalibrationSample[]> {
    const res = await this.db.query<{
      source: string | null;
      reference_standard: string;
      case_status: boolean;
      signals: Record<string, SignalOutcome>;
    }>(`select source, reference_standard, case_status, signals from calibration_samples`);
    return res.rows.map((r) => ({
      caseStatus: r.case_status,
      referenceStandard: r.reference_standard,
      signals: r.signals ?? {},
      source: r.source ?? undefined,
    }));
  }

  async count(): Promise<number> {
    const res = await this.db.query<{ n: number }>(`select count(*)::int as n from calibration_samples`);
    return res.rows[0]?.n ?? 0;
  }
}
