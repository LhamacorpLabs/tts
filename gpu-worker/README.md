# TTS GPU worker

A thin HTTP service that runs the speech models on the GPU server. It has no database, no storage and no users: the [backend](../backend/README.md) sends one chunk of text and gets a WAV back, and the backend stores everything. You can run and test it on its own.

## Requirements

- **An NVIDIA GPU** with a current driver. `nvidia-smi` must work on the host. Tested on an RTX 4070 (12 GB). Only one speech model is on the GPU at a time; Whisper can sit next to it when the card has room (see [GPU memory](#gpu-memory)).
- **Docker** with the Compose plugin, and the **NVIDIA Container Toolkit**, so containers can use the GPU. The compose file reserves one GPU, and without the toolkit `docker compose up` fails with `could not select device driver "nvidia" with capabilities: [[gpu]]`.
- **Disk space and internet** for the PyTorch base image and the models, which download to `~/.cache/huggingface` on first use.
- `git` and `curl` (used by `deploy.sh`).

Set up the toolkit once per machine, then check that a container sees the GPU:

    # Arch / Omarchy
    sudo pacman -S nvidia-container-toolkit

    # Debian / Ubuntu: add NVIDIA's repository, then install
    curl -fsSL https://nvidia.github.io/libnvidia-container/gpgkey | sudo gpg --dearmor -o /usr/share/keyrings/nvidia-container-toolkit-keyring.gpg
    curl -s -L https://nvidia.github.io/libnvidia-container/stable/deb/nvidia-container-toolkit.list | sed 's#deb https://#deb [signed-by=/usr/share/keyrings/nvidia-container-toolkit-keyring.gpg] https://#g' | sudo tee /etc/apt/sources.list.d/nvidia-container-toolkit.list
    sudo apt-get update && sudo apt-get install -y nvidia-container-toolkit

    # Both: register the runtime with Docker and restart it
    sudo nvidia-ctk runtime configure --runtime=docker
    sudo systemctl restart docker
    docker run --rm --gpus all ubuntu nvidia-smi

If the last command prints your GPU, `./deploy.sh` will work.

## Run

1. `cp .env.example .env` and set `WORKER_TOKEN` (`openssl rand -hex 32`).
2. `./deploy.sh` builds the image and starts the worker (needs Docker with the NVIDIA Container Toolkit). It pulls the latest code first; use `--base` to also rebuild the PyTorch base image, `--no-pull` to skip the pull. It is the same as `docker compose up -d --build` plus the base image, the pull and a health check.
3. Check `curl localhost:9000/health`.

The image is built in two layers so that everyday builds take seconds. `Dockerfile.base` holds Python, PyTorch and the model libraries and is pushed as `lhamacorp/tts-gpu-worker:base`; `Dockerfile` only adds the app code on top of it. CI does not build the image: build it on the GPU server. Rebuild the base only when `Dockerfile.base`, `requirements.txt` or `constraints.txt` change. To build for the first time, build the base first:

    docker build -f Dockerfile.base -t lhamacorp/tts-gpu-worker:base .
    docker compose up -d --build

Models download to `~/.cache/huggingface` on first use. They are set in `models.yaml`; to use a bigger cloning model, edit it and restart. Every model is loaded on demand and freed after its own idle time: `IDLE_UNLOAD_SECONDS` (default 300) for the speech models, and `idle_seconds` in `models.yaml` for Whisper (60). The next request loads it again, which makes that request slower. The preset and clone models never share the GPU: a request for the other kind swaps them.

Keep port 9000 on a private network (LAN, VPN or tunnel). The token protects it, but there is no reason to expose it.

## GPU memory

If other services use the same card (an Ollama model, say), the worker leaves them room. `gpu.reserve_gb` in `models.yaml` (or `GPU_RESERVE_GB`; default 2) is the VRAM that is always kept free, and it is enforced twice:

- PyTorch is capped to the rest of the card, so the speech models can never grow into the reserve, even when they loaded first. The cap is static: it holds even while the other service is idle, so a model that needs more than the rest of the card fails with an out-of-memory error. Set `gpu.hard_cap: false` (or `GPU_HARD_CAP=false`) to turn the cap off and keep only the check before each load; a running model can then use the free memory, at the risk of taking some from the other service.
- Before a model loads, the worker reads the card's free memory (the whole device, so other services count) and first hands back the memory PyTorch has cached after a job (it counts as used on the card but is free for the worker), and only then unloads idle models, least recently used first, until the new one fits with the reserve to spare. That is what lets Whisper stay loaded next to a speech model when there is room and makes it swap when there is not.

Each model's `vram_gb` in `models.yaml` is an estimate for this decision. After every load the log says how much VRAM is free (`loaded clone: 3.7 GB free on the GPU (reserve 2.0 GB)`, with a warning when it is below the reserve), and `GET /v1/info` shows `vram` and the loaded `models`; adjust the estimates from those. The cap only covers PyTorch (the Qwen models); Whisper's own memory is not capped, but it is small and counted in the fit check. If a model is still too big once everything else is unloaded it loads anyway and may fail with an out-of-memory error, which is reported in plain words. A service that grabs memory after the worker has loaded is not stopped: keep its own idle time short (for Ollama, `OLLAMA_KEEP_ALIVE=30s`, since it keeps a model for 5 minutes by default).

## Stuck syntheses

A synthesis that runs longer than `SYNTHESIS_TIMEOUT_SECONDS` (default 120; `0` turns the limit off) counts as stuck, and so does a model load that runs longer than `MODEL_LOAD_TIMEOUT_SECONDS` (default 1800; a first download can be slow). A thread stuck in a GPU call can't be killed, so the worker answers **504**, reports `503` on `/health` for a moment, and then exits. Docker's `restart: unless-stopped` starts a fresh process with a clean GPU.

The backend marks that job **failed** with the worker's message, and the person can retry it. The same goes for any other error: a model error (500), running out of GPU memory (reported as "The GPU ran out of memory…", and the cache is cleared), or a worker that is unreachable. Jobs queued behind wait until the worker's `/health` is OK again.

The worker must run under a restart policy, or it stays down after a stuck synthesis. If the GPU itself is wedged at the driver level, even a process restart can't free it and the server needs a reboot.

## Try it without the backend

    TOKEN=...   # your WORKER_TOKEN

    curl localhost:9000/health
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/info

    # a preset voice
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/synthesize \
      -F kind=preset -F speaker=aiden -F language=English -F text="Hello from the GPU server." \
      -o hello.wav

    # the words spoken in a clip (to fill in ref_text below)
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/transcribe -F ref_audio=@clip.wav

    # a cloned voice: a 3 to 30 s clip and its exact transcript
    curl -H "Authorization: Bearer $TOKEN" localhost:9000/v1/synthesize \
      -F kind=clone -F language=English -F text="Hello in a cloned voice." \
      -F ref_audio=@clip.wav -F ref_text="The exact words spoken in the clip." -o clone.wav

An interactive page with every field is at `http://localhost:9000/docs`.

## API

| Endpoint | Auth | |
| --- | --- | --- |
| `GET /health` | none | `{"status": "ok", "loaded": "preset" \| "clone" \| null, "models": [...]}` (`models` includes `transcribe` while Whisper is loaded) |
| `GET /v1/info` | token | kinds, preset voices, languages, `max_chunk_chars` |
| `POST /v1/unload` | token | frees every model now, for another service on the card (the music worker). Returns `{"unloaded": [...]}` |
| `POST /v1/transcribe` | token | form field `ref_audio`. Returns `{"text", "language"}`: the words spoken in the clip (faster-whisper, `small`, int8, set under `transcriber:` in `models.yaml`). Whisper is loaded on demand and freed after 60 s idle. The transcription itself must finish within `TRANSCRIBE_TIMEOUT_SECONDS` (default 60), otherwise it is answered with a 504 and the worker restarts like for a stuck synthesis. Loading the model (including a first download) has its own, longer limit and does not count against the 60 s |
| `POST /v1/synthesize` | token | form fields `kind`, `text`, `language`, plus `speaker` and optional `instruct` (preset) or `ref_audio` and `ref_text` (clone). Returns `audio/wav`; header `X-Loaded-Kind` says which model is loaded |

Errors carry `{"detail": "..."}`: 401 bad token, 413 reference clip too large, 422 invalid request (unknown voice or language, text over `MAX_CHUNK_CHARS`, unreadable clip), 500 the model failed, 503 the worker is restarting after a stuck job, 504 a synthesis or model load ran past its time limit (below). Requests are served one at a time; others wait their turn.

## Test

    pip install -r requirements-test.txt   # light: no PyTorch (requirements-dev.txt installs everything)
    pytest

The tests use a fake engine, so they need no GPU and download nothing.
