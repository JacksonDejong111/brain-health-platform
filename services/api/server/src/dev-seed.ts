import type { DbClient, PgClinicRepo } from "@dp/db";
import type { AgeBand } from "@dp/contracts";
import {
  scoreQuestionnaire,
  fwtSpecForToken,
  speedSpecForToken,
  trailSpecForToken,
  type QuestionnaireAnswers,
} from "./clinic-scoring.js";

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

// ---------------------------------------------------------------------------------------------------
// Clinic DASHBOARD demo seed (the doctor's patient roster + Reports page).
// ---------------------------------------------------------------------------------------------------
// The clinician dashboard (/clinic, and the branded /brands/clinic?brand=… skins) reads its patients
// from clinicStore.listPatients — a DIFFERENT store from the aggregate screening_results seeded above.
// Without this the branded dashboards render an EMPTY roster. This seeds a realistic hospital roster
// under the SAME dev-shim clinician (clinician-001) the dashboard authenticates as in demo mode, by
// running SYNTHETIC answers through the REAL engine (scoreQuestionnaire) — so every risk badge, memory
// pattern, domain bar, trend point and risk-table row is genuine engine output, not fabricated numbers.
// Patient labels are neutral initials + MRN (language-agnostic) so the one seed serves all three brands.
// Dev/demo only — guarded by DP_DEMO_SEED + !DATABASE_URL upstream, same as seedDev.

/** A shared pool of animal names for the category-fluency task (unique count = the score). */
const ANIMALS = [
  "dog", "cat", "horse", "cow", "sheep", "goat", "pig", "lion", "tiger", "bear",
  "wolf", "fox", "deer", "rabbit", "mouse", "elephant", "giraffe", "zebra", "monkey",
  "eagle", "owl", "shark", "whale", "dolphin",
];

interface ClinicPerson {
  label: string;
  mrn: string;
  dob: string;
  ageBand: AgeBand;
  sex: "M" | "F";
  eduYears: number;
  sev: 0 | 1 | 2 | 3; // 0 healthy … 3 high concern — drives every synthetic answer
  daysAgo: number; // how long ago the latest screening completed (for the volume trend)
  disposition?: "reassured" | "invited";
  repeatDaysAgo?: number; // if set, add an EARLIER screening for a longitudinal timeline
  repeatSev?: 0 | 1 | 2 | 3; // severity of that earlier screening (shows change over time)
  workup?: { outcome: string; bloods?: string; imaging?: string }; // labeled outcome -> calibration loop
}

// A 14-person roster spread across the risk tiers, the last ~11 weeks, with dispositions, two
// longitudinal timelines and a few labeled workups. All neutral, synthetic, brand-agnostic.
const CLINIC_PEOPLE: ClinicPerson[] = [
  { label: "R. M.", mrn: "MRN-10428", dob: "1946-02-11", ageBand: "75-79", sex: "F", eduYears: 11, sev: 3, daysAgo: 3, disposition: "invited", repeatDaysAgo: 88, repeatSev: 2, workup: { outcome: "dementia", bloods: "B12 normal, TSH normal", imaging: "MRI: medial temporal atrophy (report on file)" } },
  { label: "J. K.", mrn: "MRN-10517", dob: "1943-09-02", ageBand: "80-84", sex: "M", eduYears: 9, sev: 3, daysAgo: 9, disposition: "invited", workup: { outcome: "mci", bloods: "pending", imaging: "not yet ordered" } },
  { label: "A. P.", mrn: "MRN-10633", dob: "1950-06-20", ageBand: "70-74", sex: "F", eduYears: 16, sev: 2, daysAgo: 14, disposition: "invited" },
  { label: "D. S.", mrn: "MRN-10701", dob: "1948-12-05", ageBand: "70-74", sex: "M", eduYears: 12, sev: 2, daysAgo: 21, repeatDaysAgo: 112, repeatSev: 1 },
  { label: "L. T.", mrn: "MRN-10788", dob: "1952-03-30", ageBand: "70-74", sex: "F", eduYears: 14, sev: 1, daysAgo: 26, disposition: "reassured" },
  { label: "M. C.", mrn: "MRN-10844", dob: "1955-08-15", ageBand: "65-69", sex: "M", eduYears: 18, sev: 1, daysAgo: 33 },
  { label: "S. B.", mrn: "MRN-10902", dob: "1944-04-18", ageBand: "80-84", sex: "F", eduYears: 10, sev: 2, daysAgo: 40, disposition: "invited", workup: { outcome: "reversible", bloods: "B12 LOW — supplementation started", imaging: "n/a" } },
  { label: "P. R.", mrn: "MRN-10977", dob: "1958-11-09", ageBand: "60-64", sex: "M", eduYears: 13, sev: 0, daysAgo: 47, disposition: "reassured" },
  { label: "G. H.", mrn: "MRN-11020", dob: "1951-07-22", ageBand: "70-74", sex: "F", eduYears: 12, sev: 1, daysAgo: 54 },
  { label: "T. W.", mrn: "MRN-11088", dob: "1947-01-14", ageBand: "75-79", sex: "M", eduYears: 15, sev: 0, daysAgo: 61, disposition: "reassured" },
  { label: "N. F.", mrn: "MRN-11134", dob: "1953-05-27", ageBand: "70-74", sex: "F", eduYears: 17, sev: 0, daysAgo: 68, disposition: "reassured" },
  { label: "C. D.", mrn: "MRN-11205", dob: "1949-10-03", ageBand: "75-79", sex: "M", eduYears: 8, sev: 3, daysAgo: 74, disposition: "invited", workup: { outcome: "dementia", bloods: "unremarkable", imaging: "CT: small-vessel ischaemic change (report on file)" } },
  { label: "E. V.", mrn: "MRN-11266", dob: "1956-02-19", ageBand: "65-69", sex: "F", eduYears: 16, sev: 1, daysAgo: 79 },
  { label: "B. A.", mrn: "MRN-11310", dob: "1945-12-28", ageBand: "80-84", sex: "M", eduYears: 11, sev: 2, daysAgo: 86, disposition: "invited" },
];

