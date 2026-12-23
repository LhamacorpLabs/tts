# TTS frontend

Web UI for the TTS backend: sign in, type text, pick a voice, generate, clone voices, browse history, apply effects.

Sign-in uses the shared login page ([auth-ui](https://github.com/dbohry/auth-ui), e.g. https://login.lhamacorp.com): the **Sign in** button sends the browser there, and it returns to `/auth/callback` with the session in the URL fragment. Registration, password reset and the emailed code for admin accounts all happen on that page.

In standalone mode (the backend's `APP_MODE`) the app shows its own username and password form instead, and `LOGIN_URL` and `AUTH_URL` are not used.

## Run

1. `cp .env.example .env` and set:
   - `BACKEND_URL`: where the backend runs (port 8000)
   - `LOGIN_URL`: the shared login page (default `https://login.lhamacorp.com`)
   - `AUTH_URL`: the auth service, used to load the profile picture (default `https://auth.lhamacorp.com`)
2. `docker compose up -d --build`
3. Open the app and press **Sign in**.

**Use a hostname the login page allows.** It only sends users back to `localhost`, `*.lhamacorp.com` and the other hosts in its `src/lib/redirect.ts`. Opening the app by a bare LAN IP shows "This page needs to be opened from the app you're signing in to." Put the frontend behind a name such as `tts.lhamacorp.com`, or add your host to that list.

The frontend only talks to this container, which forwards `/api` to the backend.

## Develop

    npm install
    npm run dev      # http://localhost:5173, expects the backend on :8000
    npm test

Override the backend with `DEV_BACKEND`. `localhost` is allowed by the login page, so sign-in works in dev; the dev login page URL is in `public/config.js`.
