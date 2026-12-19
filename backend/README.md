# TTS backend

API and GPU worker for the self-hosted text-to-speech service. Users sign in through the existing
auth-service; every generation is queued in SMQ and run one at a time on the GPU. The frontend talks to this
backend only: users never see SMQ.

## How it works

1. The frontend sends the user's bearer token. The backend checks it with `GET {AUTH_API}/users/current`
   (cached 60 s). The `ADMIN` role unlocks `GET /api/jobs?all=true`.
2. `POST /api/jobs` stores the job and sends `{"jobId": ...}` to SMQ queue `tts/preset` or `tts/clone`.
3. The consumer thread picks the queue to serve (stay on the loaded model while it has work, up to
   `MAX_STREAK` jobs, then switch to the biggest backlog), runs the model in chunks, extends the message's
   visibility after each chunk, saves the audio, and deletes the message.
4. Cancel is a database state change. A cancelled job still in the queue is skipped when its message arrives.

The backend signs in to the auth-service with its own account (`SMQ_USERNAME`/`SMQ_PASSWORD`).

## Prerequisites

- auth-service and SMQ (with IAM) running. SMQ needs the account's email to be **verified**.
- A **non-ADMIN** account for the backend (admins require MFA, which the backend cannot answer), with an
  IAM policy on `smq:tts/*` for CreateQueue, GetQueueAttributes, SendMessage, ReceiveMessage, DeleteMessage and
  ChangeMessageVisibility.
- Docker with the NVIDIA Container Toolkit.

## Run

    cp .env.example .env     # fill it in
    docker compose up -d --build

Model files download into `~/.cache/huggingface` on first use.

## API

| Method and path | What it does |
| --- | --- |
| `GET /api/health` | liveness, loaded model |
| `GET /api/me` | the signed-in user |
| `GET /api/config` | presets, languages, consent text, limits |
| `GET /api/queue` | waiting / in-flight counts per queue |
| `GET /api/voices` | preset voices and your cloned voices |
| `POST /api/voices` | multipart: `name`, `transcript`, `consent=true`, `file` (1 to 30 s) |
| `GET /api/voices/{id}/audio`, `DELETE /api/voices/{id}` | owner only |
| `POST /api/jobs` | `{kind: preset or clone, voice, text, language, instruct?}` |
| `GET /api/jobs`, `GET /api/jobs/{id}` | your jobs (`?all=true` for admins) |
| `GET /api/jobs/{id}/audio` | WAV of a finished job |
| `POST /api/jobs/{id}/cancel`, `DELETE /api/jobs/{id}` | delete only when finished |

Cloned voices are private to their owner; admins cannot use them either. A voice is created only with the
consent checkbox, and the consent text, user and time are stored with it.

## Limits

Per user: 5 waiting jobs (HTTP 429 beyond that). Text: 5000 characters. Reference clip: 1 to 30 s, 10 MB.

## Configuration

`models.yaml` maps each kind to a model. To use a bigger cloning model, change `model` (and `dtype`) there and restart.

## Known gaps

- If the process dies between saving a job and sending its message, the job stays `queued` and nothing runs
  it. There is no sweeper yet.
- `instruct` (emotion) is ignored until `instruct_arg` in `models.yaml` is set to the real argument name of
  `generate_custom_voice` (check with `inspect.signature`).
- The 0.6B cloning model in fp32 on the GTX 1070 has not been confirmed on real hardware.
- The SMQ and IAM images are published for linux/arm64 only.

## Tests

    pip install -r requirements-dev.txt   # without torch/qwen-tts you can still run the tests
    pytest

Tests run against in-memory fakes of the auth-service and SMQ written from their documented APIs, and a fake
engine. They do not exercise the real services, the GPU models, or the Docker image.
