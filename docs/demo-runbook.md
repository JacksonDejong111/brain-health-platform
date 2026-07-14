# Demo run-book — live walkthrough for a stakeholder

A tight, repeatable script for showing the platform live on your laptop. Goal: he understands how it
works and can give feedback. Emphasis: **cost savings, privacy/legal, clinical credibility.**

Total time: ~10 minutes. Everything runs locally, no internet except the AI chat.

---

## One-time setup (do this before he arrives)

1. Put your Anthropic API key (needed for the live chat — the centerpiece) in a `.env` file at the
   repo root. Copy the template once:
   ```powershell
   Copy-Item .env.example .env
   ```
   Then edit `.env` and set `ANTHROPIC_API_KEY=sk-ant-...`. `npm run demo` loads `.env` automatically.
   (One-off alternative, no file: `$env:ANTHROPIC_API_KEY = 'sk-ant-...'` in the same PowerShell window.)
2. Launch everything with one command:
   ```powershell
   npm run demo
   ```
   This installs deps, runs both evaluation harnesses, seeds demo data, and starts the server. Wait
   for `@dp/api listening on ...`. You'll see a green line confirming the chat is enabled.
3. Open **http://localhost:3000/** in your browser. Do a full dry-run once so nothing surprises you.

> Dev mode = no logins required; each surface just opens. The clinician and employer screens come
> pre-seeded with demo data. If the chat says it's disabled, your API key wasn't set — stop, set it,
> re-run `npm run demo`.

---

## The walkthrough (in order)

### 0. The hub — http://localhost:3000/
> "This one page is the whole platform. Four surfaces, one for each kind of user, plus the evidence."

Click **"Start with How it works"** first.

### 1. How it works (the explanation)
Walk the four steps out loud:
> "Someone has a private conversation. A fixed, auditable formula does the scoring, **not** the AI —
> the AI only handles the words. It gives a clear routing decision. And a human clinician is always
> in the loop. It never diagnoses."

Then point at the three cards: **avoided over-testing** (the business case), **the employer can never
see it** (privacy/legal), **evidence-based, never a verdict** (clinical credibility).

### 2. Employee check-in — the live product (`/app`)
Click **Begin my check-in**. (First run shows a tiny profile form — date of birth, sex, years of
school. Fill it once; it's reused so the chat stays short.)

Suggested thing to type, so the conversation stays on a clean path:
> "I've been more forgetful lately — misplacing things and forgetting names."

Then answer its questions naturally. Talking points while it runs:
- "Notice it asks the kind of questions a real screen asks, in plain language."
- "It runs a short thinking task. The **engine** scores that, not the AI."
- When the result appears: "This is one of three safe routes. It explains the reasoning in the
  **How we read your answers** panel — that's the proof it's tracking the person's data, not guessing."
- Point out the **Share with the care team** control: "Nothing reaches a clinician without explicit
  consent."

### 3. Clinician portal (`/clinician-app`)
> "The clinician sees **only** people who consented to share. Not a list of everyone."

Point out: the routing label is a prompt ("prompt clinical evaluation"), **never a diagnosis**; the
safety flags carried from the conversation; the **Acknowledge** button (the handoff loop).

### 4. Employer dashboard (`/employer`) — the privacy story
> "This is what the employer sees. Aggregate numbers only. No names, no chats, no results. They are
> **structurally** unable to reach an individual's health data — it's blocked at the database, not
> just hidden on screen. That's what the ADA and GDPR require for a voluntary wellness benefit."

If numbers are hidden, that's the k-anonymity floor protecting small groups — also a feature.

### 5. Evidence report (`/demo/report.html`)
Read the **In plain language** box at the top out loud. Then:
> "We ran tens of thousands of test cases through the real engine. It safely clears most people and
> escalates only a few. It stays accurate when we make conditions deliberately hard. And we ran the
> method end to end on a small set of **real** labeled patient data to prove the pipeline works on
> real inputs."

Be honest, it lands better — say the caveat in the same breath: "The big run is simulated people, so
it proves the design is correct, not a real success rate. The real-data run used an **enriched research
cohort scored with a clinician's memory test, not our own tasks**, so it shows the method's shape holds
— it is **not** a clinical accuracy claim. A real accuracy figure needs larger labeled datasets that
use our signals, which is the next step."

### Close
> "Everything here is a working prototype. The numbers are placeholders pending real calibration data
> and clinical sign-off. What I want from you: where should we focus next?"

---

## If something goes sideways
- **Chat disabled / errors:** API key not set, or no internet. Set `ANTHROPIC_API_KEY`, re-run.
- **Chat wanders or the safety screen appears:** the AI is live, so it can react to what's typed.
  Stick to the memory-concern script above; avoid mentioning self-harm or sudden severe symptoms
  unless you want to show the safety interrupt on purpose.
- **Portals empty:** the seed didn't run. Restart `npm run demo` (it seeds on boot).
- **Weird database error on start:** an old data dir. Close the server, delete
  `%LOCALAPPDATA%\dp-pglite`, re-run. (It lives outside OneDrive on purpose — OneDrive corrupts it.)

---

## After his feedback
Bring it back here. Most requests will be copy/wording, what each role sees, or which numbers to
show — all quick to change. Deeper asks (real accuracy) route to the calibration-data plan.
