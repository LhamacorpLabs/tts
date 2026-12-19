# tts

Self-hosted text-to-speech with queued jobs, a voice library and multiple users.

- [`backend/`](backend/README.md): API and GPU worker (needs auth-service and SMQ)
- [`frontend/`](frontend/README.md): web UI
- [`PLAN.md`](PLAN.md): architecture, phases and next steps

## Run

1. Start the backend on the GPU server: see `backend/README.md`.
2. Start the frontend anywhere: see `frontend/README.md`.
3. Open the frontend in a browser.
