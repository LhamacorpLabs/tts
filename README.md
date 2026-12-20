<div align="center">

<img src="frontend/public/favicon.svg" alt="" width="96" height="96">

# TTS

**Self-hosted text-to-speech with queued jobs, a voice library and multiple users.**<br>
Type text, pick or clone a voice, get audio back. The GPU work runs on your own machine.

[![Backend](https://img.shields.io/github/actions/workflow/status/LhamacorpLabs/tts/backend-deploy.yml?branch=main&logo=github&label=backend)](https://github.com/LhamacorpLabs/tts/actions/workflows/backend-deploy.yml)
[![Frontend](https://img.shields.io/github/actions/workflow/status/LhamacorpLabs/tts/frontend-deploy.yml?branch=main&logo=github&label=frontend)](https://github.com/LhamacorpLabs/tts/actions/workflows/frontend-deploy.yml)
[![GPU worker](https://img.shields.io/github/actions/workflow/status/LhamacorpLabs/tts/gpu-worker-deploy.yml?branch=main&logo=github&label=gpu%20worker)](https://github.com/LhamacorpLabs/tts/actions/workflows/gpu-worker-deploy.yml)
[![docker pulls](https://img.shields.io/docker/pulls/lhamacorp/tts-be?label=docker%20pulls)](https://hub.docker.com/r/lhamacorp/tts-be)
[![backend image](https://img.shields.io/docker/image-size/lhamacorp/tts-be/latest?label=backend%20image)](https://hub.docker.com/r/lhamacorp/tts-be)
[![frontend image](https://img.shields.io/docker/image-size/lhamacorp/tts-fe/latest?label=frontend%20image)](https://hub.docker.com/r/lhamacorp/tts-fe)
[![gpu worker image](https://img.shields.io/docker/image-size/lhamacorp/tts-gpu-worker/latest?label=gpu%20worker%20image)](https://hub.docker.com/r/lhamacorp/tts-gpu-worker)

</div>

## Features

- **Preset and cloned voices** (Qwen3-TTS). Cloning requires a consent checkbox, and cloned voices stay private to their owner.
- **Queued jobs**: one queue, one job at a time per GPU, with retry, cancel and history.
- **Effects** (speed, pitch, EQ, reverb and more) applied on the CPU to the stored audio, so sliders never use the GPU.
- **Several GPU workers**: an admin registers them in the UI; if one is off, jobs wait in the queue.
- **Multiple users** through a shared login page, with an `ADMIN` role for admin views.

## Architecture

![Architecture diagram](docs/architecture.svg)

Browser → frontend (nginx) → backend → SMQ queue → consumer → GPU worker → Qwen3-TTS. The three parts can run on three different machines. Users never talk to SMQ or the GPU: the backend owns the queue, storage and auth checks, and the worker is a thin stateless model server.

| Folder | Role |
| --- | --- |
| [`backend/`](backend/README.md) | API, database, audio storage and queue consumer (needs auth-service and SMQ; no GPU) |
| [`gpu-worker/`](gpu-worker/README.md) | Thin model server for the GPU machine |
| [`frontend/`](frontend/README.md) | Web UI |

More in [`PLAN.md`](PLAN.md): design decisions, phases and open questions.

## Run

1. Start the GPU worker on the GPU server and check it with curl: see `gpu-worker/README.md`.
2. Start the backend on any server that can reach the worker: see `backend/README.md`.
3. Start the frontend anywhere: see `frontend/README.md`.
4. Open the frontend in a browser.

## CI/CD

GitHub Actions builds each service separately, and only when that service changes (`.github/workflows/`):

| Service | Pull request (tests) | Push to `main` (test, build, push, redeploy) | Image | Platform |
| --- | --- | --- | --- | --- |
| `backend/` | `backend-build.yml` | `backend-deploy.yml` | `lhamacorp/tts-be` | arm64 |
| `frontend/` | `frontend-build.yml` | `frontend-deploy.yml` | `lhamacorp/tts-fe` | arm64 |
| `gpu-worker/` | `gpu-worker-build.yml` | `gpu-worker-deploy.yml` (tests only; built and deployed by hand on the GPU server) | `lhamacorp/tts-gpu-worker` | amd64 (the CUDA PyTorch build has no arm64) |

The worker image is split in two so its builds are fast: the slow part (PyTorch and dependencies, `gpu-worker/Dockerfile.base`) is rebuilt by hand, and only needed when `Dockerfile.base`, `requirements.txt` or `constraints.txt` change, and every other change just adds the app code on top (seconds, no emulation). A change under `backend/` only builds the backend, and so on. Docs, scripts and the other services' files start nothing. Each image gets `latest` and a short-commit tag for rollbacks. A workflow can also be run by hand from the Actions tab.

Secrets (repository or organisation level):

- `DOCKER_USERNAME`, `DOCKER_TOKEN`: Docker Hub login.
- `TTS_BACKEND_DEPLOY_WEBHOOK`, `TTS_FRONTEND_DEPLOY_WEBHOOK`: Portainer webhooks that pull the new image and restart the stack. A missing one skips only that redeploy; the image is still pushed. The GPU worker workflow has no deploy step: after it pushes the image, update the worker container yourself.

The jobs run on `self-hosted` amd64 runners. The worker is amd64, so it builds natively with no emulation. The frontend is arm64 but its JavaScript build runs natively (`FROM --platform=$BUILDPLATFORM`), so it needs none either. Only the backend, an arm64 image built on an amd64 runner, runs its `pip install` under emulation (the workflow installs the arm64 emulator with `tonistiigi/binfmt`).
