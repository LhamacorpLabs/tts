# TTS backend

API, database and audio storage. Users sign in through your auth-service; every job goes through an SMQ queue, and this service feeds it one chunk at a time to the [GPU worker](../gpu-worker/README.md) on the GPU server, then stores the audio. It needs no GPU, so it can run on any server that can reach the worker.

## Modes

`APP_MODE=external` (the default) is what this page describes: accounts in auth-service, the queue in SMQ, voice pictures in the image service (`IMG_API`).

`APP_MODE=standalone` needs none of them: accounts, queue and pictures live in the database and under `DATA_DIR`. `AUTH_API`, `SMQ_*` and `IMG_API` are ignored. On the first start the app shows a setup screen for the first admin, which needs the setup code from the backend's logs (a restart makes a new code). For unattended installs, set `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_FILE`) and optionally `ADMIN_USERNAME` instead; `SESSION_HOURS` (default 168) is how long a sign-in lasts. After 5 wrong passwords a username is locked for 5 minutes. The easiest way to run it is the root `docker-compose.yml`.

Switching an existing install between modes is not supported: users have different ids in each.

## Run (external mode)

1. In auth-service, register an account for the backend (not ADMIN, email verified).
2. Give it an IAM policy on the queue resource, e.g. `smq:dev/tts-request` (the value of `QUEUE_NAME`): CreateQueue, GetQueueAttributes, SendMessage, ReceiveMessage, DeleteMessage, ChangeMessageVisibility.
3. Start the GPU worker first (see its README) and note its URL and `WORKER_TOKEN`.
4. `cp .env.example .env` and fill in `AUTH_API`, `SMQ_API`, `SMQ_USERNAME`, `SMQ_PASSWORD`, `WORKER_URL`, `WORKER_TOKEN`, `CORS_ORIGINS`. (`WORKER_URL` and `WORKER_TOKEN` only register your first GPU worker; more are added in the app, see [GPU workers](#gpu-workers).)
5. `docker compose up -d --build`.
6. Check `curl localhost:8000/api/health`: `"gpu": true` means the worker answered.

Models, their loading and the idle unload all live in the worker. `catalog.yaml` here lists the kinds, preset voices and languages users can choose; keep it in step with the worker's `models.yaml`.

## GPU workers

Any number of GPU workers can serve the one queue. Each is a `gpu-worker` container on a server with its own GPU. When jobs start to pile up, start another one and register it; no restart or redeploy of the backend is needed.

Admins and moderators get a **GPUs** page in the app (and the `/api/admin/workers` endpoints behind it):

- **Add** a worker with a name, its address and its `WORKER_TOKEN`. Plain `http://` on your LAN is fine, for example `http://192.168.178.165:9000`. **Test connection** checks that it answers, that it accepts the token, and that it offers the kinds, preset voices and languages in `catalog.yaml`.
- **Disable** stops giving it jobs; the job it is running finishes first. **Enable** brings it back. Editing the address or token works the same way.
- **Remove** deletes it. A job it was running is failed with a message, and the person can retry it.

How it works: every enabled worker gets its own consumer thread and its own view of its GPU's loaded model, all reading the same SMQ queue. A job is claimed atomically, so it runs on exactly one worker. A worker that is down stops pulling messages and the others keep going. There is no model-aware routing: whichever worker is free takes the next message. The backend itself stays a single instance (SQLite on NFS), the workers are what scale.

`WORKER_URL` and `WORKER_TOKEN` are only a seed: when no worker is registered yet, they become the first one (called `default`). After that the table is the source of truth, so remove them from the environment once you have registered your workers. Tokens are stored in plain text in the database under `DATA_DIR`, and are never returned by the API.

The address must be `http(s)://host:port`. Link-local addresses (169.254.x.x, fe80::), which is where cloud metadata services live, are refused; the check resolves the host name, but it is done when you save, not on every request.

## Music

Songs are made by a second service, [`music-worker/`](../music-worker/README.md), and are off by default.

- `MUSIC_ENABLED=true` switches it on. `MUSIC_ROLES` (default `TESTER,MODERATOR,ADMIN`) says who may create and retry
  songs; everyone else gets 403, and with the switch off the endpoint answers 404. Add `USER` to open it to everyone.
- On the **GPUs** page, give the worker that shares the card its **Music address**. One thread serves that card's
  speech and music queues in turn, and asks the other service to free the GPU first (`POST /v1/unload`), so update the
  speech worker as well.
- Songs queue on `MUSIC_QUEUE_NAME` (`tts/music`). In external mode the service account needs the same SMQ permissions
  on it as on the speech queue.
- A song blocks speech jobs on that card until it is done. Cancelling does not interrupt the worker: the result is
  thrown away.
- Songs are stereo WAV (about 11.5 MB a minute) and count toward the storage quota. Effects are not offered for them.
- `POST /api/music`: `style`, `lyrics`, `duration`, `instrumental`, `seed`, `model` (`turbo` or `sft`), `use_lm`, `shift`.
  `GET /api/jobs?kind=music` lists them; without `kind` the list is speech only (`state=trash` and `state=active` include both).

## Voice library

An owner can share a cloned voice with `PUT /api/voices/{id}/share` (`description`, `language`, `visibility` `public` or `link`, and `consent: true`) and take it back with `DELETE` on the same path, which also removes it from everyone who added it. `GET /api/library?q=` lists public voices, most used first; `GET /api/library/{id}` opens a public or link voice; `POST` / `DELETE /api/library/{id}/add` put it in or take it out of your own list (`GET /api/voices` then returns it under `library`). You can generate with your own voices and with shared voices you added. The library never exposes the reference clip or its transcript. The creator is the auth-service `displayName` when it returns one, otherwise the username, stored when the voice is shared. Uses count all generations with the voice, the owner's own included.

A user can star any voice they can generate with: `PUT` / `DELETE /api/favorite-voices/{kind}/{voice_id}` (`kind` is `clone` or `preset`). `GET /api/voices` returns them under `favorites` as `kind:voice_id` strings, and the voice picker lists them first.

## Analytics

Admins and moderators also get an **Analytics** page, fed by `GET /api/admin/stats?days=30&scope=all|me` (`days` 1 to 180). It aggregates the stored jobs and voices in `app/stats.py`: generations per day by final state, audio and characters (against the previous period), voices, languages, a weekday-by-hour heatmap, queue wait, failure reasons and a per-GPU table. The per-user table is only returned to admins, because only admins see other people's jobs. Each job stores the name of the worker that ran it (`jobs.worker_name`); jobs from before that column existed are left out of that table, and renaming a worker does not rename its history.

## Failures, retries and time limits

Any failure ends the job as **failed**, with the reason shown on the job, and the person retries it with the **Retry** button (`POST /api/jobs/{id}/retry`; it runs the same text, voice and settings again). That covers a model error, running out of GPU memory, a synthesis the worker gave up on, and an unreachable worker. Nothing is retried behind their back.

Nothing waits forever either. A watchdog, on its own thread, fails a job that:

- waited more than `JOB_MAX_WAIT_SECONDS` (default 3600) for the GPU, for example because the GPU server is off. Jobs still wait while it is off, up to that limit;
- has been running more than `JOB_MAX_RUN_SECONDS` (default 120; the watchdog checks every 30 s, so a job may overrun by up to that much). A conversation gets that limit once for every two chunks of text.

The wait for one chunk from the worker is capped by `WORKER_TIMEOUT_SECONDS` (default 60, enough for a 300-character chunk; a cold model load counts against it), and the worker has its own, shorter limits (see its README). The one automatic retry left is for crashes: if this backend dies in the middle of a job, SMQ redelivers the message and the job runs again, up to `MAX_ATTEMPTS` (default 3) times.

## Test

    pip install -r requirements-dev.txt
    pytest

Tests use fakes of auth-service, SMQ and the models. They do not touch the real services or the GPU.

A sweeper re-sends the queue message of any job still `queued` after `SWEEP_AFTER_SECONDS` (default 600, 0 to disable), so a crash between saving a job and queueing it no longer strands it. Duplicate messages are skipped.

## Queue polling

While there is work, the backend polls the queue every `POLL_INTERVAL_SECONDS` (default 2). Each empty poll makes the wait 1.5 times longer, up to `POLL_MAX_INTERVAL_SECONDS` (default 30), so an idle backend makes about two queue requests a minute. A message brings it back to the fast rate. A job made through the app wakes the consumer immediately, so it starts at once even after a long idle spell. Only jobs that arrive some other way (a message redelivered after a failure, or one re-sent by the sweeper) wait for the next poll, at most 30 seconds.

## Storing the data on an NFS share

The backend keeps its SQLite database, cloned voices and generated audio under `DATA_DIR` (`/data` in the image), so mounting an NFS folder there works:

    volumes:
      - /mnt/shared/tts/data:/data

- The database uses SQLite's classic rollback journal (`SQLITE_JOURNAL_MODE=DELETE`, the default), which is the safe mode on a network share. `WAL` is only for a local disk. A database left in WAL mode by an older version is converted on start.
- Run **one replica**. SQLite on NFS is safe for one process at a time, not for several instances writing at once. Use `stop-first` updates so the old container has released the file before the new one starts.
- The mount needs working file locking (NFSv4, or NFSv3 with the lock daemon) and a hard mount (`hard`, not `soft`).
- The container runs as root. An export with `root_squash` refuses its writes: make the folder writable by everyone, or use `no_root_squash`.
- If the database can't be opened, the backend stops with a message that says which of these to check.

## Secrets from files (Docker secrets)

Like Spring's `configtree`, the backend looks in the secrets folder (`/run/secrets`, or `SECRETS_DIR`) on its own. Mount the secrets and it picks them up, with no extra environment lines:

    services:
      be:
        image: lhamacorp/tts-be:latest
        secrets:
          - source: iam_key
            target: iam_key
          - source: iam_secret
            target: iam_secret

| Setting | Read from (first found wins) |
| --- | --- |
| `SMQ_USERNAME` | `SMQ_USERNAME_FILE` (a path), the variable, then the file `smq_username` or `iam_key` |
| `SMQ_PASSWORD` | `SMQ_PASSWORD_FILE`, the variable, then the file `smq_password` or `iam_secret` |
| `WORKER_TOKEN` | `WORKER_TOKEN_FILE`, the variable, then the file `worker_token` |

File contents are used with the trailing newline removed.

## Importing existing voices

`tools/import-voices.sh` uploads a folder of `NAME.wav` + `NAME.txt` pairs (the text file holds the exact words spoken) through the API. Run it with `TOKEN=<login token> tools/import-voices.sh <folder> <backend-url> --i-have-permission`; the token is the `token` field of the `tts.session` entry in the browser's local storage. Voices with an existing name are skipped.

## Effects

`POST /api/jobs/{id}/render` applies speed, pitch, bass, treble, reverb, room size, compressor, telephone and volume to the stored raw audio with [pedalboard](https://github.com/spotify/pedalboard) on the CPU and returns a WAV. Nothing is saved, so the original stays intact. Saved presets live under `/api/effect-presets` and are private to their owner.

`POST /api/jobs/{id}/effects-clip` takes the same effects but keeps the result: it renders once and adds a finished job of its own (same voice, text and language, stored under `jobs/{new id}/raw.wav`) to the history. It needs no GPU, so it uses no job slot; it counts against the storage quota (413 when over), and an empty effects body is a 422.

## Share links

The owner of a finished job can share it with someone who has no account: `POST /api/jobs/{id}/shares` makes a link, `GET /api/jobs/{id}/shares` lists a job's links and `DELETE /api/shares/{token}` revokes one. The owner decides, per link:

- **Access**: public, or protected by a 6 to 10 digit PIN. The PIN is checked against a salted PBKDF2 hash. The PIN is also kept as typed so its owner can look it up later; only the owner's endpoints return it, never the public ones. Links made before this existed have no readable PIN. Five wrong PINs lock the link for 15 minutes.
- **Expiry**: after N hours, or never, until revoked.
- **Download**: whether the page shows a Download button. This only hides the button; anyone who can play the audio can capture it.
- **Show the text**: whether the page shows what was said. Off by default.
- **Effects**: when `effects` are sent, they are applied once and the link serves that rendered copy (kept under `jobs/{id}/shares/`). The original is untouched, and later slider changes do not alter the link.

Listeners use the open routes `GET /api/public/{token}`, `POST /api/public/{token}/unlock` and `GET /api/public/{token}/audio`, which take no login. A link that does not exist, has expired or was revoked is the same 404. A correct PIN returns a one-hour access token for the audio URL; it is signed with a key kept in memory, so a restart asks for the PIN again. A job in the Trash has its links paused (the same 404) until it is restored; removing it for good deletes its links and rendered copies.

## Trash

`DELETE /api/jobs/{id}` moves a finished, failed or cancelled job to the Trash. `GET /api/jobs?state=trash` lists them (their audio can still be played), `POST /api/jobs/{id}/restore` brings one back, `DELETE /api/trash/{id}` removes one for good and `DELETE /api/trash` empties your own. The watchdog removes jobs that have been there for 7 days (`TRASH_RETENTION_DAYS`; 0 keeps them until emptied). Trashed audio is still on disk, so it still counts against the storage quota. Cloned voices do not go to the Trash.

## Limits

5 waiting jobs per user, 300 characters of text (500 for TESTER, MODERATOR and ADMIN; `MAX_TEXT_CHARS`, `MAX_TEXT_CHARS_EXTENDED`, `TEXT_EXTENDED_ROLES`), conversations of up to 600 characters in 40 lines, each line within the user's text limit (`MAX_CONVERSATION_CHARS`, `MAX_CONVERSATION_LINES`), 100 MB of stored audio per user (`STORAGE_QUOTA_MB`), reference clips of 1 to 30 seconds. Cloned voices are private to their owner until shared, and need the consent checkbox.

## Known gaps

- Tone instructions (`instruct`) work with preset voices only; the worker passes them to the model under the name set in `instruct_arg` in its `models.yaml`.
- The fp32 0.6B cloning model is untested on the GTX 1070.
- SMQ and IAM images are arm64-only.
