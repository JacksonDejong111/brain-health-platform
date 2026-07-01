// Remove the seeded demo patients (by exact name) so you can re-seed cleanly — e.g. after the
// age-band fix, to re-score them correctly. Connects directly with DATABASE_URL (the same 5432
// session-pooler string used for migrations), like scripts/setup-supabase.mjs.
//
// Usage (PowerShell):
//   $env:DATABASE_URL='postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres'
//   node scripts/clear-demo-patients.mjs
import pkg from "pg";
const { Client } = pkg;

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("Set DATABASE_URL first (the 5432 session-pooler string).");
  process.exit(1);
}

// Exactly the names created by scripts/seed-patients.mjs.
const NAMES = [
  "Margaret Whitfield", "James Okafor", "Sofía Herrera", "Robert Lindqvist", "Aisha Rahman",
  "Thomas Müller", "Eleanor Cho", "David Nguyen", "Carmen Ortiz", "Henry Abbott",
];

// Verify the server's TLS cert (Supabase presents a valid public cert) — prevents a MITM on this
// admin connection. Escape hatch: PGSSL_NO_VERIFY=1 for a self-signed/proxy setup only.
const c = new Client({ connectionString: url, ssl: { rejectUnauthorized: process.env.PGSSL_NO_VERIFY !== "1" } });
await c.connect();
try {
  const res = await c.query("delete from clinic_screenings where patient_label = any($1::text[])", [NAMES]);
  console.log(`Deleted ${res.rowCount} demo screening row(s). You can re-run scripts/seed-patients.mjs now.`);
} finally {
  await c.end();
}