// Per-severity synthetic profile. The two-cutoff engine (RULE_OUT_CUT 0.1, RULE_IN_CUT 0.5) with the
// graded recall LR is bimodal at the extremes, so the MONITOR band (tier 1) is produced deliberately by a
// MILD-positive recall (total 3 -> LR ~5) on a MODEST pre-test — WITHOUT the punishing negative-recall LR
// (0.35/0.1) or the secondary fusion signals, which would push a case out of the middle to either edge.
// sev 3 stacks a low recall + storage pattern + slowed speed/executive on a high pre-test -> rule_in.
const SEV = {
  0: { concern: "none", fam: "no", func: "none", cond: [] as string[], free: 5, total: 5, recog: true, secondary: true, phqI: 0, phqD: 0, fluency: 22 },
  1: { concern: "mild", fam: "no", func: "none", cond: [] as string[], free: 1, total: 3, recog: false, secondary: false, phqI: 0, phqD: 0, fluency: 16 },
  2: { concern: "definite", fam: "no", func: "one", cond: ["hypertension"], free: 1, total: 3, recog: false, secondary: false, phqI: 1, phqD: 0, fluency: 12 },
  3: { concern: "definite", fam: "yes", func: "multi", cond: ["hypertension"], free: 0, total: 1, recog: true, secondary: true, phqI: 1, phqD: 1, fluency: 4 },
} as const;

/** Build a full synthetic questionnaire for a person at a given severity, scored against `token`. */
function buildClinicAnswers(token: string, sev: 0 | 1 | 2 | 3, eduYears: number, sex: "M" | "F"): QuestionnaireAnswers {
  const words = fwtSpecForToken(token).words.en;
  const s = SEV[sev];
  // Recall: `free` words come back freely; the rest of `total` are recovered by the category cue. Recall
  // <= 3 is "positive"; the graded LR then reads the exact count (0 counts far more than 3).
  const freeRecall = words.slice(0, s.free);
  const delayedCued = words.slice(0, s.total); // free ⊆ cued here, so free ∪ cued = total
  const immediate = sev === 3 ? words.slice(0, 3) : words; // encoding: high (learned) except the top tier
  const answers: QuestionnaireAnswers = {
    lang: "en",
    sex,
    educationYears: eduYears,
    memoryConcern: s.concern,
    familyHistory: s.fam,
    functionalDifficulty: s.func,
    conditions: [...s.cond],
    hearing: "ok",
    phq2LittleInterest: s.phqI,
    phq2Down: s.phqD,
    immediateCued: immediate,
    freeRecall,
    delayedCued,
    fluencyAnimals: ANIMALS.slice(0, s.fluency),
  };
  // Recognition trial (drives the storage/retrieval pattern LR — only when recall is positive). Included
  // only where it should move the result: preserved for a clean rule-out, impaired (storage) for sev 3.
  if (s.recog) answers.recognition = sev === 3 ? words.slice(0, 2) : words;
  // Secondary timed tasks (SDMT speed + Trail-Making) — included only for the extremes (normal at sev 0,
  // slowed/error-prone at sev 3). Left OUT of the monitor band so their LRs don't tip it to an edge.
  if (s.secondary) {
    const fast = sev === 0;
    // SDMT speed: the client streams many symbols within the time limit, so generate a stream of ~24
    // responses (well over min_attempts_valid) by cycling the key — one-per-key would be too few to score.
    const entries = Object.entries(speedSpecForToken(token).key);
    const correctFrac = fast ? 1 : 0.4;
    const N = Math.max(24, entries.length);
    answers.speed = {
      responses: Array.from({ length: N }, (_, i) => {
        const [symbol, digit] = entries[i % entries.length]!;
        const right = i / N < correctFrac;
        return { symbol, answer: right ? digit : ((digit % 9) + 1), t: 900 + i * 1000 };
      }),
      elapsedMs: 90000,
    };
    // Trail Making: TMT-B is scored as the B-minus-A CONTRAST. A normal person is only a little slower on
    // B; an impaired one is much slower — so B must use a SLOWER tap interval than A (equal steps -> B-A=0
    // -> reads as normal, which was the bug). Both fast for sev 0; A moderate + B very slow for sev 3.
    const spec = trailSpecForToken(token);
    // B-minus-A must clear the age-expected contrast (~30s) with margin to read as impaired, so B is much
    // slower than A for sev 3 (a normal person's B-A sits BELOW expected -> neg).
    const aStep = fast ? 600 : 900;
    const bStep = fast ? 750 : 9000;
    const taps = (order: string[], step: number) => order.map((id, i) => ({ id, t: 1000 + i * step }));
    answers.trail = {
      a: { taps: taps(spec.a.order, aStep), elapsedMs: spec.a.order.length * aStep },
      b: { taps: taps(spec.b.order, bStep), elapsedMs: spec.b.order.length * bStep },
    };
  }
  return answers;
}

