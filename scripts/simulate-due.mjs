// Demo: make one patient due for re-screening on a target date (default 2026-07-15) so you can see
// the calendar due-marker + the day view. next-due = latest completed screening's completed_at +
// retest interval, and the interval floor is 90 days — so this sets a 90-day interval override and
// backdates the patient's latest completed screening to (target - 90 days). Direct DB, like the
// other maintenance scripts.
//
// Picks the patient AUTOMATICALLY (the completed patient with the fewest screenings, so backdating
// never scrambles a curated multi-visit timeline) unless you name one with DUE_PATIENT. It no longer
// hard-codes a specific demo name, so it keeps working after the cohort is re-seeded.
//
// Usage (PowerShell), after seeding:
//   $env:DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres'
//   node scripts/simulate-due.mjs
//   # optional: $env:DUE_PATIENT='Clara Nwosu'; $env:DUE_DATE='2026-07-15'
import pkg from "pg";
const { Client } = pkg;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first (the 5432 session-pooler string).");
  process.exit(1);
}
const NAME = process.env.DUE_PATIENT || null;
const TARGET = process.env.DUE_DATE || "2026-07-15";
const INTERVAL = 90; // matches the minIntervalDays floor; next-due = completed_at + INTERVAL

const c = new Client({ connectionString: url, ssl: { rejectUnauthorized: process.env.PGSSL_NO_VERIFY !== "1" } });
await c.connect();
try {
  let pid, label;
  if (NAME) {
    const row = (await c.query(`select id, label from patients where label = $1 order by created_at desc limit 1`, [NAME])).rows[0];
    if (row) { pid = row.id; label = row.label; }
    else console.warn(`No patient named "${NAME}" — auto-picking an existing patient instead.`);
  }
  if (!pid) {
    // Auto-pick: the completed patient with the FEWEST screenings (prefer a single-visit patient, so
    // backdating their latest screening never scrambles a curated multi-visit trend).
    const row = (await c.query(
      `select p.id, p.label, count(cs.id) as n
         from patients p
         join clinic_screenings cs on cs.patient_id = p.id and cs.status = 'completed'
        group by p.id, p.label
        order by n asc, p.created_at desc
        limit 1`,
    )).rows[0];
    if (!row) {
      console.error("No patient has a completed screening to backdate. Seed the cohort first (scripts/simulate-cohort.mjs).");
      process.exit(1);
    }
    pid = row.id; label = row.label;
  }

  await c.query(`update patients set interval_days = $2 where id = $1`, [pid, INTERVAL]);
  const res = await c.query(
    `update clinic_screenings
        set completed_at = ($2::date - ($3 || ' days')::interval),
            created_at   = ($2::date - ($3 || ' days')::interval)
      where id = (
        select id from clinic_screenings
         where patient_id = $1 and status = 'completed'
         order by coalesce(completed_at, created_at) desc limit 1
      )
      returning id`,
    [pid, TARGET, INTERVAL],
  );
  if (!res.rowCount) {
    console.error(`"${label}" has no completed screening to backdate. Complete a screening for them first.`);
    process.exit(1);
  }
  console.log(`✓ ${label} is now due on ${TARGET} (interval ${INTERVAL}d). Open /clinic and click ${TARGET} on the calendar.`);
} finally {
  await c.end();
}
