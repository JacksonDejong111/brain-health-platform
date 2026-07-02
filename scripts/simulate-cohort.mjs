// Rebuild the clinic patient list with a full multi-domain demo cohort so EVERY CSV column is
// populated by the REAL engine (memory recall + recognition, clock, processing speed, fluency, mood,
// the storage/retrieval fusion pattern, coherent-profile, fusion signals, disposition, consent).
//
// It drives the actual endpoints (register -> GET spec -> submit answers -> set disposition), so each
// person's result is computed by the deterministic engine, not hand-faked. 13 patients complete the
// full questionnaire (a spread of reassure/monitor/clinical-review, storage vs retrieval, fast vs slow
// speed, good vs degenerate clock, one poor-encoding retest, one slow-recall validity flag, one consent
// withdrawal); 2 stay "Awaiting". Existing patients are DELETED first (org-scoped, via the API).
//
// NOTE: this is a demo cohort intentionally built so every field is filled — all 13 have some delayed-
// recall miss, so `memory_fusion_pattern` is set for everyone. Real cohorts include intact-recall
// worried-well whose pattern column is legitimately blank.
//
// Usage (PowerShell), against your live deployment — you only need email + password:
//   $env:CLINICIAN_EMAIL="clinician@demo.co"
//   $env:CLINICIAN_PASSWORD="<password>"
//   node scripts/simulate-cohort.mjs
// Target a different server with BASE_URL; a local dev server uses the x-dp-claims shim automatically.

const BASE = (process.env.BASE_URL || "https://web-production-b8565.up.railway.app").replace(/\/$/, "");

const ANIMALS = [
  "dog", "cat", "horse", "cow", "sheep", "pig", "goat", "lion", "tiger", "bear",
  "wolf", "fox", "deer", "rabbit", "mouse", "elephant", "giraffe", "zebra", "monkey", "whale",
  "dolphin", "shark", "eagle", "owl", "duck",
];

