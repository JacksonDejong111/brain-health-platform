import type { CalibrationSample, CalibrationStore } from "@dp/contracts";
import { fitCalibration, type CalibrationReport } from "@dp/scoring";
import { workupToCalibrationSample } from "./calibration-sample.js";

/**
 * The calibration loop, closed end-to-end for the PROSPECTIVE arm.
 *
 * The clinician's workup outcome is already persisted on the screening (the source of truth); this
 * job CONSUMES those stored labels — it maps each labeled screening to a de-identified
 * {@link CalibrationSample}, materializes the whole prospective set (idempotently — see
 * `replaceProspective`), and runs the real `fitCalibration` fitter over the full dataset (prospective
 * + any externally-labeled samples). The result is a SHADOW CANDIDATE: measured priors/LRs that a
 * reviewer compares against the placeholders and signs off on before they are ever applied. Nothing
 * here mutates the live scoring config (CLAUDE.md: never auto-applied).
 *
 * There is deliberately NO HTTP route for this — it reads across all orgs, which is trusted backend
 * work (like the audit log), so it runs from the `calibrate` CLI / an offline job on the service
 * connection, never as a principal.
 */
export interface WorkupOutcomeSource {
  listWorkupOutcomesForCalibration(): Promise<Array<{ result: unknown; outcome: string }>>;
}

export interface ProspectiveCalibrationStore extends CalibrationStore {
  replaceProspective(samples: CalibrationSample[]): Promise<void>;
}

export interface RefreshResult {
  /** Labeled screenings read from the clinic store. */
  scanned: number;
  /** Samples actually written (scanned minus any with no usable signal). */
  materialized: number;
  /** The shadow-candidate fit over the FULL calibration dataset (prospective + other sources). */
  report: CalibrationReport;
}

export async function refreshProspectiveCalibration(
  outcomes: WorkupOutcomeSource,
  store: ProspectiveCalibrationStore,
): Promise<RefreshResult> {
  const rows = await outcomes.listWorkupOutcomesForCalibration();
  const samples = rows
    .map((r) => workupToCalibrationSample(r.result, r.outcome))
    .filter((s): s is CalibrationSample => s !== null);
  await store.replaceProspective(samples);
  const report = fitCalibration(await store.all());
  return { scanned: rows.length, materialized: samples.length, report };
}
