# TTS GPU worker

A thin HTTP service that runs the speech models on the GPU server. It has no database, no storage and no users: the [backend](../backend/README.md) sends one chunk of text and gets a WAV back, and the backend stores everything. You can run and test it on its own.

## Run

1. `cp .env.example .env` and set `WORKER_TOKEN` (`openssl rand -hex 32`).
2. `docker compose up -d --build` (needs Docker with the NVIDIA Container Toolkit).
3. Check `curl localhost:9000/health`.

Models download to `~/.cache/huggingface` on first use. They are set in `models.yaml`; to use a bigger cloning model, edit it and restart. Only one model is on the GPU at a time: a request for the other kind swaps them. After `IDLE_UNLOAD_SECONDS` (default 300) without requests the model is freed from GPU memory, and the next request loads it again, which makes that request slower.

Keep port 9000 on a private network (LAN, VPN or tunnel). The token protects it, but there is no reason to expose it.

## Stuck syntheses

A synthesis that runs longer than `SYNTHESIS_TIMEOUT_SECONDS` (default 300; `0` turns the limit off) counts as stuck. A thread stuck in a GPU call can't be killed, so the worker answers **504**, reports `503` on `/health` for a moment, and then exits. Docker's `restart: unless-stopped` starts a fresh process with a clean GPU. The backend treats 504 and 503 as "try this job again later": the job goes back to waiting and runs once the worker is healthy again, up to the backend's `MAX_ATTEMPTS` (default 3). A job that hangs every time ends up failed with "Gave up after 3 attempts".

Loading a model is not counted toward the limit, only the generation. An ordinary model error (a 500) is not retried: that job fails at once with the message. The worker must run under a restart policy, or it will stay down after a stuck synthesis.

## Try it without the backend

    TOKEN=...   # your WORKER_TOKEN

    curl localhost:9000/health
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/info

    # a preset voice
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/synthesize \
      -F kind=preset -F speaker=aiden -F language=English -F text="Hello from the GPU server." \
      -o hello.wav

    # a cloned voice: a 3 to 30 s clip and its exact transcript
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/synthesize \
      -F kind=clone -F language=English -F text="Hello in a cloned voice." \
      -F ref_audio=@clip.wav -F ref_text="The exact words spoken in the clip." -o clone.wav

An interactive page with every field is at `http://localhost:9000/docs`.

## API

| Endpoint | Auth | |
| --- | --- | --- |
| `GET /health` | none | `{"status": "ok", "loaded": "preset" \| "clone" \| null}` |
| `GET /v1/info` | token | kinds, preset voices, languages, `max_chunk_chars` |
| `POST /v1/synthesize` | token | form fields `kind`, `text`, `language`, plus `speaker` and optional `instruct` (preset) or `ref_audio` and `ref_text` (clone). Returns `audio/wav`; header `X-Loaded-Kind` says which model is loaded |

Errors carry `{"detail": "..."}`: 401 bad token, 413 reference clip too large, 422 invalid request (unknown voice or language, text over `MAX_CHUNK_CHARS`, unreadable clip), 500 the model failed, 503 the worker is restarting after a stuck synthesis, 504 a synthesis ran past the time limit (below). Requests are served one at a time; others wait their turn.

## Test

    pip install -r requirements-test.txt   # light: no PyTorch (requirements-dev.txt installs everything)
    pytest

The tests use a fake engine, so they need no GPU and download nothing.
