// Enrich the EXISTING clinic cohort with mock INFORMANT AD8 + CLINICAL WORKUP records — one of each per
// completed patient — so you can see those two cards populated, and so the calibration view has labeled
// outcomes to work with.
//
// NON-DESTRUCTIVE: unlike simulate-cohort.mjs this does NOT delete/recreate anyone. It reads each
// patient's own screening result and derives a sensible AD8 count + workup (bloods / imaging note /
// outcome) that MATCHES that person's severity, then attaches them to the latest completed screening.
// Re-runnable (re-POSTing overwrites the latest AD8/workup). All values are demo placeholders.
//
// Run it AFTER deploying the server change that persists AD8 responses, so the ticked boxes are restored
// on re-open. Same auth as simulate-cohort.mjs — you only need your clinician login:
//   # PowerShell, against the live deployment
//   $env:CLINICIAN_EMAIL="clinician@demo.co"
//   $env:CLINICIAN_PASSWORD="<password>"
//   node scripts/seed-workup-ad8.mjs
// Target another server with BASE_URL; a local dev server uses the x-dp-claims shim automatically.

const BASE = (process.env.BASE_URL || "https://web-production-b8565.up.railway.app").replace(/\/$/, "");

async function getAuth() {
  if (process.env.SEED_BEARER) return { Authorization: `Bearer ${process.env.SEED_BEARER}` };
  let supabaseUrl = process.env.SUPABASE_URL;
  let anon = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anon) {
    try {
      const cfg = await (await fetch(`${BASE}/config`)).json();
      supabaseUrl = supabaseUrl || cfg.supabaseUrl;
      anon = anon || cfg.supabaseAnonKey;
    } catch { /* server unreachable or no /config */ }
  }
  if (supabaseUrl && anon) {
    const email = process.env.CLINICIAN_EMAIL;
    const password = process.env.CLINICIAN_PASSWORD;
    if (!email || !password) {
      throw new Error(
        `${BASE} is a live server — set your clinician login and re-run:\n` +
          `  $env:CLINICIAN_EMAIL="clinician@demo.co"\n  $env:CLINICIAN_PASSWORD="<password>"\n  node scripts/seed-workup-ad8.mjs`,
      );
    }
    const r = await fetch(`${supabaseUrl.replace(/\/$/, "")}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: anon },
      body: JSON.stringify({ email, password }),
    });
    if (!r.ok) throw new Error(`Supabase sign-in failed: ${r.status} ${await r.text()}`);
    const j = await r.json();
    if (!j.access_token) throw new Error("Supabase sign-in returned no access_token");
    console.log(`Authenticated as ${email} on ${BASE}`);
    return { Authorization: `Bearer ${j.access_token}` };
  }
  const cid = process.env.CLINICIAN_ID || "clinician-001";
  console.log(`Dev-shim server at ${BASE} — using clinician_id="${cid}"`);
  return { "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: cid }) };
}

const json = (auth) => ({ ...auth, "content-type": "application/json" });

/**
 * Derive a plausible informant AD8 + clinical workup from a patient's OWN screening result, so the demo
 * values track each person's severity (a reassured rule-out gets a clean workup; a clinical-review case
 * gets a positive AD8, an MRI note, and a dementia/MCI outcome). `i` adds a little between-patient
 * variety so two same-band people aren't identical. Everything here is placeholder demo data.
 */
function derive(result, i) {
  const rec = result.recommendation || "reassure_monitor";
  const zone = result.zone || "";
  const recall = result.memory && typeof result.memory.totalRecall === "number" ? result.memory.totalRecall : 3;

  const bloods = { b12: "normal", folate: "normal", tsh: "normal", glucose: "normal", sodium: "normal", calcium: "normal" };
  let ad8n = 0;
  let outcome = "no_impairment";
  let imaging = { type: "", note: "" };

  if (rec === "retest") {
    ad8n = 2; outcome = "pending"; // uninterpretable screen -> no determination yet
  } else if (rec === "reassure_monitor" || rec === "reassure_mood" || zone === "rule_out") {
    ad8n = recall >= 4 ? 0 : 1; outcome = "no_impairment"; // clean
  } else if (rec === "primary_care" || zone === "monitor") {
    ad8n = 3; outcome = "reversible"; bloods.tsh = "abnormal"; // a treatable cause found -> reversible
  } else { // clinical_review / rule_in
    const severe = recall <= 1;
    ad8n = severe ? 6 : 4;
    outcome = severe ? "dementia" : "mci";
    imaging = { type: "MRI", note: severe ? "generalized atrophy; no acute findings" : "mild hippocampal volume loss" };
  }

  // Between-patient variety: give roughly every third non-clean case a reversible-cause abnormal B12.
  if (i % 3 === 0 && outcome !== "no_impairment" && outcome !== "pending") bloods.b12 = "abnormal";

  const responses = Array.from({ length: 8 }, (_, k) => k < ad8n);
  return { responses, workup: { bloods, imaging, outcome } };
}

async function main() {
  const auth = await getAuth();
  const listRes = await fetch(`${BASE}/clinic/patients`, { headers: auth });
  if (!listRes.ok) throw new Error(`list patients failed: ${listRes.status} ${await listRes.text()}`);
  const patients = (await listRes.json()).patients || [];
  if (!patients.length) {
    console.log("No patients found. Run scripts/simulate-cohort.mjs first to create the demo cohort.");
    return;
  }

  let done = 0, skipped = 0, failed = 0;
  for (let i = 0; i < patients.length; i++) {
    const p = patients[i];
    const detRes = await fetch(`${BASE}/clinic/patients/${p.id}`, { headers: auth });
    if (!detRes.ok) { console.error(`✗ ${p.label}: detail ${detRes.status}`); failed++; continue; }
    const det = await detRes.json();
    const completed = (det.screenings || []).filter((s) => s.status === "completed");
    if (!completed.length) { console.log(`• ${p.label} — no completed screening, skipped`); skipped++; continue; }

    const result = completed[completed.length - 1].result || {};
    const { responses, workup } = derive(result, i);
    const a = await fetch(`${BASE}/clinic/patients/${p.id}/ad8`, { method: "POST", headers: json(auth), body: JSON.stringify({ responses }) });
    const w = await fetch(`${BASE}/clinic/patients/${p.id}/workup`, { method: "POST", headers: json(auth), body: JSON.stringify(workup) });
    if (a.ok && w.ok) {
      console.log(`✓ ${p.label} — AD8 ${responses.filter(Boolean).length}/8, workup ${workup.outcome}`);
      done++;
    } else {
      console.error(`✗ ${p.label} — ad8 ${a.status}, workup ${w.status}`);
      failed++;
    }
  }

  console.log(`\nDone. ${done} enriched, ${skipped} skipped (no completed screening), ${failed} failed.`);
  console.log("Open /clinic — each patient's Informant screen (AD8) + Clinical workup cards are now filled,");
  console.log("and the Reports → Calibration view now has labeled outcomes.");
}

main().catch((e) => { console.error(e); process.exit(1); });
