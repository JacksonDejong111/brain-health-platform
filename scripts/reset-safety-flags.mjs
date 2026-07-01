// Demo reset: clear persisted safety flags so old test disclosures don't resurface in new
// conversations. The orchestrator unions a participant's prior flags into every turn (so a real
// disclosure isn't buried later in a session) — great in a live session, but in a demo it means a
// flag tripped while testing reappears on the next "hello". This prints what's stored, then clears.
//
//   $env:DATABASE_URL='<the 5432 string>'
//   node scripts/reset-safety-flags.mjs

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
c.on("error", () => {});

async function main() {
  await c.connect();
  const before = await c.query(
    `select participant_id, category, source, created_at from safety_flags order by created_at`,
  );
  console.log(`safety_flags currently stored: ${before.rowCount}`);
  for (const r of before.rows) {
    console.log(`  ${r.category} (source=${r.source}) participant ${String(r.participant_id).slice(0, 8)} @ ${r.created_at}`);
  }
  const del = await c.query(`delete from safety_flags`);
  console.log(`\nCleared ${del.rowCount} flag(s). New conversations now start with a clean slate.`);
  await c.end();
}

main().catch((e) => {
  console.error("Reset failed:", e.message);
  process.exit(1);
});
