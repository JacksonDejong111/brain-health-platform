// Seed the patient list with example patients for a demo.
//
// It drives the REAL endpoints (POST /clinic/screenings to register, then POST /screening/:token to
// submit answers), so each patient's risk is computed by the actual deterministic engine — varied,
// not hand-faked. Records are scoped to the clinician you authenticate as, exactly like a real one.
//
// 8 patients complete the questionnaire (a spread of low / some / elevated risk); 2 stay "Awaiting".
//
// Usage (PowerShell), against your live deployment — you only need email + password:
//   $env:CLINICIAN_EMAIL="clinician@demo.co"
//   $env:CLINICIAN_PASSWORD="<password>"
//   node scripts/seed-patients.mjs
//
// The script targets BASE_URL (default = the Railway deployment below) and discovers the Supabase URL
// + anon key from {BASE_URL}/config automatically, so you don't have to paste them. To target a
// different server, set BASE_URL. A local dev server (no Supabase configured) uses the x-dp-claims
// shim automatically (CLINICIAN_ID, default "clinician-001").

const BASE = (process.env.BASE_URL || "https://web-production-b8565.up.railway.app").replace(/\/$/, "");

const ANIMALS = [
  "dog", "cat", "horse", "cow", "sheep", "pig", "goat", "lion", "tiger", "bear",
  "wolf", "fox", "deer", "rabbit", "mouse", "elephant", "giraffe", "zebra", "monkey", "whale",
  "dolphin", "shark", "eagle", "owl", "duck",
];

// name · dob (ISO) · sex · education · memoryConcern · familyHistory · functionalDifficulty ·
// conditions · hearing · phq2 (a,b) · free recall (0-5) · extra recovered by cue · animals named.
const PROFILES = [
  { name: "Margaret Whitfield", dob: "1948-03-12", sex: "F", edu: 16, concern: "none", famhx: "no", func: "none", cond: [], hearing: "ok", phqA: 0, phqB: 0, free: 5, cued: 0, animals: 21 },
  { name: "James Okafor", dob: "1955-07-29", sex: "M", edu: 12, concern: "mild", famhx: "no", func: "none", cond: ["hypertension"], hearing: "ok", phqA: 1, phqB: 0, free: 4, cued: 1, animals: 17 },
  { name: "Sofía Herrera", dob: "1952-11-03", sex: "F", edu: 9, concern: "mild", famhx: "yes", func: "one", cond: ["diabetes"], hearing: "untreated", phqA: 1, phqB: 1, free: 2, cued: 2, animals: 13 },
  { name: "Robert Lindqvist", dob: "1945-01-22", sex: "M", edu: 14, concern: "definite", famhx: "yes", func: "multi", cond: ["hypertension", "diabetes"], hearing: "untreated", phqA: 2, phqB: 1, free: 1, cued: 0, animals: 8 },
  { name: "Aisha Rahman", dob: "1958-06-17", sex: "F", edu: 18, concern: "none", famhx: "no", func: "none", cond: [], hearing: "ok", phqA: 0, phqB: 0, free: 5, cued: 0, animals: 24 },
  { name: "Thomas Müller", dob: "1950-09-08", sex: "M", edu: 11, concern: "definite", famhx: "yes", func: "multi", cond: ["hypertension"], hearing: "untreated", phqA: 1, phqB: 2, free: 2, cued: 0, animals: 10 },
  { name: "Eleanor Cho", dob: "1962-04-25", sex: "F", edu: 16, concern: "mild", famhx: "no", func: "one", cond: [], hearing: "ok", phqA: 1, phqB: 0, free: 4, cued: 0, animals: 18 },
  { name: "David Nguyen", dob: "1940-12-01", sex: "M", edu: 10, concern: "mild", famhx: "yes", func: "one", cond: ["hypertension"], hearing: "ok", phqA: 0, phqB: 1, free: 3, cued: 1, animals: 14 },
  { name: "Carmen Ortiz", dob: "1957-08-14", awaiting: true },
  { name: "Henry Abbott", dob: "1953-02-19", awaiting: true },
];

// Patients with several visits, to demo the trend chart + confirmed-decline flag. Risk factors stay
// constant; recall/fluency change across visits. (All complete "now" — see note in main.)
const LONGITUDINAL = [
  // Declining: free recall 5 -> 3 -> 2, fluency 20 -> 14 -> 9  => triggers the decline flag.
  { name: "Walter Brennan", dob: "1946-04-10", sex: "M", edu: 12, concern: "mild", famhx: "yes", func: "one", cond: ["hypertension"], hearing: "ok", phqA: 0, phqB: 0,
    visits: [{ free: 5, cued: 0, animals: 20 }, { free: 3, cued: 0, animals: 14 }, { free: 2, cued: 0, animals: 9 }] },
  // Stable: recall 5/5/4, fluency steady => no decline flag.
  { name: "Grace Tan", dob: "1951-09-02", sex: "F", edu: 16, concern: "none", famhx: "no", func: "none", cond: [], hearing: "ok", phqA: 0, phqB: 0,
    visits: [{ free: 5, cued: 0, animals: 22 }, { free: 5, cued: 0, animals: 21 }, { free: 4, cued: 0, animals: 20 }] },
];