// Each completed profile: intake + task performance knobs.
//   free/cued: delayed recall (total = free + cued; <=3 => positive, so a pattern is always computed)
//   recogHits/recogFalse: recognition trial -> preserved(>=4 hits, <=1 false)=retrieval, else storage
//   clock: "good" (spanning draw) | "degenerate" (bunched) ; speed: "fast" (48 correct) | "slow" (11)
//   slowRecall: free-recall took >120s (lookup-timing validity flag); poorEncoding: words not learned
//   disp: clinician disposition ("reassured" | "invited"); withdraw: withdraw consent afterwards
//   visits: for longitudinal patients, per-visit performance oldest -> newest (space-demo-visits.mjs
//   dates them, newest = today). Declining trajectories should trip the decline flag + trend chart.
const V = (free, cued, recogHits, recogFalse, clock, speed, animals) => ({ free, cued, recogHits, recogFalse, clock, speed, animals });
const COMPLETED = [
  { name: "Ada Fenwick", dob: "1961-05-12", mrn: "MRN-1001", sex: "F", edu: 16, concern: "mild", famhx: "no", func: "none", cond: ["hypertension"], hearing: "ok", phqA: 0, phqB: 0, disp: "reassured", secondary: true,
    visits: [V(5, 0, 5, 0, "good", "fast", 21), V(5, 0, 5, 0, "good", "fast", 20), V(4, 0, 5, 0, "good", "fast", 21)] }, // stable / healthy
  { name: "Bruno Salazar", dob: "1959-02-24", mrn: "MRN-1002", sex: "M", edu: 14, concern: "mild", famhx: "no", func: "none", cond: ["hypertension"], hearing: "ok", phqA: 0, phqB: 0, free: 3, cued: 0, recogHits: 5, recogFalse: 0, clock: "good", speed: "fast", animals: 19, disp: "reassured", secondary: false, withdraw: true },
  { name: "Clara Nwosu", dob: "1963-09-30", mrn: "MRN-1003", sex: "F", edu: 18, concern: "mild", famhx: "no", func: "none", cond: ["hypertension"], hearing: "ok", phqA: 2, phqB: 2, free: 2, cued: 1, recogHits: 4, recogFalse: 1, clock: "good", speed: "fast", animals: 20, disp: "reassured", secondary: true },
  { name: "Dmitri Volkov", dob: "1957-11-08", mrn: "MRN-1004", sex: "M", edu: 12, concern: "definite", famhx: "no", func: "none", cond: ["hypertension"], hearing: "ok", phqA: 3, phqB: 1, disp: "reassured", secondary: false,
    visits: [V(4, 0, 5, 0, "good", "fast", 18), V(4, 0, 5, 0, "good", "fast", 17)] }, // stable
  { name: "Farida Haddad", dob: "1954-04-03", mrn: "MRN-1005", sex: "F", edu: 9, concern: "mild", famhx: "yes", func: "one", cond: ["diabetes"], hearing: "untreated", phqA: 1, phqB: 1, free: 1, cued: 1, recogHits: 3, recogFalse: 1, clock: "good", speed: "slow", animals: 14, disp: "invited", secondary: true },
  { name: "Gustavo Lima", dob: "1951-07-19", mrn: "MRN-1006", sex: "M", edu: 11, concern: "definite", famhx: "yes", func: "one", cond: ["hypertension"], hearing: "ok", phqA: 1, phqB: 0, disp: "invited", secondary: false,
    visits: [V(3, 0, 4, 0, "good", "fast", 15), V(2, 0, 3, 1, "degenerate", "slow", 11), V(0, 0, 1, 2, "degenerate", "slow", 8)] }, // declining
  { name: "Hana Kim", dob: "1953-12-27", mrn: "MRN-1007", sex: "F", edu: 13, concern: "mild", famhx: "no", func: "one", cond: ["hypertension"], hearing: "ok", phqA: 0, phqB: 1, disp: "invited", secondary: true,
    visits: [V(4, 0, 5, 0, "good", "fast", 18), V(3, 0, 4, 1, "good", "fast", 14), V(1, 0, 2, 2, "degenerate", "slow", 10)] }, // declining
  { name: "Ibrahim Diallo", dob: "1949-08-15", mrn: "MRN-1008", sex: "M", edu: 10, concern: "definite", famhx: "yes", func: "one", cond: ["hypertension", "diabetes"], hearing: "untreated", phqA: 1, phqB: 1, free: 1, cued: 0, recogHits: 2, recogFalse: 2, clock: "degenerate", speed: "slow", animals: 11, disp: "invited", secondary: false },
  { name: "Judith Palmer", dob: "1946-03-21", mrn: "MRN-1009", sex: "F", edu: 12, concern: "definite", famhx: "yes", func: "multi", cond: ["hypertension"], hearing: "untreated", phqA: 1, phqB: 2, free: 0, cued: 0, recogHits: 1, recogFalse: 3, clock: "degenerate", speed: "slow", animals: 9, disp: "invited", secondary: true },
  { name: "Kofi Mensah", dob: "1944-10-05", mrn: "MRN-1010", sex: "M", edu: 8, concern: "definite", famhx: "yes", func: "multi", cond: ["hypertension", "diabetes"], hearing: "untreated", phqA: 2, phqB: 1, free: 0, cued: 0, recogHits: 0, recogFalse: 2, clock: "degenerate", speed: "slow", animals: 8, disp: "invited", secondary: false },
  { name: "Liang Chen", dob: "1943-06-11", mrn: "MRN-1011", sex: "M", edu: 14, concern: "definite", famhx: "yes", func: "multi", cond: ["diabetes"], hearing: "ok", phqA: 1, phqB: 1, free: 1, cued: 0, recogHits: 1, recogFalse: 4, clock: "degenerate", speed: "slow", animals: 10, disp: "invited", secondary: true },
  { name: "Mabel Ross", dob: "1950-01-29", mrn: "MRN-1012", sex: "F", edu: 12, concern: "definite", famhx: "no", func: "one", cond: ["hypertension"], hearing: "untreated", phqA: 0, phqB: 0, free: 0, cued: 0, recogHits: 2, recogFalse: 1, clock: "good", speed: "fast", animals: 12, disp: "reassured", secondary: false, poorEncoding: true },
  { name: "Nils Berg", dob: "1956-05-17", mrn: "MRN-1013", sex: "M", edu: 15, concern: "mild", famhx: "no", func: "none", cond: ["hypertension"], hearing: "ok", phqA: 0, phqB: 0, disp: "reassured", secondary: true,
    visits: [V(5, 0, 5, 0, "good", "fast", 20), V(4, 0, 5, 0, "good", "fast", 19)] }, // stable
];

