# Handoff — dementIA Brain‑Health Platform (+ Patient Timeline)

Master index and transfer checklist for the whole engagement. **Two products**, each delivered as
**branded reskins for the same three hospital vendors** — Dedalus, Getronics, and Läberit/SINASUITE.
This document is the single place a new owner starts; each repo also has its own run docs.

> The three brand names, colors, and logos are **illustrative mockups** showing how the product would
> look inside each vendor's environment — not an endorsed partnership or official integration.

---

## 1. The two products / repositories

| Product | Repository | Stack | Reskins | Secrets? | Live infra |
|---|---|---|---|---|---|
| **dementIA — Brain‑Health Benefit Platform** (this repo) | `github.com/NotSupr3macy/brain-health-platform` | Node/Fastify API + Supabase/Postgres + Python FastAPI analytics; dependency‑free vanilla‑JS PWA clients | **3 brands as ONE shared overlay** (`apps/brands`, selected by `?brand=`) | **Yes** — DB, Supabase, Anthropic | **Railway (or Render) + Supabase** |
| **Patient Timeline** | `github.com/NotSupr3macy/MedicalTimelineDemo` | React 19 + TypeScript + Vite, front‑end only | **4 skins as separate app folders** (base + 3 brands) | **No** API keys — but git‑ignored **PHI CSVs** (see its HANDOFF) | Static hosting (see its `DEPLOY.md`) |

The two products intentionally reskin **differently**: this platform uses a single shared overlay
(base apps stay byte‑untouched, brand via URL param); the Timeline uses one Vite app per brand. Both
are in **one repo each** — nothing is transferred three or four times.

---

## 2. The reskins in THIS repo

All three brands are the **same** product with a CSS‑variable overlay + logo on top — no logic fork.

- Overlay + landing: `apps/brands/` (see **`apps/brands/README.md`** for the full mechanism).
- URLs: `/brands` (hub) → `/brands/clinic?brand=<id>` (dashboard) and `/brands/screen?brand=<id>`
  (questionnaire), where `<id>` = `dedalus` | `getronics` | `laberit`.
- Each brand ships its own logo (`apps/brands/public/<id>/logo.png`) + self‑hosted fonts
  (`apps/brands/public/fonts/`); risk colors are **not** rebranded (they carry clinical meaning).
- In demo mode each brand has its **own independent roster** (a per‑brand demo clinician), so an action
  on one brand does not appear on the others.

---

## 3. Run it locally (Node 20+)

```bash
npm install
npm run demo          # builds, seeds synthetic data, boots on local PGlite (no Supabase, dev‑shim auth)
                      # → open http://localhost:3000/  (brand hub at /brands)
npm run typecheck     # tsc --noEmit across the workspace
npm test              # vitest (firewall + engine + API tests)
```

`npm run demo` needs **no secrets** — it runs on embedded Postgres with the confidentiality firewall's
dev‑shim. The chat centerpiece additionally needs `ANTHROPIC_API_KEY` in `.env` (see `.env.example`).
For a **real, authenticated deploy** (Supabase login, firewall enforced), follow **`DEPLOY.md`**.

---

## 4. Secrets & configuration — NAMES only (values go in the vault, never in the repo)

Authoritative references: **`.env.example`** (local) and **`DEPLOY.md`** (production, step by step).

**Required for a production deploy**
- `DATABASE_URL` — Supabase Postgres connection string **(contains the DB password — SECRET)**
- `SUPABASE_URL`, `SUPABASE_ANON_KEY` — public / client‑safe (served to the browser via `/config`)
- `SUPABASE_SERVICE_ROLE_KEY` — **SECRET** (backend‑only; bypasses RLS)
- `ANTHROPIC_API_KEY` — **SECRET** (the conversational chat)
- `FAST_TRACK_CLINICIAN_ID` — the single configured clinician the platform routes referrals to
- `NODE_ENV=production` — turns **off** the dev‑shim so the firewall is real
- Plus the **Custom Access Token hook** applied once in Supabase (DEPLOY.md step 2) so real logins carry
  the product role/tenant/clinician claims.

