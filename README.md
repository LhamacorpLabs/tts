# tts

Self-hosted text-to-speech with queued jobs, a voice library and multiple users.

- [`backend/`](backend/README.md): API, database, audio storage and queue consumer (needs auth-service and SMQ; no GPU)
- [`gpu-worker/`](gpu-worker/README.md): thin model server for the GPU machine
- [`frontend/`](frontend/README.md): web UI
- [`PLAN.md`](PLAN.md): architecture, phases and next steps
- [`docs/architecture.svg`](docs/architecture.svg): architecture diagram

## Run

1. Start the GPU worker on the GPU server and check it with curl: see `gpu-worker/README.md`.
2. Start the backend on any server that can reach the worker: see `backend/README.md`.
3. Start the frontend anywhere: see `frontend/README.md`.
4. Open the frontend in a browser.

The three can run on three different machines: browser → frontend → backend → GPU worker.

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
