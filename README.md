# tts

Self-hosted text-to-speech with queued jobs, a voice library and multiple users.

- [`backend/`](backend/README.md): API, database, audio storage and queue consumer (needs auth-service and SMQ; no GPU)
- [`gpu-worker/`](gpu-worker/README.md): thin model server for the GPU machine
- [`frontend/`](frontend/README.md): web UI
- [`PLAN.md`](PLAN.md): architecture, phases and next steps

## Run

1. Start the GPU worker on the GPU server and check it with curl: see `gpu-worker/README.md`.
2. Start the backend on any server that can reach the worker: see `backend/README.md`.
3. Start the frontend anywhere: see `frontend/README.md`.
4. Open the frontend in a browser.

The three can run on three different machines: browser → frontend → backend → GPU worker.
