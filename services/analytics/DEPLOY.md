# Deploying the analytics service (self-hosted speech-to-text)

The analytics service is **not deployed by default** — the root `Procfile` only runs the Node API. To
turn on **cross-browser voice** (the `/transcribe` endpoint using in-house Whisper, so Edge/Firefox work),
deploy this directory as a **second Railway service**. Patient voice never leaves your infrastructure.

## 1. Create the service (Railway)

1. In the **same Railway project** as the API, **New → GitHub Repo** (this repo).
2. Open the new service → **Settings**:
   - **Root Directory**: `services/analytics` (so it builds the `Dockerfile` here).
   - Railway auto-detects the Dockerfile — no start command needed (it binds `$PORT`).
   - **Do NOT give it a public domain.** Leave it private; only the API needs to reach it.
3. **Resources**: give it **≥ 1 GB RAM**. faster-whisper's `base` model holds ~0.5–1 GB resident.
   - Lighter option: set env `WHISPER_MODEL=tiny` (~0.4 GB, less accurate). `base` is the default.
4. Deploy. The first build downloads + bakes the model into the image (a few minutes).

## 2. Point the API at it

On the **Node API** service, set:

```
ANALYTICS_URL = http://<analytics-service-name>.railway.internal:8000
```

- Use Railway **private networking** (`*.railway.internal`) so the transcription service is never exposed
  publicly — it has no auth of its own; only the API should call it.
- The port is the one the analytics service listens on (Railway's `$PORT`; the container defaults to 8000).
  Check the analytics service's networking tab for the exact internal address/port.

Redeploy the API. That's it — the screening's record-and-transcribe fallback now works in Edge/Firefox.

## Notes

- **Best-effort:** if the analytics service is down/unreachable, `/screening/:token/transcribe` returns an
  empty transcript (200) and the client falls back to typing. Nothing breaks.
- **Optional env:** `WHISPER_MODEL` (`base` | `tiny` | `small` | …), `WHISPER_DEVICE` (`cpu`),
  `WHISPER_COMPUTE` (`int8`).
- **Privacy:** transcription is in-house (no third-party). The audio sent for transcription is transient
  unless the patient also gave the audio-storage opt-in (then it's kept in the private `screening-audio`
  bucket). The transient-processing wording is part of the consent placeholder still pending legal review.
- **Local dev:** `pip install -e ".[stt]"` then `uvicorn app.main:app --port 8000`; the API defaults
  `ANALYTICS_URL` to `http://localhost:8000`.