const AWAITING = [
  { name: "Olivia Grant", dob: "1958-03-06", mrn: "MRN-1014" },
  { name: "Pieter de Vries", dob: "1952-10-22", mrn: "MRN-1015" },
];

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
          `  $env:CLINICIAN_EMAIL="clinician@demo.co"\n  $env:CLINICIAN_PASSWORD="<password>"\n  node scripts/simulate-cohort.mjs`,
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The /screening/* routes are strictly rate-limited (20/min/IP). We make 2 such calls per completed
// patient, so we pace between patients and retry on 429 (fixed-window; wait for the next window).
async function fetchRetry(url, opts = {}, tries = 6) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, opts);
    if (r.status !== 429) return r;
    const wait = Number(r.headers.get("retry-after")) * 1000 || 15000;
    console.log(`  rate-limited (429); waiting ${Math.round(wait / 1000)}s…`);
    await sleep(wait);
  }
  return fetch(url, opts);
}

async function clearExisting(auth) {
  const res = await fetch(`${BASE}/clinic/patients`, { headers: auth });
  if (!res.ok) throw new Error(`list patients failed: ${res.status} ${await res.text()}`);
  const ids = ((await res.json()).patients || []).map((p) => p.id);
  if (!ids.length) { console.log("No existing patients to delete."); return 0; }
  const del = await fetch(`${BASE}/clinic/patients/delete`, { method: "POST", headers: json(auth), body: JSON.stringify({ ids }) });
  if (!del.ok) throw new Error(`delete failed: ${del.status} ${await del.text()}`);
  console.log(`Deleted ${ids.length} existing patient(s).`);
  return ids.length;
}

/** Build the full multi-domain answer payload. Intake/consent come from the profile `p`; the per-visit
 *  task performance comes from `perf` (a single-visit profile IS its own perf). */
function buildPayload(spec, p, perf) {
  if (!spec || !spec.words || !spec.words.en) {
    throw new Error(`screening spec missing words (got: ${JSON.stringify(spec).slice(0, 120)})`);
  }
  const words = spec.words.en;
  const targets = words;
  const distractors = (spec.recognitionOptions?.en || []).filter((w) => !targets.includes(w));
  const symbols = spec.speed?.symbols || [];
  const key = spec.speed?.key || {};
  const speedCorrect = perf.speed === "fast" ? 48 : 11;
  const speedResponses = Array.from({ length: speedCorrect }, (_, i) => {
    const s = symbols[i % symbols.length];
    return { symbol: s, answer: key[s], t: i * 300 };
  });
  const clockStrokes = perf.clock === "degenerate"
    ? [Array.from({ length: 15 }, (_, i) => ({ x: 150 + (i % 2), y: 150, t: i * 100 }))]
    : [Array.from({ length: 20 }, (_, i) => ({ x: 20 + i * 13, y: 40 + (i % 6) * 40, t: i * 120 }))];

  return {
    sex: p.sex, educationYears: p.edu, memoryConcern: p.concern, familyHistory: p.famhx,
    functionalDifficulty: p.func, conditions: p.cond, hearing: p.hearing,
    phq2LittleInterest: p.phqA, phq2Down: p.phqB,
    immediateCued: perf.poorEncoding ? ["x", "x", "x", "x", "x"] : words.slice(),
    freeRecall: words.map((w, i) => (i < perf.free ? w : "")),
    delayedCued: words.map((w, i) => (i >= perf.free && i - perf.free < perf.cued ? w : "")),
    recognition: [...targets.slice(0, perf.recogHits), ...distractors.slice(0, perf.recogFalse)],
    clock: { strokes: clockStrokes, width: 300, height: 300, elapsedMs: perf.clock === "degenerate" ? 8000 : 12000 },
    speed: { responses: speedResponses, elapsedMs: 60000 },
    fluencyAnimals: ANIMALS.slice(0, perf.animals),
    freeRecallElapsedMs: perf.slowRecall ? 200000 : 25000,
    consent: { accepted: true, secondaryUse: !!p.secondary },
    lang: "en",
  };
}

