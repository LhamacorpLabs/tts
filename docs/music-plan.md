# Plan: music generation with ACE-Step 1.5

> **Update:** ACE-Step on the GTX 1070 did not sound good enough. The music worker now runs MiniMax-Music3 and needs a
> 12 GB card (RTX 4070). The parts of this plan about the model and the 1070 are history; see
> [music-worker/README.md](../music-worker/README.md).

Goal: make a short song from a style description and lyrics, on our own GPU, using ACE-Step running in its own
container. While it is being tested, only `TESTER`, `MODERATOR` and `ADMIN` can use it. English only.

## Decisions

| Topic | Decision |
| --- | --- |
| Container | New `music-worker/` service with its own image and dependencies, port 9001. The speech worker's PyTorch pins are not touched. |
| API | Same shape as the speech worker: token auth, `GET /health`, a blocking `POST /v1/generate` that returns a WAV, `POST /v1/unload`. A thin wrapper around ACE-Step, not its own task-polling server. |
| Queue | A second queue, `tts/music`. Each registered GPU worker can have a music URL; its one consumer thread serves both queues, so one GPU never runs speech and music at once. |
| Storage | The existing `jobs` table with `kind='music'`, so history, Trash, sharing, download and quota work as they do now. |
| Toggle | Off by default. Enforced by the backend; the UI only hides what the backend already refuses. |
| Language | English only. No language picker. |

## The toggle

Two backend settings:

| Setting | Default | Meaning |
| --- | --- | --- |
| `MUSIC_ENABLED` | `false` | Master switch. Off: no music UI, and the music endpoints answer 404. |
| `MUSIC_ROLES` | `TESTER,MODERATOR,ADMIN` | Roles that may create music when it is on. |

- `User.can_use_music(settings)` in `auth.py`, the same pattern as `max_text_chars`.
- `GET /api/config` returns `"music": {limits}` for allowed users and `null` for everyone else.
- Creating **and retrying** a music job check it again (403).
- A person who loses the role keeps their finished songs: they can play, download and delete them.
- Releasing to everyone later is a config change: add `USER` to `MUSIC_ROLES`.

## Target card: GTX 1070, 8 GB

| Topic | Starting point |
| --- | --- |
| Models | The 2B turbo model and the 0.6B planning model. The XL model does not fit. |
| Backend | `pt` for the planning model (ACE-Step's docs say Pascal cannot use vLLM). |
| Memory | CPU offload and INT8, as its docs suggest for 8 GB. |
| System RAM | Offload keeps the weights in RAM: plan for 16 GB or more (the speech worker asks for 8). |
| Planning model | Loaded in fp32: in fp16 it failed with `inf`/`nan` in a CPU check. |
| PyTorch | The 2.11 / CUDA 12.6 line, as in `gpu-worker/constraints.txt`: newer builds dropped this card. |
| Sharing | Music and speech cannot be loaded together (the clone model alone takes about 5 GB), so unloading is required. |

The risk is precision. This card has no fast 16-bit path for some models: the clone model produced `inf`/`nan` in fp16
and runs in fp32. If ACE-Step needs fp32 too, it takes about twice the memory of 16-bit weights and may only work with
heavy offload, slowly. Fallbacks, in order: turn the planning model off, then run music on another card.

## Sharing the GPU

This is the main risk. The speech worker only manages memory for its own models.

1. One consumer thread per GPU, so jobs on that card are already one at a time.
2. Before switching from speech to music, the consumer calls `POST /v1/unload` on the speech worker, and the reverse
   before switching back. The speech worker needs that new endpoint. It covers Whisper too.
3. The music worker also unloads itself after an idle time (default 60 s).
4. If freeing memory inside the process leaves too much behind, run ACE-Step in a child process and end it to unload.

The consumer alternates between the two queues when both have work, so neither waits forever. A worker with no music
URL only reads the speech queue.

## Phases

### 0. Try ACE-Step on the real card (before any app code)

Run it by hand on the GPU server and write down:

- Does it load and produce a clean song? Check for `inf`/`nan` in fp16, and try fp32 if they appear.
- The same run with and without the planning model.
- Peak VRAM, and what is left in use after unloading.
- Time for 30, 60 and 120 s songs, cold and warm.
- Which Python entry point the wrapper should call, and which PyTorch version it needs.
- The license on the model card of the weights we download.

**Go on only if** a 60 s song takes a few minutes at most and sounds usable. This sets the limits below.

### 1. `music-worker/`

- `app/main.py`, `app/engine.py` (with a fake engine for tests), `Dockerfile`, `requirements.txt`, `docker-compose.yml`,
  `deploy.sh`, `README.md`.
- `POST /v1/generate`: `style`, `lyrics`, `duration`, `instrumental`, optional `seed`. Returns 48 kHz stereo WAV.
- Reuse the speech worker's rules: one request at a time, time limits, restart when stuck.
- `POST /v1/unload` added to `gpu-worker`.
- Compose: a `music` profile in the root `docker-compose.yml`. The same `WORKER_TOKEN` as the speech worker.
- CI: build and test workflows like the speech worker's (the image is built by hand on the GPU server).

### 2. Backend

- `config.py`: the two toggle settings, `MUSIC_MAX_SECONDS` (120), `MUSIC_MAX_LYRICS_CHARS` (2000),
  `MUSIC_TIMEOUT_SECONDS` (600).
- `db.py`: `jobs.params` (JSON: duration, instrumental, seed) and `gpu_workers.music_url`.
  For music jobs, `text` holds the lyrics, `instruct` the style and `voice` is empty.
- `main.py`: `POST /api/music` with its own request model; `POST /api/jobs` keeps rejecting `music`.
- Queue routing by kind everywhere a job is sent: create, retry **and the consumer's sweeper**.
- `remote.py` / `consumer.py` / `workers.py`: music client, second queue, unload handoff.
- Time limits: music needs its own run limit (today 120 s), HTTP timeout (60 s) and queue visibility, kept longer than
  the timeout, so a long song is neither failed nor delivered twice.
- `effects.py`: `to_mp3` must keep stereo. Effects are hidden for music in this version (they mix down to mono).
- `stats.py`: count the `music` kind.

### 3. Frontend

- A **Music** page, shown only when `config.music` is set, marked "Testing".
- Form: style, lyrics (with a `[verse]` / `[chorus]` hint), length, instrumental switch.
- History reuses the job list parts; handle `kind: "music"` where the UI assumes a voice (avatar, reuse, effects,
  share dialog and share page).
- Worker dialog: optional "Music URL" field, with its own connection check.

### 4. Tests and rollout

- Backend: role matrix (`USER` refused; `TESTER`, `MODERATOR`, `ADMIN` allowed; master switch off), retry after losing
  the role, queue routing and sweeper, unload handoff, worker without a music URL.
- Frontend: page hidden or shown by config. Worker: auth, limits and unload with the fake engine.
- Rollout: deploy with `MUSIC_ENABLED=false`, confirm speech behaves as before, start the music worker, set its URL,
  turn the switch on, test with speech and music jobs queued together.

## Costs to know about

- A song blocks speech jobs on that GPU until it finishes, for every user, even while only testers can make music.
- 48 kHz stereo WAV is about 11.5 MB per minute, against a 100 MB quota per user.

## Open questions

1. Is the role-based setting above the toggle you meant, or do you also want an on/off switch in the admin UI, without
   a restart?
2. Is 120 s long enough for testing?
