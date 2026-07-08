# Analytics + self-hosted speech-to-text service (Priority 1).
# Deploy as a SEPARATE Railway service with root directory = services/analytics.
# faster-whisper bundles PyAV (ffmpeg libraries) for decoding the browser's webm/opus, so no apt ffmpeg
# is needed — only libgomp1 (ctranslate2's OpenMP runtime).
FROM python:3.11-slim

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends libgomp1 \
    && rm -rf /var/lib/apt/lists/*

RUN pip install --no-cache-dir \
    "fastapi>=0.115" "uvicorn[standard]>=0.32" "pydantic>=2.9" "faster-whisper>=1.0"

# Pre-download the Whisper model at build time so the FIRST request isn't slowed by a cold download.
# base ~0.5-1GB RAM at runtime; set WHISPER_MODEL=tiny for a lighter, less-accurate footprint.
ENV WHISPER_MODEL=base
RUN python -c "import os;from faster_whisper import WhisperModel;WhisperModel(os.environ.get('WHISPER_MODEL','base'),device='cpu',compute_type='int8')"

COPY app ./app

# Bind $PORT on :: (IPv6, dual-stack) — Railway PRIVATE networking is IPv6, so 0.0.0.0 alone
# wouldn't be reachable from the API. `::` also accepts IPv4, so local `docker run` still works.
ENV PORT=8000
CMD ["sh", "-c", "uvicorn app.main:app --host :: --port ${PORT:-8000}"]