/** GET the token's task spec, submit one visit's answers, and pace under the /screening rate limit. */
async function completeVisit(token, p, perf) {
  const specRes = await fetchRetry(`${BASE}/screening/${token}`);
  if (!specRes.ok) return false;
  const payload = buildPayload(await specRes.json(), p, perf);
  const sub = await fetchRetry(`${BASE}/screening/${token}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload),
  });
  await sleep(6500); // 2 strict /screening calls per visit -> stay under 20/min
  return sub.ok;
}

async function main() {
  const auth = await getAuth();
  await clearExisting(auth);

  let completed = 0, awaiting = 0, failed = 0;

  let multiVisit = 0;
  for (const p of COMPLETED) {
    const created = await fetch(`${BASE}/clinic/screenings`, {
      method: "POST", headers: json(auth),
      body: JSON.stringify({ patientLabel: p.name, patientDob: p.dob, mrn: p.mrn }),
    });
    if (!created.ok) { console.error(`✗ create ${p.name}: ${created.status} ${await created.text()}`); failed++; continue; }
    const { token, patientId } = await created.json();

    // One visit for a single-screening profile; several (oldest -> newest) for a longitudinal one.
    const visits = p.visits && p.visits.length ? p.visits : [p];
    let ok = await completeVisit(token, p, visits[0]);
    for (let i = 1; i < visits.length && ok; i++) {
      const re = await fetch(`${BASE}/clinic/patients/${patientId}/screen`, { method: "POST", headers: auth });
      if (!re.ok) { console.error(`  (re-screen ${p.name} #${i + 1} failed: ${re.status})`); ok = false; break; }
      ok = await completeVisit((await re.json()).token, p, visits[i]);
    }
    if (!ok) { console.error(`✗ submit ${p.name}`); failed++; continue; }

    // Clinician disposition (fills the disposition column).
    const disp = await fetch(`${BASE}/clinic/patients/${patientId}/disposition`, {
      method: "POST", headers: json(auth), body: JSON.stringify({ disposition: p.disp, note: "demo cohort" }),
    });
    if (!disp.ok) console.error(`  (disposition failed for ${p.name}: ${disp.status})`);

    // Exercise the consent-withdrawal column on one patient.
    if (p.withdraw) {
      const w = await fetch(`${BASE}/clinic/patients/${patientId}/consent/withdraw`, { method: "POST", headers: auth });
      if (!w.ok) console.error(`  (withdraw failed for ${p.name}: ${w.status})`);
    }

    if (visits.length > 1) multiVisit++;
    console.log(`✓ ${p.name} — ${visits.length} visit${visits.length > 1 ? "s" : ""} (${p.disp}${p.withdraw ? ", consent withdrawn" : ""})`);
    completed++;
  }

  for (const p of AWAITING) {
    const created = await fetch(`${BASE}/clinic/screenings`, {
      method: "POST", headers: json(auth),
      body: JSON.stringify({ patientLabel: p.name, patientDob: p.dob, mrn: p.mrn }),
    });
    if (!created.ok) { console.error(`✗ create ${p.name}: ${created.status}`); failed++; continue; }
    console.log(`• ${p.name} — invited (awaiting)`);
    awaiting++;
  }

  console.log(`\nDone. ${completed} completed (${multiVisit} with multiple visits), ${awaiting} awaiting, ${failed} failed.`);
  console.log("Next: run `node scripts/space-demo-visits.mjs` (with DATABASE_URL) to date the visits");
  console.log("realistically (they all complete 'now' otherwise). Then open /clinic or GET /clinic/export.csv.");
}

main().catch((e) => { console.error(e); process.exit(1); });