**Optional / feature‑gated** (blank = feature off): `NOTIFY_WEBHOOK_URL` / `NOTIFY_TOKEN`,
`FHIR_BASE_URL` / `FHIR_TOKEN`, `SCREENING_AUDIO_BUCKET`, `REQUIRE_MFA`, `ANALYTICS_URL`,
`DATABASE_SSL`, `PGSSL_CA` / `PGSSL_STRICT`, `CONFIG_ENFORCE_SIGNOFF`, `LLM_SUBPROCESSOR_APPROVED`.

> 🔐 **SECRET values** (`DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`) must move
> through a **password manager / vault**, never a repo or a shareable doc. `SUPABASE_URL` and
> `SUPABASE_ANON_KEY` are public and safe to share.

---

## 5. Live infrastructure — NOT covered by a GitHub transfer (hand off separately)

The running products die with the personal account unless ownership moves. For each, add the company as
**owner/admin** (or transfer):

- **Supabase project** — Postgres DB + Auth + the access‑token hook + storage.
  > ⬜ FILL IN: project ref / dashboard URL, and current owner account.
- **Railway (or Render) service** — the persistent Node host running this repo.
  > ⬜ FILL IN: project/service name + URL, or "not deployed yet."
- **Python analytics (FastAPI)** — optional; only if `services/analytics` is deployed.
  > ⬜ FILL IN: host/URL, or "runs locally only."
- **Domain(s) / DNS** and any third‑party services (email/notify, etc.).
  > ⬜ FILL IN.

Live URLs of the deployed reskins:
> ⬜ FILL IN per brand (dashboard + questionnaire), or mark which are deployed vs. local‑only.

---

## 6. Decks & design assets

> ⬜ FILL IN: location of the `.pptx` file(s), and the Canva design(s) — share **editable** with, or
> transfer to, the company account.

---

## 7. Transfer checklist (the new owner verifies each)

- [ ] **1. Confirm destination.** Company **GitHub Organization**? If none, create one (or create it and
      transfer org ownership to the company).  ⬜ FILL IN: org name.
- [ ] **2. Transfer both repositories** (`brain-health-platform` + `MedicalTimelineDemo`) via **Settings →
      General → Danger Zone → Transfer ownership** to the org (or the boss's account). *Interim if a full
      transfer isn't possible yet:* add the boss and Jose Maria as **Admins** (Settings → Collaborators).
- [ ] **3. Each repo is self‑sufficient.** This repo: `README.md`, `DEPLOY.md`, `SECURITY.md`,
      `.env.example`, `apps/brands/README.md`, this `HANDOFF.md`. Timeline repo: its own `HANDOFF.md`,
      `DEPLOY.md`, `README.md`, `RESKIN-PLAYBOOK.md`.
- [ ] **4. Transfer live infrastructure** (Section 5): Supabase, Railway/Render, analytics host, domains →
      company ownership/admin.
- [ ] **5. Move secret VALUES** (Section 4) through the company's **password manager / vault**. Never in a
      repo or a doc with a shareable link.
- [ ] **6. Share the decks** (Section 6) as **editable** to the company account.
- [ ] **7. This HANDOFF.md** indexes everything above and is kept up to date.

---

## 8. Related docs (this repo)
- **`README.md`** — what the platform is + quick start.
- **`DEPLOY.md`** — full production deploy (Railway/Render + Supabase), env vars, the auth hook, demo accounts.
- **`SECURITY.md`** — the confidentiality firewall + security posture.
- **`apps/brands/README.md`** — how the three reskins work (overlay, logos, fonts).
- **`CLAUDE.md`** — deep project context / current‑state notes.

_Last updated by the prior owner. Fill in the ⬜ items above before handover._