const CLINIC_CONSENT = { accepted: true, secondaryUse: true, audioRecording: false } as const;

// The demo clinicians whose rosters the seed populates. Each brand's dashboard authenticates as its OWN
// clinician (brand.js sets window.__DP_CLINICIAN_ID__), so the three brands are INDEPENDENT — a patient
// added on Getronics does NOT appear on Dedalus/Läberit. `clinician-001` backs the unbranded /clinic app.
export const DEMO_CLINICS = ["clinician-001", "demo-dedalus", "demo-getronics", "demo-laberit"] as const;

/**
 * Seed one clinician's clinic dashboard roster (idempotent-ish: wipes that clinician's org patients
 * first). Runs the synthetic answers through the real engine so the dashboard, patient detail and Reports
 * page are fully populated with genuine engine output. Backdates screening dates so the volume trend spans
 * weeks. Tokens are namespaced by clinician so the four demo rosters never collide.
 */
export async function seedClinicDemo(clinicStore: PgClinicRepo, db: DbClient, clinicianId: string = CLINICIAN): Promise<Record<string, unknown>> {
  const orgId = await clinicStore.ensureClinicianOrgId(clinicianId);
  // Idempotent reset: drop this org's patients (cascades to their clinic_screenings) so re-seeding on
  // each boot doesn't pile up duplicates.
  await db.query(`delete from patients where org_id = $1`, [orgId]);

  const dayMs = 86400000;
  const at = (daysAgo: number) => new Date(Date.now() - daysAgo * dayMs).toISOString();
  const tok = (mrn: string, s: string) => `demo-${clinicianId}-${mrn}-${s}`; // unique per clinician

  let created = 0;
  let repeats = 0;
  for (const p of CLINIC_PEOPLE) {
    // Register the patient + mint the first (latest) screening; then complete it via the real engine.
    const screening = await clinicStore.create({ clinicianId, orgId, patientLabel: p.label, patientDob: p.dob, mrn: p.mrn, token: tok(p.mrn, "a") });
    const patientId = screening.patientId;

    // Optional EARLIER screening first (so the timeline reads oldest -> newest).
    if (p.repeatDaysAgo != null) {
      const earlier = await clinicStore.createScreeningForPatient(patientId, orgId, clinicianId, tok(p.mrn, "b"));
      if (earlier) {
        const sev0 = p.repeatSev ?? p.sev;
        const ans0 = buildClinicAnswers(earlier.token, sev0, p.eduYears, p.sex);
        const res0 = scoreQuestionnaire(ans0, p.ageBand, earlier.token);
        await clinicStore.complete(earlier.token, ans0, res0, CLINIC_CONSENT);
        await db.query(`update clinic_screenings set created_at = $2, completed_at = $2 where token = $1`, [earlier.token, at(p.repeatDaysAgo)]);
        repeats++;
      }
    }

    const ans = buildClinicAnswers(screening.token, p.sev, p.eduYears, p.sex);
    const res = scoreQuestionnaire(ans, p.ageBand, screening.token);
    await clinicStore.complete(screening.token, ans, res, CLINIC_CONSENT);

    // Backdate the screening + the patient row so the Reports volume trend is spread over time.
    await db.query(`update clinic_screenings set created_at = $2, completed_at = $2 where token = $1`, [screening.token, at(p.daysAgo)]);
    await db.query(`update patients set created_at = $2 where id = $1`, [patientId, at(p.repeatDaysAgo ?? p.daysAgo)]);

    // Clinician disposition (the visit-reduction / calibration label).
    if (p.disposition) await clinicStore.setDisposition(patientId, orgId, clinicianId, p.disposition, null);
    // Labeled workup outcome -> feeds the calibration panel.
    if (p.workup) await clinicStore.recordWorkup(patientId, orgId, p.workup);

    created++;
  }

  return { ok: true, clinician: clinicianId, orgId, patients: created, repeatScreenings: repeats };
}

/** Seed an INDEPENDENT roster for the unbranded app + each brand, so the three brands don't share data. */
export async function seedAllClinics(clinicStore: PgClinicRepo, db: DbClient): Promise<Record<string, unknown>> {
  const results: Record<string, unknown>[] = [];
  for (const c of DEMO_CLINICS) results.push(await seedClinicDemo(clinicStore, db, c));
  return { ok: true, clinics: results, note: "Independent rosters seeded for /clinic and each /brands/clinic?brand=…" };
}
