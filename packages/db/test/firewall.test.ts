import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPgliteClient, migrate, type DbClient } from "../src/index.js";

/**
 * THE CONFIDENTIALITY FIREWALL TESTS (CLAUDE.md constraint 1 — the highest priority in
 * the system, and the most important tests in the codebase).
 *
 * Proven here against real Postgres (PGlite), exactly as it runs in Supabase:
 *   1. An employer principal CANNOT read any individual participant health row.
 *   2. An employer principal CAN read only the tenant-scoped aggregate view.
 *   3. A participant reads only their own rows.
 *   4. A clinician reads only consented referrals shared with them.
 *
 * Principals are simulated the way the trusted API/Supabase does it: `set role <app_role>`
 * + a `request.jwt.claims` GUC. The owner/service connection (used for seeding) bypasses
 * RLS — that is the backend/service-role path.
 */

// Fixed auth subjects (valid uuids — participants.auth_user_id is uuid).
const ALICE = "aaaaaaaa-0000-0000-0000-000000000001";
const BOB = "bbbbbbbb-0000-0000-0000-000000000002";
const CAROL = "cccccccc-0000-0000-0000-000000000003";

let db: DbClient;
let tenantA: string;
let tenantB: string;
let aliceId: string;
let bobId: string;
let carolId: string;

