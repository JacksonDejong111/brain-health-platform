# apps/employee

The employee brain-health front door (Brief v2: "the bot is the front door here").

This is a minimal, dependency-free **PWA** (`public/` — `index.html`, `app.js`, `styles.css`,
`manifest.webmanifest`, `sw.js`) — a prototype, not the eventual React Native / Expo build. It is a
conversational chat UI over `POST /chat`:

- The LLM does I/O; the server's deterministic engine owns the result. The client renders the
  `decision` (heading/body/next step, "sensible first steps" to encourage, "not needed yet" defers,
  a talk-to-a-clinician CTA, distress note, footer) — it never decides anything.
- Served same-origin by the API at `/app` (so `fetch('/chat')` needs no CORS), enabled via the
  `clientDir` option / for local dev in `server.ts`. The service worker caches only the static shell;
  the chat itself (POST `/chat`) is always live and never cached (it is health data).
- Auth is a **dev shim** (`x-dp-claims` header), matching `services/api/server/src/auth.ts`. Real
  deployment replaces it with a verified Supabase JWT.

Run locally: start the API with an `ANTHROPIC_API_KEY` set (so `/chat` is enabled) and a DB
(`DP_PGLITE_DIR=./.pgdata` so transcripts persist), then open `http://localhost:3000/app`.

`employer-web/` and `clinician-web/` remain placeholders (see ../README.md).
