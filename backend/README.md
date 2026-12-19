# TTS backend

API and GPU worker. Users sign in through your auth-service; every job goes through an SMQ queue and runs one at a time on the GPU.

## Run

1. In auth-service, register an account for the backend (not ADMIN, email verified).
2. Give it an IAM policy on `smq:tts/*`: CreateQueue, GetQueueAttributes, SendMessage, ReceiveMessage, DeleteMessage, ChangeMessageVisibility.
3. `cp .env.example .env` and fill in `AUTH_API`, `SMQ_API`, `SMQ_USERNAME`, `SMQ_PASSWORD`, `CORS_ORIGINS`.
4. `docker compose up -d --build` (needs Docker with the NVIDIA Container Toolkit).
5. Check `curl localhost:8000/api/health`.

Models download to `~/.cache/huggingface` on first use. To change the cloning model, edit `models.yaml` and restart.

## Test

    pip install -r requirements-dev.txt
    pytest

Tests use fakes of auth-service, SMQ and the models. They do not touch the real services or the GPU.

## Limits

5 waiting jobs per user, 5000 characters of text, reference clips of 1 to 30 seconds. Cloned voices are private to their owner and need the consent checkbox.

## Known gaps

- A job can stay `queued` if the process dies between saving it and sending its message.
- Emotion instructions are ignored until `instruct_arg` in `models.yaml` is set.
- The fp32 0.6B cloning model is untested on the GTX 1070.
- SMQ and IAM images are arm64-only.
