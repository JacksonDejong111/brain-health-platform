# Multi-brand demo reskins (Dedalus · Getronics · Läberit/SINASUITE)

Three hospital-brand skins of the **same** dementIA product — the clinician **dashboard** (`apps/clinic`)
and the patient **questionnaire** (`apps/screen`) — with **sign-in removed**, built from
`RESKIN-PLAYBOOK.md`.

## What this is (and what it deliberately is not)

- **Branded DEMO instances on synthetic data.** Sign-in is removed and the apps run on the server's
  demo/dev-shim mode with seeded sample data — safe to hand a company for a pitch.
- **Not a real deployment.** The confidentiality firewall forbids un-authenticated access to real
  patient data, so these must run against a **demo-mode server** (no `SUPABASE_URL` configured). On the
  live PHI server the branded routes still fall behind the API's auth (no data shown) — no breach, but
  not useful there.
- **The originals are untouched.** `/clinic` and `/screen` are byte-for-byte the base apps. A brand is
  only a map of CSS custom-property overrides + a logo, injected on top (the playbook mechanism).

## How it works

`brand.js` is the whole overlay. The server (`app.ts`) serves the **base** `index.html` at
`/brands/clinic` and `/brands/screen` with two lines injected before `</head>`:

```html
<script>window.__BRAND_APP__="clinic"</script>
<script src="/brands/brand.js"></script>
```

`brand.js` then, based on `?brand=<id>`:
1. sets each brand token via `documentElement.style.setProperty(...)` (beats the stylesheet `:root`),
2. stamps `data-brand=<id>` and injects a tiny stylesheet for the one hardcoded surface (the
   questionnaire's top band) + the brand focus ring,
3. sets the per-brand language (`dp_lang`) and forces light (removes the dark-mode toggle),
4. removes the sign-in / reset / MFA surfaces,
5. swaps the logo for `/brands/<id>/logo.png` (falls back to a text wordmark until the PNG is added),
6. on the questionnaire, mints a demo screening token so it renders without a real invite.

Risk colours (`--risk-*`) are intentionally **not** rebranded — green/amber/red carry clinical meaning.

## URLs

| | Dashboard | Questionnaire |
|---|---|---|
| Landing | `/brands` | |
| Dedalus | `/brands/clinic?brand=dedalus` | `/brands/screen?brand=dedalus` |
| Getronics | `/brands/clinic?brand=getronics` | `/brands/screen?brand=getronics` |
| Läberit | `/brands/clinic?brand=laberit` | `/brands/screen?brand=laberit` |

## Run it (demo mode)

```
npm run demo      # builds, seeds synthetic data, boots on PGlite with no Supabase (sign-in off)
# then open http://localhost:3000/brands
```

## Logos

Drop each brand's logo at `apps/brands/public/<brand>/logo.svg` **or** `logo.png` (`dedalus`,
`getronics`, `laberit`). `brand.js` tries `.svg` first, then `.png`, then falls back to a text wordmark,
so the pages are never broken and **no rebuild is needed** — just refresh.

Guidance:
- **Transparent background**, trimmed to the mark. For PNG, export ~2–3× the display height (the logo
  renders ~30px tall) so it stays crisp on high-DPI screens; SVG scales freely.
- **Colour for the surface it sits on.** Dedalus and Getronics now have **white** chrome (sidebar +
  topbar), so use the normal full-colour logo (blue Dedalus / green Getronics). Läberit keeps a **dark
  navy** sidebar/band, so use a **white/reversed** logo there.
- The logo shows next to the "dementIA" wordmark (co-branding), in the sidebar and the collapsed-sidebar
  topbar. If a specific logo needs a different height, tweak `.logo__img` height via a `[data-brand=…]`
  rule in `brand.js`.

## Fonts

The site CSP blocks external stylesheets, so Google Fonts can't be linked — the brand typefaces are
**self-hosted** instead. `apps/brands/public/fonts/` holds the Latin-subset `woff2` files (Montserrat
400–800 for Dedalus, Roboto 300–700 for Läberit; from `@fontsource`), declared in
`apps/brands/public/fonts.css`, which `brand.js` links on the branded routes only. Getronics' Helvetica
is a system font (no file). Because the files are served same-origin, the CSP (`style-src 'self'`,
`font-src` → `default-src 'self'`) allows them. A face is fetched only when a brand actually uses it.
To add a weight: drop the `woff2` in `fonts/` and add an `@font-face` line to `fonts.css`.

## Adding / editing a brand

Edit the `BRANDS` map in `brand.js` — one flat object of `--token: value`. No component code changes.
