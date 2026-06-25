import type { DbClient } from "@dp/db";

/**
 * DEV-ONLY seed: populates the database with demo data so the employer dashboard and clinician
 * portal show real content for a look-through. Uses the trusted service connection (bypasses
 * RLS). Idempotent — it clears and rewrites the demo tenant's participants each run.
 *
 * Matches the dev-shim identities the static clients use: tenant 2222… (employee + employer),
 * clinician id "clinician-001". Never registered in production.
 */
const TENANT = "22222222-2222-2222-2222-222222222222";
const CLINICIAN = "clinician-001";

interface SeedPerson {
  ageBand: string;
  status: string; // monitoring_status
  tier: number;
  posttest: number;
  consent: boolean; // shared with CLINICIAN?
  declines: number;
  safety: { category: string; stop: boolean }[];
  sessions: number;
}

const PEOPLE: SeedPerson[] = [
  { ageBand: "75-79", status: "routed", tier: 3, posttest: 0.66, consent: true, declines: 1, safety: [{ category: "self_harm", stop: true }, { category: "dependent_care", stop: false }], sessions: 3 },
  { ageBand: "80-84", status: "active", tier: 3, posttest: 0.71, consent: true, declines: 2, safety: [{ category: "mood_distress", stop: false }], sessions: 4 },
  { ageBand: "70-74", status: "active", tier: 1, posttest: 0.22, consent: true, declines: 0, safety: [{ category: "operating_safety", stop: false }], sessions: 2 },
  { ageBand: "85+", status: "active", tier: 1, posttest: 0.18, consent: true, declines: 0, safety: [{ category: "substance_medication", stop: false }], sessions: 2 },
  { ageBand: "65-69", status: "baseline", tier: 0, posttest: 0.04, consent: false, declines: 0, safety: [], sessions: 1 },
  { ageBand: "60-64", status: "baseline", tier: 0, posttest: 0.05, consent: false, declines: 0, safety: [], sessions: 1 },
];

export async function seedDev(db: DbClient): Promise<Record<string, unknown>> {
  await db.query(`insert into tenants (id, name) values ($1, 'Demo Co') on conflict (id) do nothing`, [TENANT]);
  // Idempotent reset: cascades to screening_results/sessions/decline_events/consent/safety_flags.
  await db.query(`delete from participants where tenant_id = $1`, [TENANT]);

  let consented = 0;
  let sessions = 0;
  for (const p of PEOPLE) {
    const pid = (
      await db.query<{ id: string }>(
        `insert into participants (tenant_id, age_band, monitoring_status, informant_present)
           values ($1, $2, $3, true) returning id`,
        [TENANT, p.ageBand, p.status],
      )
    ).rows[0]!.id;

    await db.query(
      `insert into screening_results (participant_id, intake, target, test, pretest_prob, posttest_prob, routed_tier, status, test_positive)
         values ($1, '{}'::jsonb, 'dementia', 'mini_cog', $2, $3, $4, 'scored', $5)`,
      [pid, Math.max(0.03, p.posttest * 0.4), p.posttest, p.tier, p.tier >= 1],
    );

    for (let i = 0; i < p.sessions; i++) {
      await db.query(
        `insert into sessions (participant_id, sequence_index, phase, quality_status) values ($1, $2, 'monitoring', 'valid')`,
        [pid, i + 1],
      );
      sessions++;
    }

    if (p.declines > 0) {
      await db.query(
        `insert into decline_events (participant_id, method, composite_z, confirming_sessions, status, routed_tier)
           values ($1, 'rci', $2, '{}'::uuid[], 'open', $3)`,
        [pid, -2.0 - p.declines * 0.3, p.tier],
      );
    }

    for (const s of p.safety) {
      await db.query(
        `insert into safety_flags (participant_id, category, source, stop_intake) values ($1, $2, 'deterministic', $3)
           on conflict (participant_id, category) do nothing`,
        [pid, s.category, s.stop],
      );
    }

    if (p.consent) {
      await db.query(
        `insert into consent_records (participant_id, scope, consent_text, recipient)
           values ($1, 'clinician_share', 'Demo consent to share with the care team.', $2)`,
        [pid, CLINICIAN],
      );
      consented++;
    }
  }

  return {
    ok: true,
    tenant: TENANT,
    clinician: CLINICIAN,
    enrolled: PEOPLE.length,
    consentedToClinician: consented,
    sessions,
    note: "Refresh /employer (dev tenant 2222…) and /clinician-app (dev clinician-001).",
  };
}
