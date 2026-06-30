// Seed the patient list with example patients for a demo.
//
// It drives the REAL endpoints (POST /clinic/screenings to register, then POST /screening/:token to
// submit answers), so each patient's risk is computed by the actual deterministic engine — varied,
// not hand-faked. Records are scoped to the clinician you authenticate as, exactly like a real one.
//
// 8 patients complete the questionnaire (a spread of low / some / elevated risk); 2 stay "Awaiting".
//
// Usage (PowerShell), against your deployment:
//   $env:BASE_URL="https://web-production-b8565.up.railway.app"
//   $env:SUPABASE_URL="https://vhdbugpbphrxwonkcqlk.supabase.co"
//   $env:SUPABASE_ANON_KEY="<anon key>"
//   $env:CLINICIAN_EMAIL="clinician@demo.co"
//   $env:CLINICIAN_PASSWORD="<password>"
//   node scripts/seed-patients.mjs
//
// Local dev (server has no Supabase -> dev shim): just set BASE_URL (defaults to localhost:3000);
// it falls back to the x-dp-claims clinician shim (CLINICIAN_ID, default "clinician-001").

const BASE = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");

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

async function getAuth() {
  if (process.env.SEED_BEARER) return { Authorization: `Bearer ${process.env.SEED_BEARER}` };
  const { SUPABASE_URL, SUPABASE_ANON_KEY, CLINICIAN_EMAIL, CLINICIAN_PASSWORD } = process.env;
  if (SUPABASE_URL && SUPABASE_ANON_KEY && CLINICIAN_EMAIL && CLINICIAN_PASSWORD) {
    const r = await fetch(`${SUPABASE_URL.replace(/\/$/, "")}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { "content-type": "application/json", apikey: SUPABASE_ANON_KEY },
      body: JSON.stringify({ email: CLINICIAN_EMAIL, password: CLINICIAN_PASSWORD }),
    });
    if (!r.ok) throw new Error(`Supabase sign-in failed: ${r.status} ${await r.text()}`);
    const j = await r.json();
    if (!j.access_token) throw new Error("Supabase sign-in returned no access_token");
    console.log(`Authenticated as ${CLINICIAN_EMAIL}`);
    return { Authorization: `Bearer ${j.access_token}` };
  }
  const cid = process.env.CLINICIAN_ID || "clinician-001";
  console.log(`No Supabase creds — using dev shim clinician_id="${cid}" (works only against a dev-shim server)`);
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

    // Fetch the patient's Five-Word Test form, then answer it to the configured performance.
    const spec = await (await fetch(`${BASE}/screening/${token}`)).json();
    const words = spec.words.en;
    const free = words.map((w, i) => (i < p.free ? w : ""));
    const cued = words.map((w, i) => (i >= p.free && i - p.free < p.cued ? w : ""));
    const payload = {
      sex: p.sex, educationYears: p.edu, memoryConcern: p.concern, familyHistory: p.famhx,
      functionalDifficulty: p.func, conditions: p.cond, hearing: p.hearing,
      phq2LittleInterest: p.phqA, phq2Down: p.phqB,
      immediateCued: words.slice(), freeRecall: free, delayedCued: cued,
      fluencyAnimals: ANIMALS.slice(0, p.animals), lang: "en",
    };
    const submit = await fetch(`${BASE}/screening/${token}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (submit.ok) {
      console.log(`✓ ${p.name} — completed`);
      completed++;
    } else {
      console.error(`✗ submit failed for ${p.name}: ${submit.status} ${await submit.text()}`);
      failed++;
    }
  }

  console.log(`\nDone. ${completed} completed, ${awaiting} awaiting, ${failed} failed. Open /clinic to view.`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
