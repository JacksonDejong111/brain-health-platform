// Demo polish: space out the visit dates for any patient with more than one completed screening, so
// their timeline reads one month apart ending today (e.g. Jun 30 / May 30 / Apr 30) instead of all
// completing "now" (the seed completes everything at the current time). Direct DB, like the other
// maintenance scripts.
//
// Usage (PowerShell), after running scripts/seed-patients.mjs:
//   $env:DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres'
//   node scripts/space-demo-visits.mjs
import pkg from "pg";
const { Client } = pkg;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first (the 5432 session-pooler string).");
  process.exit(1);
}

// Verify the server's TLS cert (Supabase presents a valid public cert). Escape hatch:
// PGSSL_NO_VERIFY=1 for a self-signed/proxy setup only.
const c = new Client({ connectionString: url, ssl: { rejectUnauthorized: process.env.PGSSL_NO_VERIFY !== "1" } });
await c.connect();
try {
  // Within each patient, newest completed visit -> now, each older one -> one month further back.
  const res = await c.query(`
    with ranked as (
      select id, patient_id,
             (row_number() over (partition by patient_id order by completed_at desc nulls last, created_at desc)) - 1 as idx
      from clinic_screenings
      where status = 'completed' and completed_at is not null
    ),
    multi as (
      select patient_id from clinic_screenings
      group by patient_id
      having count(*) filter (where status = 'completed') > 1
    )
    update clinic_screenings c
       set completed_at = now() - (r.idx::int * interval '1 month'),
           created_at   = now() - (r.idx::int * interval '1 month')
      from ranked r
     where c.id = r.id and r.patient_id in (select patient_id from multi)
    returning c.id`);
  console.log(`Spaced ${res.rowCount} visit(s) across multi-visit patients (one month apart, ending today).`);
} finally {
  await c.end();
}