async function getAuth() {
  if (process.env.SEED_BEARER) return { Authorization: `Bearer ${process.env.SEED_BEARER}` };

  // Discover Supabase config from the target server itself (so you needn't paste the anon key).
  let supabaseUrl = process.env.SUPABASE_URL;
  let anon = process.env.SUPABASE_ANON_KEY;
  if (!supabaseUrl || !anon) {
    try {
      const cfg = await (await fetch(`${BASE}/config`)).json();
      supabaseUrl = supabaseUrl || cfg.supabaseUrl;
      anon = anon || cfg.supabaseAnonKey;
    } catch { /* server unreachable or no /config; handled below */ }
  }

  // A configured (live) server -> require clinician credentials and do a real password sign-in.
  if (supabaseUrl && anon) {
    const email = process.env.CLINICIAN_EMAIL;
    const password = process.env.CLINICIAN_PASSWORD;
    if (!email || !password) {
      throw new Error(
        `${BASE} is a live server — set your clinician login and re-run:\n` +
        `  $env:CLINICIAN_EMAIL="clinician@demo.co"\n` +
        `  $env:CLINICIAN_PASSWORD="<your password>"\n` +
        `  node scripts/seed-patients.mjs`,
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

  // No Supabase on the target -> local dev server using the x-dp-claims shim.
  const cid = process.env.CLINICIAN_ID || "clinician-001";
  console.log(`Dev-shim server at ${BASE} — using clinician_id="${cid}"`);
  return { "x-dp-claims": JSON.stringify({ role: "clinician", clinician_id: cid }) };
}

async function main() {
  const auth = await getAuth();
  let completed = 0, awaiting = 0, failed = 0;

  for (const p of PROFILES) {
    const created = await fetch(`${BASE}/clinic/screenings`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ patientLabel: p.name, patientDob: p.dob }),
    });
    if (!created.ok) {
      console.error(`✗ create failed for ${p.name}: ${created.status} ${await created.text()}`);
      failed++;
      continue;
    }
    const { token } = await created.json();

    if (p.awaiting) {
      console.log(`• ${p.name} — invited (awaiting)`);
      awaiting++;
      continue;
    }

    if (await completeScreening(token, p, {})) {
      console.log(`✓ ${p.name} — completed`);
      completed++;
    } else {
      console.error(`✗ submit failed for ${p.name}`);
      failed++;
    }
  }

  // Longitudinal patients: multiple visits so the trend chart + decline flag are demoable.
  // (All visits complete "now" — true backdated dates need direct DB access; the trend shape + decline
  // flag still render from the per-visit scores.)
  for (const p of LONGITUDINAL) {
    const created = await fetch(`${BASE}/clinic/screenings`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ patientLabel: p.name, patientDob: p.dob }),
    });
    if (!created.ok) { console.error(`✗ create failed for ${p.name}: ${created.status}`); failed++; continue; }
    const { token, patientId } = await created.json();
    let visits = (await completeScreening(token, p, p.visits[0])) ? 1 : 0;
    for (let i = 1; i < p.visits.length; i++) {
      const re = await fetch(`${BASE}/clinic/patients/${patientId}/screen`, { method: "POST", headers: auth });
      if (!re.ok) break;
      if (await completeScreening((await re.json()).token, p, p.visits[i])) visits++;
    }
    console.log(`✓ ${p.name} — ${visits} visits`);
    completed += visits;
  }

  console.log(`\nDone. ${completed} completed, ${awaiting} awaiting, ${failed} failed. Open /clinic to view.`);
}

// Complete a screening's Five-Word Test to a given performance (perf overrides the profile defaults).
async function completeScreening(token, p, perf) {
  const spec = await (await fetch(`${BASE}/screening/${token}`)).json();
  const words = spec.words.en;
  const free = Number.isInteger(perf.free) ? perf.free : p.free;
  const cuedN = Number.isInteger(perf.cued) ? perf.cued : p.cued;
  const animals = Number.isInteger(perf.animals) ? perf.animals : p.animals;
  const payload = {
    sex: p.sex, educationYears: p.edu, memoryConcern: p.concern, familyHistory: p.famhx,
    functionalDifficulty: p.func, conditions: p.cond, hearing: p.hearing,
    phq2LittleInterest: p.phqA, phq2Down: p.phqB,
    immediateCued: words.slice(),
    freeRecall: words.map((w, i) => (i < free ? w : "")),
    delayedCued: words.map((w, i) => (i >= free && i - free < cuedN ? w : "")),
    fluencyAnimals: ANIMALS.slice(0, animals),
    consent: { accepted: true, secondaryUse: false },
    lang: "en",
  };
  const r = await fetch(`${BASE}/screening/${token}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  return r.ok;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
