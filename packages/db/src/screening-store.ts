import type {
  Intake,
  ScreeningCreate,
  ScreeningRecord,
  ScreeningResultUpdate,
  ScreeningStore,
  Target,
  Test,
  Tier,
} from "@dp/contracts";
import type { DbClient } from "./client.js";

interface ScreeningRow {
  id: string;
  participant_id: string;
  intake: Intake;
  target: Target;
  test: Test;
  pretest_prob: number | string;
  test_positive: boolean | null;
  posttest_prob: number | string | null;
  routed_tier: number | null;
  low_confidence: boolean;
  mood_flag: boolean;
  status: "awaiting_test" | "scored";
}

function mapRow(r: ScreeningRow): ScreeningRecord {
  return {
    id: r.id,
    participantId: r.participant_id,
    intake: r.intake,
    target: r.target,
    test: r.test,
    pretestProb: Number(r.pretest_prob),
    testPositive: r.test_positive,
    posttestProb: r.posttest_prob === null ? null : Number(r.posttest_prob),
    tier: r.routed_tier === null ? null : (r.routed_tier as Tier),
    lowConfidence: r.low_confidence,
    moodFlag: r.mood_flag,
    status: r.status,
  };
}

/**
 * Postgres-backed screening store (system-arch §3 Datastore). Creating a
 * screening also creates the linked `participants` row carrying the intake risk
 * profile and pre-test probability (longitudinal-data-model §3 participants).
 */
export class PgScreeningStore implements ScreeningStore {
  constructor(private readonly db: DbClient) {}

  async create(input: ScreeningCreate): Promise<ScreeningRecord> {
    // A person is one participant: converge with the chat front door's ensureParticipant
    // (keyed by auth_user_id). Re-intake updates the same row rather than duplicating it.
    // A null auth_user_id never conflicts (partial index) and inserts a fresh row.
    const participant = await this.db.query<{ id: string }>(
      `insert into participants
         (tenant_id, auth_user_id, age_band, education_years, target, intake_pretest_prob,
          monitoring_status, informant_present)
       values ($1, $2, $3, $4, $5, $6, 'baseline', $7)
       on conflict (auth_user_id) where auth_user_id is not null
       do update set
         tenant_id = excluded.tenant_id,
         age_band = excluded.age_band,
         education_years = excluded.education_years,
         target = excluded.target,
         intake_pretest_prob = excluded.intake_pretest_prob,
         informant_present = excluded.informant_present
       returning id`,
      [
        input.tenantId,
        input.authUserId,
        input.ageBand,
        input.educationYears,
        input.target,
        input.pretestProb,
        input.informantPresent,
      ],
    );
    const participantId = participant.rows[0]!.id;

    const inserted = await this.db.query<ScreeningRow>(
      `insert into screening_results
         (participant_id, config_version, intake, target, test, pretest_prob,
          low_confidence, mood_flag, status)
       values ($1, $2, $3::jsonb, $4, $5, $6, $7, $8, 'awaiting_test')
       returning *`,
      [
        participantId,
        input.configVersion,
        JSON.stringify(input.intake),
        input.target,
        input.test,
        input.pretestProb,
        input.lowConfidence,
        input.moodFlag,
      ],
    );
    return mapRow(inserted.rows[0]!);
  }

  async get(id: string): Promise<ScreeningRecord | undefined> {
    const res = await this.db.query<ScreeningRow>(
      `select * from screening_results where id = $1`,
      [id],
    );
    const row = res.rows[0];
    return row ? mapRow(row) : undefined;
  }

  async recordResult(
    id: string,
    update: ScreeningResultUpdate,
  ): Promise<ScreeningRecord | undefined> {
    const res = await this.db.query<ScreeningRow>(
      `update screening_results
          set test_positive = $2, posttest_prob = $3, routed_tier = $4, status = 'scored'
        where id = $1
      returning *`,
      [id, update.testPositive, update.posttestProb, update.tier],
    );
    const row = res.rows[0];
    if (!row) return undefined;

    // Tier 0/1 enroll in longitudinal monitoring; Tier 2/3 route to care (arch §4.1, §6).
    await this.db.query(
      `update participants set monitoring_status = $2 where id = $1`,
      [row.participant_id, update.tier >= 2 ? "routed" : "baseline"],
    );

    return mapRow(row);
  }
}
