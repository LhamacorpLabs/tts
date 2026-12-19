# TTS frontend

Web UI for the TTS backend: sign in, type text, pick a voice, generate, clone voices, browse history.

## Run

1. `cp .env.example .env` and set:
   - `BACKEND_URL`: where the backend runs (the GPU server, port 8000)
   - `AUTH_URL`: your auth-service, ending in `/api`
2. `docker compose up -d --build`
3. Open http://localhost:8080 and sign in with your auth-service account, or create one.

The frontend only talks to this container. It forwards `/api` to the backend and `/auth` to the auth-service,
so neither needs CORS settings.

Finished jobs have an **Effects…** panel: sliders for speed, pitch, EQ, reverb and more, plus saved presets. Rendering happens on the server's CPU.

## Develop

    npm install
    npm run dev      # http://localhost:5173, expects backend on :8000 and auth-service on :8080
    npm test

Override the dev targets with `DEV_BACKEND` and `DEV_AUTH`.

Admin accounts need an emailed code at login; the UI does not support that yet, so use a normal account.
