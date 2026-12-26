# Plan

Goal: a self-hosted, ElevenLabs-like text-to-speech service for several users, running on the home server's GTX 1070 (8 GB).

## Architecture

    Browser -> frontend (nginx, any server) -> backend (any server) -> SMQ queue -> consumer -> GPU worker (GPU server) -> Qwen3-TTS
                    |                              |
                    |                              +-- validates the user's token with auth-service; stores audio
                    +-- Sign in --> shared login page (auth-ui) --> back with the session in the URL fragment

- **Users** sign in on the shared login page ([auth-ui](https://github.com/dbohry/auth-ui)), which also handles registration, password reset and the admin MFA code, then returns to the frontend with a token. The backend validates that token with auth-service. The `ADMIN` role unlocks admin views.
- **Users never talk to SMQ or the GPU.** The backend has its own service account that reads and writes the SMQ queues.
- **The GPU worker is a separate, thin app** on the GPU server: models in, WAV out, no storage or users, protected by a shared token. The backend calls it once per text chunk and stores the audio, so the worker can be deployed and tested alone with curl. If it is off, jobs wait in the queue.
- **Every generation is queued** in SMQ through one queue (`QUEUE_NAME`), one job at a time, in order. The worker swaps models on demand when consecutive jobs use different kinds, and frees the GPU after idle time.
- **Models** are set in `gpu-worker/models.yaml`. The cloning model is the 0.6B Base now; swapping to a bigger one is a config edit.
- **Cloning needs consent:** the form requires a checkbox, and the consent text, user and time are stored. Cloned voices are private to their owner.

## Phases

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Backend: auth, SMQ queue, model-aware worker, voice library, history, limits, Docker | Merged (#1) |
| 2 | Frontend: login, studio, voice library, history, queue status, player | PR #2 |
| 3 | Effects: reverb, pitch, speed, EQ and similar, applied on the CPU to the stored raw audio so sliders never use the GPU; saved effect presets | Done on this branch (untested on the server) |
| 4 | Voice design from a text description, in-browser recording with auto-transcript, OpenAI-compatible `/v1/audio/speech` | Not started |

## Next steps

Verified end to end on the real servers: sign in through the login page, a preset job through the queue and the GPU worker, playback in the browser.

1. Check the rest on the real setup: a clone job (the fp32 0.6B model on the 1070), the Effects panel, and the idle unload (GPU memory drops after 5 minutes).
2. Fix what breaks.
3. Start Phase 4.

## Open questions and known gaps

- Tone instructions work on the real GPU (crying confirmed by ear with aiden), but need a full description: "Deep crying" did nothing. The other tone presets in `frontend/src/tonePresets.ts` have not been checked by ear.
- The fp32 0.6B cloning model has not been confirmed on the GTX 1070.
- SMQ and IAM images are arm64-only.
- The login page only redirects back to hosts on its allowlist (`localhost`, `*.lhamacorp.com`, ...), so the frontend must be opened on such a hostname, not a bare IP.
- Generated audio is kept until the user deletes it. There is no automatic cleanup or storage quota.

## Testing approach

Keep tests few and aimed at what must not break: the job path, privacy and consent, the GPU-offline behaviour, auth. Test through the HTTP API, not internals, so refactors don't force test rewrites. Don't test third-party protocol details against our own fakes, UI wiring or cosmetic behaviour. When a test breaks because the app changed on purpose, delete or rewrite it rather than patching around it.
