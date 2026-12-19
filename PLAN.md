# Plan

Goal: a self-hosted, ElevenLabs-like text-to-speech service for several users, running on the home server's GTX 1070 (8 GB).

## Architecture

    Browser -> frontend (nginx, any server) -> backend (GPU server) -> SMQ queue -> worker -> Qwen3-TTS
                    |                              |
                    +-- /auth --> auth-service     +-- validates the user's token with auth-service

- **Users** sign in with the existing auth-service (`/api/register`, `/api/authenticate`). The `ADMIN` role unlocks admin views.
- **Users never talk to SMQ or the GPU.** The backend has its own service account that reads and writes the SMQ queues.
- **Every generation is queued** in SMQ (`tts/preset`, `tts/clone`), one job at a time. The worker stays on the loaded model for up to `MAX_STREAK` jobs, then switches to the biggest backlog, so models can be swapped on demand.
- **Models** are set in `backend/models.yaml`. The cloning model is the 0.6B Base now; swapping to a bigger one is a config edit.
- **Cloning needs consent:** the form requires a checkbox, and the consent text, user and time are stored. Cloned voices are private to their owner.

## Phases

| Phase | Scope | Status |
| --- | --- | --- |
| 1 | Backend: auth, SMQ queue, model-aware worker, voice library, history, limits, Docker | Merged (#1) |
| 2 | Frontend: login, studio, voice library, history, queue status, player | PR #2 |
| 3 | Effects: reverb, pitch, speed, EQ and similar, applied on the CPU to the stored raw audio so sliders never use the GPU; saved effect presets | Done on this branch (untested on the server) |
| 4 | Voice design from a text description, in-browser recording with auto-transcript, OpenAI-compatible `/v1/audio/speech` | Not started |

## Next steps

1. Deploy the backend on the GPU server and run one preset job and one clone job end to end.
2. Deploy the frontend and try it in a real browser.
3. Fix what breaks. The likely spots are the SMQ and auth API details, the fp32 0.6B clone model on the 1070, and the `instruct_arg` name for emotions.
4. Start Phase 4.

## Open questions and known gaps

- A job can stay `queued` if the backend dies between saving it and sending its message. A sweeper that re-sends old queued jobs would fix this.
- Emotion instructions are ignored until `instruct_arg` in `models.yaml` is set to the real argument name.
- The fp32 0.6B cloning model has not been confirmed on the GTX 1070.
- SMQ and IAM images are arm64-only.
- Admin accounts need an emailed MFA code at login, which the frontend does not support yet.
- Generated audio is kept until the user deletes it. There is no automatic cleanup or storage quota.