async function asPrincipal<T>(
  role: "app_employee" | "app_employer" | "app_clinician",
  claims: Record<string, string>,
  fn: () => Promise<T>,
): Promise<T> {
  await db.exec(`set role ${role}`);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify(claims)]);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role`);
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}

async function seedParticipant(tenantId: string, authSub: string | null): Promise<string> {
  const r = await db.query<{ id: string }>(
    `insert into participants (tenant_id, auth_user_id, age_band, target, monitoring_status)
     values ($1, $2, '70-74', 'mci', 'active') returning id`,
    [tenantId, authSub],
  );
  return r.rows[0]!.id;
}

async function seedScreening(participantId: string): Promise<void> {
  await db.query(
    `insert into screening_results
       (participant_id, intake, target, test, pretest_prob, low_confidence, mood_flag, status)
     values ($1, '{}'::jsonb, 'dementia', 'mini_cog', 0.2, false, false, 'scored')`,
    [participantId],
  );
}

beforeAll(async () => {
  db = createPgliteClient();
  await migrate(db);

  tenantA = (await db.query<{ id: string }>(`insert into tenants (name) values ('Acme') returning id`)).rows[0]!.id;
  tenantB = (await db.query<{ id: string }>(`insert into tenants (name) values ('Globex') returning id`)).rows[0]!.id;

  // Tenant A: 5 participants (>= the k-anonymity floor, so aggregates are not suppressed).
  aliceId = await seedParticipant(tenantA, ALICE);
  bobId = await seedParticipant(tenantA, BOB);
  await seedParticipant(tenantA, "dddddddd-0000-0000-0000-000000000004");
  await seedParticipant(tenantA, "eeeeeeee-0000-0000-0000-000000000005");
  await seedParticipant(tenantA, "ffffffff-0000-0000-0000-000000000006");
  // Tenant B: a single participant (< floor, so its aggregates must be suppressed).
  carolId = await seedParticipant(tenantB, CAROL);

  for (const pid of [aliceId, bobId, carolId]) await seedScreening(pid);
  await db.query(
    `insert into decline_events (participant_id, method, composite_z, confirming_sessions, status)
     values ($1, 'rci', -2.0, '{}'::uuid[], 'open')`,
    [aliceId],
  );
  // Alice consents to share with clinician 'clin-1'. Bob/Carol consent to no one.
  await db.query(
    `insert into consent_records (participant_id, scope, consent_text, recipient)
     values ($1, 'clinician_share', 'I agree to share a summary with my clinician.', 'clin-1')`,
    [aliceId],
  );
  // Chat transcripts (health data) for Alice and Bob.
  for (const pid of [aliceId, bobId]) {
    await db.query(
      `insert into chat_transcripts (participant_id, role, content)
       values ($1, 'user', 'I have been a bit more forgetful lately.')`,
      [pid],
    );
  }
  // A safety flag (health data) for Alice — should reach her consented clinician, never the employer.
  await db.query(
    `insert into safety_flags (participant_id, category, source, stop_intake)
     values ($1, 'operating_safety', 'deterministic', false)`,
    [aliceId],
  );
  // A consented speech sample (health data) for Alice — employer excluded, participant sees own only.
  await db.query(
    `insert into speech_samples (participant_id, consented, quality_status) values ($1, true, 'valid')`,
    [aliceId],
  );

  // Clinical-product rows (0012-0014): two clinicians, each with one patient + screening. These
  // tables key on the clinician's text claim (app.jwt_clinician()), not on tenant/participant.
  await db.query(
    `insert into patients (id, clinician_id, label) values
       ('11111111-aaaa-4000-8000-000000000001', 'clin-1', 'Patient One'),
       ('22222222-bbbb-4000-8000-000000000002', 'clin-2', 'Patient Two')`,
  );
  await db.query(
    `insert into clinic_screenings (clinician_id, patient_label, token, status, patient_id) values
       ('clin-1', 'Patient One', 'tok-clin1', 'invited', '11111111-aaaa-4000-8000-000000000001'),
       ('clin-2', 'Patient Two', 'tok-clin2', 'invited', '22222222-bbbb-4000-8000-000000000002')`,
  );
});

afterAll(async () => {
  await db?.close();
});

describe("FIREWALL #1 — an employer cannot read any individual health row", () => {
  const phiTables = [
    "participants",
    "screening_results",
    "sessions",
    "task_results",
    "session_covariates",
    "baselines",
    "decline_events",
    "consent_records",
    "chat_transcripts", // Brief v2: transcripts are health data — employer must not read them.
    "safety_flags", // Safety-Interrupt §8: safety flags are health data — employer must not read them.
    "speech_samples", // §3: passive-speech samples are health data — employer excluded.
    "referral_acknowledgements", // clinician handoff records — employer excluded.
    "clinic_screenings", // clinical product PHI (patient label/DOB/answers/result) — employer excluded (0014).
    "patients", // clinical product PHI (patient label/DOB) — employer excluded (0014).
  ];

  for (const table of phiTables) {
    it(`employer is denied SELECT on ${table} (no privilege)`, async () => {
      await expect(
        asPrincipal("app_employer", { tenant_id: tenantA, role: "employer" }, () =>
          db.query(`select * from ${table} limit 1`),
        ),
      ).rejects.toThrow(/permission denied/i);
    });
  }
});

describe("FIREWALL #1b — backend-only tables: no principal can read them", () => {
  // These record participant / clinician-PII / org data and have NO app-role grant, so they are
  // structurally service-connection-only — proven here for every principal. clinician_profiles
  // (license_no, credentials), organizations, and clinician_org (the cross-org roster map) are locked
  // in alongside audit_log + calibration_samples so a future accidental grant fails the most important
  // tests (audit M10). RLS is also enabled on them (0025) as a second layer behind the missing grant.
  for (const backendOnly of ["audit_log", "calibration_samples", "clinician_profiles", "organizations", "clinician_org"] as const) {
    for (const [role, claims] of [
      ["app_employer", { tenant_id: tenantA, role: "employer" }],
      ["app_employee", { sub: ALICE, role: "employee" }],
      ["app_clinician", { clinician_id: "clin-1", role: "clinician" }],
    ] as const) {
      it(`${role} is denied SELECT on ${backendOnly}`, async () => {
        await expect(
          asPrincipal(role, claims, () => db.query(`select * from ${backendOnly} limit 1`)),
        ).rejects.toThrow(/permission denied/i);
      });
    }
  }
});

describe("FIREWALL #2 — an employer reads only the tenant-scoped aggregate view", () => {
  it("sees its own tenant's aggregate, not suppressed (>= k floor)", async () => {
    const res = await asPrincipal("app_employer", { tenant_id: tenantA, role: "employer" }, () =>
      db.query<{ tenant_id: string; suppressed: boolean; enrolled: number | null }>(
        `select tenant_id, suppressed, enrolled from tenant_engagement_metrics`,
      ),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.tenant_id).toBe(tenantA);
    expect(res.rows[0]!.suppressed).toBe(false);
    expect(Number(res.rows[0]!.enrolled)).toBe(5);
  });

  it("never sees another tenant's data through the view", async () => {
    // Employer for tenant A, even if it asks, only ever gets tenant A (view filters by claim).
    const res = await asPrincipal("app_employer", { tenant_id: tenantA, role: "employer" }, () =>
      db.query<{ tenant_id: string }>(`select tenant_id from tenant_engagement_metrics`),
    );
    expect(res.rows.every((r) => r.tenant_id === tenantA)).toBe(true);
  });

  it("suppresses aggregates for a tenant below the k-anonymity floor", async () => {
    const res = await asPrincipal("app_employer", { tenant_id: tenantB, role: "employer" }, () =>
      db.query<{ suppressed: boolean; enrolled: number | null }>(
        `select suppressed, enrolled from tenant_engagement_metrics`,
      ),
    );
    expect(res.rows[0]!.suppressed).toBe(true);
    expect(res.rows[0]!.enrolled).toBeNull();
  });

  it("returns a SUPPRESSED row even for a 0-participant tenant, so existence cannot leak (M1)", async () => {
    // A tenant with NO enrolled participants must look IDENTICAL to a 1-4 micro-tenant: exactly one
    // suppressed row, never zero rows — otherwise an employer could distinguish "nobody opted in" from
    // "1-4 opted in" (GDPR Art. 9 / ADA re-identification for tiny tenants).
    const res = await asPrincipal("app_employer", { tenant_id: "00000000-0000-0000-0000-0000000000ee", role: "employer" }, () =>
      db.query<{ suppressed: boolean; enrolled: number | null }>(
        `select suppressed, enrolled from tenant_engagement_metrics`,
      ),
    );
    expect(res.rows).toHaveLength(1); // one row, not zero — no existence leak
    expect(res.rows[0]!.suppressed).toBe(true);
    expect(res.rows[0]!.enrolled).toBeNull();
  });
});

describe("FIREWALL #3 — a participant reads only their own rows", () => {
  it("sees only their own participant row", async () => {
    const res = await asPrincipal("app_employee", { sub: ALICE, role: "employee" }, () =>
      db.query<{ id: string }>(`select id from participants`),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.id).toBe(aliceId);
  });

  it("sees only their own screening results (not another employee's, not another tenant's)", async () => {
    const res = await asPrincipal("app_employee", { sub: ALICE, role: "employee" }, () =>
      db.query<{ participant_id: string }>(`select participant_id from screening_results`),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.participant_id).toBe(aliceId);
  });

  it("Bob cannot see Alice's rows", async () => {
    const res = await asPrincipal("app_employee", { sub: BOB, role: "employee" }, () =>
      db.query<{ participant_id: string }>(`select participant_id from screening_results`),
    );
    expect(res.rows.map((r) => r.participant_id)).toEqual([bobId]);
  });

  it("sees only their own chat transcripts (health data)", async () => {
    const res = await asPrincipal("app_employee", { sub: ALICE, role: "employee" }, () =>
      db.query<{ participant_id: string }>(`select participant_id from chat_transcripts`),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.participant_id).toBe(aliceId);
  });

  // Own-row isolation across the rest of the participant PHI tables (the employee-self RLS policies).
  // Alice has one row in each; Bob has none — so each policy must show Alice her row and Bob nothing.
  for (const table of ["safety_flags", "speech_samples", "decline_events", "consent_records"] as const) {
    it(`sees only their own rows in ${table} (Bob sees none)`, async () => {
      const alice = await asPrincipal("app_employee", { sub: ALICE, role: "employee" }, () =>
        db.query<{ participant_id: string }>(`select participant_id from ${table}`),
      );
      expect(alice.rows.map((r) => r.participant_id)).toEqual([aliceId]);

      const bob = await asPrincipal("app_employee", { sub: BOB, role: "employee" }, () =>
        db.query(`select participant_id from ${table}`),
      );
      expect(bob.rows).toHaveLength(0);
    });
  }
});

describe("FIREWALL #4 — a clinician reads only consented referrals", () => {
  it("the consented clinician sees only the consenting participant's data", async () => {
    const res = await asPrincipal("app_clinician", { clinician_id: "clin-1", role: "clinician" }, () =>
      db.query<{ participant_id: string }>(`select participant_id from screening_results`),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.participant_id).toBe(aliceId);
  });

  it("a clinician with no consent sees nothing", async () => {
    const res = await asPrincipal("app_clinician", { clinician_id: "clin-2", role: "clinician" }, () =>
      db.query(`select participant_id from screening_results`),
    );
    expect(res.rows).toHaveLength(0);
  });

  it("the consented clinician sees the participant's safety flags; an un-consented one does not", async () => {
    const consented = await asPrincipal("app_clinician", { clinician_id: "clin-1", role: "clinician" }, () =>
      db.query<{ participant_id: string }>(`select participant_id from safety_flags`),
    );
    expect(consented.rows.map((r) => r.participant_id)).toEqual([aliceId]);

    const other = await asPrincipal("app_clinician", { clinician_id: "clin-2", role: "clinician" }, () =>
      db.query(`select participant_id from safety_flags`),
    );
    expect(other.rows).toHaveLength(0);
  });

  it("a clinician cannot read tables they were never granted (e.g. sessions)", async () => {
    await expect(
      asPrincipal("app_clinician", { clinician_id: "clin-1", role: "clinician" }, () =>
        db.query(`select * from sessions limit 1`),
      ),
    ).rejects.toThrow(/permission denied/i);
  });
});

describe("FIREWALL #5 — clinic tables are clinician-scoped (RLS), one clinician cannot see another's", () => {
  it("clin-1 sees only their own patients + screenings", async () => {
    const pats = await asPrincipal("app_clinician", { clinician_id: "clin-1", role: "clinician" }, () =>
      db.query<{ clinician_id: string }>(`select clinician_id from patients`),
    );
    expect(pats.rows.map((r) => r.clinician_id)).toEqual(["clin-1"]);
    const scr = await asPrincipal("app_clinician", { clinician_id: "clin-1", role: "clinician" }, () =>
      db.query<{ clinician_id: string }>(`select clinician_id from clinic_screenings`),
    );
    expect(scr.rows.map((r) => r.clinician_id)).toEqual(["clin-1"]);
  });

  it("clin-2 cannot see clin-1's clinic rows (only their own)", async () => {
    const scr = await asPrincipal("app_clinician", { clinician_id: "clin-2", role: "clinician" }, () =>
      db.query<{ clinician_id: string }>(`select clinician_id from clinic_screenings`),
    );
    expect(scr.rows.map((r) => r.clinician_id)).toEqual(["clin-2"]);
  });

  it("a clinician with no clinic rows sees none", async () => {
    const scr = await asPrincipal("app_clinician", { clinician_id: "clin-nobody", role: "clinician" }, () =>
      db.query(`select clinician_id from clinic_screenings`),
    );
    expect(scr.rows).toHaveLength(0);
  });

  it("an employee is denied the clinic tables entirely (no grant)", async () => {
    await expect(
      asPrincipal("app_employee", { sub: ALICE, role: "employee" }, () => db.query(`select * from patients limit 1`)),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      asPrincipal("app_employee", { sub: ALICE, role: "employee" }, () => db.query(`select * from clinic_screenings limit 1`)),
    ).rejects.toThrow(/permission denied/i);
  });
});

describe("FIREWALL #5b — org-sharing RLS (clinician_in_org): same-org clinicians share, cross-org do not", () => {
  // Exercises the org-sharing branch of the patients/clinic_screenings RLS at the RLS layer (audit M10):
  // a clinician sees a row they created OR any row in an organization they belong to. Seeds its own
  // orgs + clinicians on the owner connection so it never perturbs the clin-1/clin-2 assertions above.
  beforeAll(async () => {
    const orgShared = (await db.query<{ id: string }>(`insert into organizations (name) values ('Shared Org') returning id`)).rows[0]!.id;
    const orgOther = (await db.query<{ id: string }>(`insert into organizations (name) values ('Other Org') returning id`)).rows[0]!.id;
    // clin-orgA and clin-orgB share one org; clin-outsider is in a different org.
    await db.query(`insert into clinician_org (clinician_id, org_id) values ('clin-orgA', $1), ('clin-orgB', $1), ('clin-outsider', $2)`, [orgShared, orgOther]);
    // A patient CREATED by clin-orgA, stamped to the shared org (so org membership, not ownership, is what
    // grants clin-orgB access).
    await db.query(`insert into patients (clinician_id, label, org_id) values ('clin-orgA', 'Org Shared Patient', $1)`, [orgShared]);
  });

  it("a same-org clinician sees a patient created by a colleague via org membership", async () => {
    const res = await asPrincipal("app_clinician", { clinician_id: "clin-orgB", role: "clinician" }, () =>
      db.query<{ clinician_id: string }>(`select clinician_id from patients where label = 'Org Shared Patient'`),
    );
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.clinician_id).toBe("clin-orgA"); // not the caller — visibility is via clinician_in_org
  });

  it("a cross-org clinician cannot see the shared-org patient", async () => {
    const res = await asPrincipal("app_clinician", { clinician_id: "clin-outsider", role: "clinician" }, () =>
      db.query(`select clinician_id from patients where label = 'Org Shared Patient'`),
    );
    expect(res.rows).toHaveLength(0);
  });
});

describe("service/backend path — owner connection bypasses RLS (trusted writes/reads)", () => {
  it("the owner connection sees all screening results across tenants", async () => {
    const res = await db.query<{ n: string }>(`select count(*)::int as n from screening_results`);
    expect(Number(res.rows[0]!.n)).toBe(3);
  });
});
