<div align="center">

<img src="frontend/public/favicon.svg" alt="" width="96" height="96">

# TTS

**Self-hosted text-to-speech with queued jobs, a voice library and multiple users.**<br>
Type text, pick or clone a voice, get audio back. The GPU work runs on your own machine.

**[Run it yourself →](#run-it-yourself)**

[![Backend](https://img.shields.io/github/actions/workflow/status/LhamacorpLabs/tts/backend-deploy.yml?branch=main&logo=github&label=backend)](https://github.com/LhamacorpLabs/tts/actions/workflows/backend-deploy.yml)
[![Frontend](https://img.shields.io/github/actions/workflow/status/LhamacorpLabs/tts/frontend-deploy.yml?branch=main&logo=github&label=frontend)](https://github.com/LhamacorpLabs/tts/actions/workflows/frontend-deploy.yml)
[![GPU worker](https://img.shields.io/github/actions/workflow/status/LhamacorpLabs/tts/gpu-worker-deploy.yml?branch=main&logo=github&label=gpu%20worker)](https://github.com/LhamacorpLabs/tts/actions/workflows/gpu-worker-deploy.yml)
[![docker pulls](https://img.shields.io/docker/pulls/lhamacorp/tts-be?label=docker%20pulls)](https://hub.docker.com/r/lhamacorp/tts-be)
[![backend image](https://img.shields.io/docker/image-size/lhamacorp/tts-be/latest?label=backend%20image)](https://hub.docker.com/r/lhamacorp/tts-be)
[![frontend image](https://img.shields.io/docker/image-size/lhamacorp/tts-fe/latest?label=frontend%20image)](https://hub.docker.com/r/lhamacorp/tts-fe)
[![gpu worker image](https://img.shields.io/docker/image-size/lhamacorp/tts-gpu-worker/latest?label=gpu%20worker%20image)](https://hub.docker.com/r/lhamacorp/tts-gpu-worker)

</div>

## Features

- **Preset and cloned voices** (Qwen3-TTS). The transcript of the recording can be suggested on request, with a button that appears once a recording is chosen (Whisper on the GPU worker, queued like any job, limited to 60 seconds, and freed from GPU memory when idle) and must be confirmed by the person before the voice is created; people who prefer to type the words never trigger it. Cloning requires a consent checkbox, and cloned voices stay private until their owner shares them to the voice library.
- **Shared voice library**: share a cloned voice publicly or by link; others add it to their Studio and generate speech with it, but never get the reference recording. The creator shown is the auth-service display name when there is one, otherwise the username.
- **Queued jobs**: one queue, one job at a time per GPU, with retry, cancel and history.
- **Effects** (speed, pitch, EQ, reverb and more) applied on the CPU to the stored audio, so sliders never use the GPU.
- **Several GPU workers**: an admin registers them in the UI; if one is off, jobs wait in the queue.
- **Multiple users**, with `ADMIN` and `MODERATOR` roles for admin views.
- **Two modes**: self-contained with its own accounts, or connected to an existing auth-service, SMQ and image service.

## Run it yourself

This is standalone mode: no external services, just Docker. The images are prebuilt, so there is nothing to compile.

### Requirements

Linux with Docker and the Compose plugin.

| | Main host (frontend and backend) | Worker (GPU server) |
| --- | --- | --- |
| GPU | None | NVIDIA with 8 GB VRAM (12 GB recommended) |
| CPU | 2 cores, x86-64 or ARM64 | 4 cores, x86-64 only |
| RAM | 512 MB | 8 GB |
| Disk | 10 GB, plus your audio | 30 GB |

The CPU and disk figures are estimates. The worker also needs a current NVIDIA driver and the [NVIDIA Container Toolkit](gpu-worker/README.md#requirements). Both can run on one server: use the worker's column and add room for your audio.

### 1. Get the files

```sh
git clone https://github.com/LhamacorpLabs/tts.git
cd tts
cp .env.example .env
```

### 2. Start the app

```sh
docker compose up -d
docker compose logs tts-backend | grep "setup code"
```

### 3. Create your admin account

Open `http://<server-ip>:8080`, enter the setup code and choose a username and password. The next screen shows a `WORKER_TOKEN=` line. Keep it open.

### 4. Start the GPU worker

**Same server:** in `.env`, replace the empty `WORKER_TOKEN=` with that line, then run:

```sh
docker compose --profile gpu up -d tts-gpu-worker
```

Keep the default worker address.

**Another server:** run this there, and paste the line into `.env` before the last command:

```sh
git clone https://github.com/LhamacorpLabs/tts.git
cd tts/gpu-worker
cp .env.example .env
docker compose up -d --no-build
```

Use `http://<gpu-server-ip>:9000` as the worker address, and keep port 9000 on your private network.

### 5. Finish

Press **Test connection**, then **Save and continue**. The first clip is slow, because the model has to download. Add other people on the **Users** page.

### Afterwards

| To | Do this |
| --- | --- |
| Open it outside your network | Put a reverse proxy with **HTTPS** in front of port 8080. Without it, passwords travel in plain text. |
| Back up | Save the `tts-data` volume: it holds the accounts, voices and audio. |
| Update | `git pull`, `docker compose pull`, then `docker compose up -d`. Add `--profile gpu` to both if the worker is in the same server. |
| Update a worker in another server | In `gpu-worker/`: `git pull`, `docker compose pull`, then `docker compose up -d --no-build`. |
| Change the port | Set `TTS_PORT` in `.env`. |
| Reset a lost password | `docker compose exec tts-backend python -m app.accounts reset-password <username>` |

## Architecture

![Architecture diagram](docs/architecture.svg)

The diagram shows external mode; in standalone mode the queue and accounts live inside the backend.

Browser → frontend (nginx) → backend → SMQ queue → consumer → GPU worker → Qwen3-TTS. The three parts can run on three different machines. Users never talk to SMQ or the GPU: the backend owns the queue, storage and auth checks, and the worker is a thin stateless model server.

| Folder | Role |
| --- | --- |
| [`backend/`](backend/README.md) | API, database, audio storage and queue consumer (no GPU) |
| [`gpu-worker/`](gpu-worker/README.md) | Thin model server for the GPU machine |
| [`frontend/`](frontend/README.md) | Web UI |

More in [`PLAN.md`](PLAN.md): design decisions, phases and open questions. The two modes are described in [`docs/standalone.md`](docs/standalone.md).

## Run in external mode

1. Start the GPU worker on the GPU server and check it with curl: see `gpu-worker/README.md`.
2. Start the backend on any server that can reach the worker: see `backend/README.md`.
3. Start the frontend anywhere: see `frontend/README.md`.
4. Open the frontend in a browser.

## CI/CD

GitHub Actions builds each service separately, and only when that service changes (`.github/workflows/`):

| Service | Pull request (tests) | Push to `main` (test, build, push, redeploy) | Image | Platform |
| --- | --- | --- | --- | --- |
| `backend/` | `backend-build.yml` | `backend-deploy.yml` | `lhamacorp/tts-be` | amd64, arm64 |
| `frontend/` | `frontend-build.yml` | `frontend-deploy.yml` | `lhamacorp/tts-fe` | amd64, arm64 |
| `gpu-worker/` | `gpu-worker-build.yml` | `gpu-worker-deploy.yml` (tests only; built and deployed by hand on the GPU server) | `lhamacorp/tts-gpu-worker` | amd64 (the CUDA PyTorch build has no arm64) |

The worker image is split in two so its builds are fast: the slow part (PyTorch and dependencies, `gpu-worker/Dockerfile.base`) is rebuilt by hand, and only needed when `Dockerfile.base`, `requirements.txt` or `constraints.txt` change, and every other change just adds the app code on top (seconds, no emulation). A change under `backend/` only builds the backend, and so on. Docs, scripts and the other services' files start nothing. Each image gets `latest` and a short-commit tag for rollbacks. A workflow can also be run by hand from the Actions tab.

## License

[GNU Affero General Public License v3.0](LICENSE). If you change TTS and let other people use it over a network, you must offer them the source of your version.

The models the GPU worker downloads (Qwen3-TTS, Whisper) and the third-party libraries keep their own licenses.
