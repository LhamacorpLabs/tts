# Plan

Goal: a self-hosted, ElevenLabs-like text-to-speech service for several users, running on the home server's GTX 1070 (8 GB).

## Architecture

    Browser -> frontend (nginx, any server) -> backend (any server) -> SMQ queue -> consumer -> GPU worker (GPU server) -> Qwen3-TTS
                    |                              |
                    +-- /auth --> auth-service     +-- validates the user's token with auth-service; stores audio

- **Users** sign in with the existing auth-service (`/api/register`, `/api/authenticate`). The `ADMIN` role unlocks admin views.
- **Users never talk to SMQ or the GPU.** The backend has its own service account that reads and writes the SMQ queues.
- **The GPU worker is a separate, thin app** on the GPU server: models in, WAV out, no storage or users, protected by a shared token. The backend calls it once per text chunk and stores the audio, so the worker can be deployed and tested alone with curl. If it is off, jobs wait in the queue.
- **Every generation is queued** in SMQ (`tts/preset`, `tts/clone`), one job at a time. The consumer stays on the loaded model for up to `MAX_STREAK` jobs, then switches to the biggest backlog, so models are swapped on demand; the worker frees the GPU after idle time.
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

1. Deploy the GPU worker and try it with curl. Then deploy the backend and run one preset job and one clone job end to end.
2. Deploy the frontend and try it in a real browser.
3. Fix what breaks. The likely spots are the SMQ and auth API details, the fp32 0.6B clone model on the 1070, and the `instruct_arg` name for emotions.
4. Start Phase 4.

## Open questions and known gaps

- Emotion instructions are ignored until `instruct_arg` in `models.yaml` is set to the real argument name.
- The fp32 0.6B cloning model has not been confirmed on the GTX 1070.
- SMQ and IAM images are arm64-only.
- Admin accounts need an emailed MFA code at login, which the frontend does not support yet.
- Generated audio is kept until the user deletes it. There is no automatic cleanup or storage quota.

## Testing approach

Keep tests few and aimed at what must not break: the job path, privacy and consent, the GPU-offline behaviour, auth. Test through the HTTP API, not internals, so refactors don't force test rewrites. Don't test third-party protocol details against our own fakes, UI wiring or cosmetic behaviour. When a test breaks because the app changed on purpose, delete or rewrite it rather than patching around it.
