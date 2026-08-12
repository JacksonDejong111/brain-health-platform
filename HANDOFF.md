# Handoff — dementIA Brain‑Health Platform (+ Patient Timeline)

Master index and transfer checklist for the whole engagement. **Two products**, each delivered as
**branded reskins for the same three hospital vendors** — Dedalus, Getronics, and Läberit/SINASUITE.

**These run locally.** There is **no hosted infrastructure to hand over** — no Railway, no live server,
no shared database. A new owner clones the repo and runs one command. (An optional hosted‑deploy path
still exists in `DEPLOY.md` if the company ever wants it, but nothing is deployed as part of this
handover.)

> The three brand names, colors, and logos are **illustrative mockups** showing how the product would
> look inside each vendor's environment — not an endorsed partnership or official integration.

---

## 1. The two products / repositories

| Product | Repository | Stack | Reskins | How it runs |
|---|---|---|---|---|
| **dementIA — Brain‑Health Benefit Platform** (this repo) | `github.com/NotSupr3macy/brain-health-platform` | Node/Fastify API + embedded Postgres (PGlite) + dependency‑free vanilla‑JS PWA clients | **3 brands as ONE shared overlay** (`apps/brands`, selected by `?brand=`) | **Locally** — `npm run demo` (no external services) |
| **Patient Timeline** | `github.com/NotSupr3macy/MedicalTimelineDemo` | React 19 + TypeScript + Vite, front‑end only | **4 skins as separate app folders** (base + 3 brands) | **Locally** — `npm run dev` per app (see its HANDOFF) |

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

## 3. Run it locally (Node 20+) — this is the whole thing

```bash
npm install
npm run demo          # builds, seeds synthetic demo data, boots on embedded Postgres (PGlite)
                      # → open http://localhost:3000/   (brand hub at /brands)
npm run typecheck     # tsc --noEmit across the workspace
npm test              # vitest (firewall + engine + API tests)
```

`npm run demo` uses a local embedded database and the confidentiality firewall's dev‑shim login — **no
Supabase, no Railway, no secrets, no accounts.** Everything (all three brands, both surfaces, the demo
hub, the evaluation report) runs on `localhost:3000`.

**Only optional extra:** the conversational chat needs an Anthropic API key. Copy `.env.example` → `.env`
and set `ANTHROPIC_API_KEY` (the recipient uses **their own** key). Without it, the chat is simply off;
everything else works.

---

## 4. Secrets & configuration

**For local use: none.** The only optional value is `ANTHROPIC_API_KEY` (the chat) — and that's the
recipient's own key, kept in their local `.env` (git‑ignored), never in the repo.

Everything else in `.env.example` / `DEPLOY.md` (`DATABASE_URL`, `SUPABASE_*`, `SUPABASE_SERVICE_ROLE_KEY`,
etc.) is **only** for the optional hosted deploy path and is **not part of this handover**. If a Supabase
or Railway instance was stood up during development, it can simply be **shut down** — the product does
not depend on it.

> 🔐 If the company later chooses to host it (per `DEPLOY.md`), the real secrets (DB password, Supabase
> service‑role key, Anthropic key) go through a password manager / vault — never a repo or a shared doc.

---

## 5. Live infrastructure & the database

**None to hand over — and there is no database to transfer.**

- The **schema** is in the repo: `db/migrations/` (25 SQL migrations). The structure travels with the code.
- The **data** is **synthetic and generated at runtime** by `services/api/server/src/dev-seed.ts` — there
  is no real patient data anywhere.
- On `npm run demo` the app creates an **embedded Postgres (PGlite)** on the recipient's own machine,
  **auto‑applies the migrations**, and seeds the synthetic demo data. Nothing persistent, nothing to copy.

So there is no shared server, database, or domain tied to a personal account — nothing dies when the
previous owner's cloud accounts go away. Any dev‑time **Supabase** project holds only dev/synthetic data
and can simply be **paused or deleted**.

_(Optional, later: `DEPLOY.md` documents a Railway/Render + Supabase deploy if the company wants a hosted
version. That would be a fresh deployment, with its own fresh database, under the company's own accounts.)_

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
- [ ] **4. Confirm it runs locally** on the new owner's machine (`npm install` → `npm run demo` →
      `localhost:3000`). No infrastructure, accounts, or secrets required.
- [ ] **5. Share the decks** (Section 6) as **editable** to the company account.
- [ ] **6. This HANDOFF.md** indexes everything above and is kept up to date.
- [ ] **7. (Optional) Decommission** any dev‑time Supabase/Railway instance — nothing depends on it.

---

## 8. Related docs (this repo)
- **`README.md`** — what the platform is + quick start.
- **`DEPLOY.md`** — *optional* hosted deploy (Railway/Render + Supabase). Not needed for local use.
- **`SECURITY.md`** — the confidentiality firewall + security posture.
- **`apps/brands/README.md`** — how the three reskins work (overlay, logos, fonts).
- **`CLAUDE.md`** — deep project context / current‑state notes.

_Last updated by the prior owner. Fill in the ⬜ items above before handover._
