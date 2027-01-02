"""HTTP API. Users reach this through the frontend; the queue is an internal detail they never see."""
from __future__ import annotations

import io
import json
import logging
import re
import secrets
import shutil
import threading
import zipfile
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import soundfile as sf
import yaml
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from .account_routes import add_account_routes
from .accounts import Accounts, LocalAuth
from .auth import AuthClient, AuthUnavailable, Unauthorized, User
from .config import Settings
from .db import Store, new_id, now_iso
from .dbqueue import DbQueue
from . import peaks as waveform
from .images import ALLOWED_TYPES, MAX_BYTES as MAX_IMAGE_BYTES, ImageClient, ImageError, LocalImages
from .effects import Effects, render_wav, to_mp3
from .remote import MusicClient, RemoteManager
from . import conversation
from . import shares as sharing
from . import trash
from .workers import ManagerFactory, MusicFactory, WorkerPool, check_worker_url
from .smq import SmqClient, SmqError
from .stats import build_stats, window_start
from .watchdog import reap

log = logging.getLogger("api")

JOB_FIELDS = ("id", "kind", "voice", "voice_label", "text", "language", "instruct", "state", "error",
              "duration_seconds", "created_at", "started_at", "finished_at")


class ScriptLine(BaseModel):
    kind: str          # "preset" or "clone"
    voice: str
    text: str
    instruct: str | None = None


class JobCreate(BaseModel):
    kind: str          # "preset", "clone" or "conversation"
    voice: str = ""    # preset speaker name, or the id of one of your cloned voices
    text: str = ""
    language: str = "English"
    instruct: str | None = None
    lines: list[ScriptLine] = []       # conversation only: it replaces voice, text and instruct
    gap_seconds: float = Field(default=0.4, ge=0, le=conversation.MAX_GAP_SECONDS)   # conversation only


class MusicCreate(BaseModel):
    style: str
    lyrics: str = ""
    duration: int = 60
    instrumental: bool = False
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)     # none: a random one, which is kept with the job
    model: str = Field(default="turbo", pattern="^(turbo|sft)$")
    use_lm: bool = True                                            # the planning model
    shift: float = Field(default=3.0, ge=1, le=5)


MUSIC_MIN_SECONDS = 10
MUSIC_MAX_STYLE_CHARS = 512
MUSIC_BYTES_PER_SECOND = 48_000 * 2 * 2      # 48 kHz stereo, 16 bit


class VoiceRename(BaseModel):
    name: str


class VoiceShare(BaseModel):
    description: str = ""
    language: str = "English"
    visibility: str = "public"      # "public": listed in the library; "link": only people who have the link
    consent: bool = False
    anonymous: bool = False         # hide the sharer's name in the library; it then shows as "Anonymous"


ANONYMOUS = "Anonymous"


class WorkerCreate(BaseModel):
    name: str
    url: str
    token: str
    enabled: bool = True
    music_url: str = ""           # the music worker on the same card; empty: none


class WorkerUpdate(BaseModel):
    name: str | None = None
    url: str | None = None
    token: str | None = None      # empty or missing: keep the saved one
    enabled: bool | None = None
    music_url: str | None = None  # missing: keep; empty: remove


class WorkerProbe(BaseModel):
    url: str
    token: str = ""               # empty: use the saved token of worker `id`
    id: str | None = None
    music: bool = False           # the address is a music worker's


class EffectPresetCreate(BaseModel):
    name: str
    settings: Effects


class ShareCreate(BaseModel):
    pin: str | None = None                    # 6 to 10 digits; none means anyone with the link can listen
    expires_in_hours: int | None = Field(default=None, ge=1, le=24 * 365)   # none: until revoked
    allow_download: bool = False
    show_text: bool = False
    effects: Effects | None = None            # applied once, now; the link serves that rendered copy


class PinAttempt(BaseModel):
    pin: str


def share_view(share: dict) -> dict:
    """For the owner only: it includes the PIN. Nothing under /api/public ever uses it."""
    expires = share["expires_at"]
    return {"id": share["id"], "job_id": share["job_id"], "path": f"/s/{share['id']}",
            "has_pin": bool(share["pin_hash"]), "pin": share["pin_plain"], "with_effects": bool(share["audio_path"]),
            "allow_download": bool(share["allow_download"]), "show_text": bool(share["show_text"]),
            "expires_at": expires, "expired": bool(expires and expires <= now_iso()),
            "created_at": share["created_at"], "opened": share["opened"]}


def preset_view(preset: dict) -> dict:
    return {"id": preset["id"], "name": preset["name"], "settings": json.loads(preset["settings"]),
            "created_at": preset["created_at"]}


def job_view(job: dict, peaks: list[int] | None = None) -> dict:
    view = {field: job[field] for field in JOB_FIELDS}
    view["owner"] = job["owner_name"]
    view["favorite"] = bool(job["favorite"])
    view["deleted_at"] = job["deleted_at"]
    view["progress"] = {"done": job["progress_done"], "total": job["progress_total"]}
    if job["kind"] == "conversation":
        script = json.loads(job["script"])
        view["lines"], view["gap_seconds"] = script["lines"], script["gap"]
    if job["kind"] == "music":
        view["params"] = json.loads(job["params"])
    if job["state"] == "done":
        view["audio_url"] = f"/api/jobs/{job['id']}/audio"
        view["size_bytes"] = job["size_bytes"]
        view["peaks"] = peaks
    return view


def voice_view(voice: dict, peaks: list[int] | None = None, uses: int = 0) -> dict:
    return {"id": voice["id"], "name": voice["name"], "ref_text": voice["ref_text"],
            "created_at": voice["created_at"], "audio_url": f"/api/voices/{voice['id']}/audio", "size_bytes": voice["size_bytes"],
            "peaks": peaks, "visibility": voice["visibility"], "description": voice["description"], "language": voice["language"],
            "shared_at": voice["shared_at"], "uses": uses, "anonymous": voice["shared_by"] == ANONYMOUS}


def library_view(voice: dict, *, uses: int, added: bool, mine: bool) -> dict:
    """A shared voice as other people see it: never the reference clip or its transcript."""
    return {"id": voice["id"], "name": voice["name"], "description": voice["description"] or "", "language": voice["language"],
            "owner": voice["shared_by"] or voice["owner_name"], "visibility": voice["visibility"], "shared_at": voice["shared_at"],
            "uses": uses, "added": added, "mine": mine}


def export_filename(name: str, taken: set[str]) -> str:
    """A safe, unique file stem for a voice name inside an export zip."""
    stem = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name).strip(" .") or "voice"
    candidate, n = stem, 2
    while candidate.lower() in taken:
        candidate, n = f"{stem}-{n}", n + 1
    taken.add(candidate.lower())
    return candidate


def voices_zip(voices: list[dict]) -> bytes:
    """NAME.wav + NAME.txt for each voice, the layout tools/import-voices.sh reads."""
    buffer, taken = io.BytesIO(), set()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_STORED) as archive:
        for voice in voices:
            path = Path(voice["ref_path"])
            if not path.exists():
                continue
            stem = export_filename(voice["name"], taken)
            archive.write(path, f"{stem}.wav")
            archive.writestr(f"{stem}.txt", voice["ref_text"])
    return buffer.getvalue()


MAX_WORKERS = 32


def create_app(settings: Settings | None = None, *, smq: SmqClient | None = None, auth: AuthClient | None = None,
               manager_factory: ManagerFactory | None = None, start_consumer: bool | None = None,
               images: ImageClient | None = None, music_factory: MusicFactory | None = None) -> FastAPI:
    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    settings = settings or Settings.from_env()
    store = Store(settings.data_dir / "tts.db", settings.sqlite_journal_mode)
    catalog = yaml.safe_load(Path(settings.catalog_path).read_text())
    manager_factory = manager_factory or (
        lambda row: RemoteManager(catalog, row["url"], row["token"], timeout=settings.worker_timeout))
    music_factory = music_factory or (
        lambda row: MusicClient(row["music_url"], row["token"], timeout=settings.music_timeout))
    queues = [settings.queue] + ([settings.music_queue] if settings.music_enabled else [])
    if settings.standalone:
        smq = smq or DbQueue(store.path)
        for queue in queues:
            smq.ensure_queue(queue, settings.visibility_seconds)
        images = images or LocalImages(settings.data_dir / "images")
        if auth is None:
            accounts = Accounts(store.path, session_seconds=settings.session_hours * 3600)
            accounts.bootstrap(settings.admin_username, settings.admin_password)
            auth = LocalAuth(accounts)
    else:
        smq = smq or SmqClient(settings.auth_api, settings.smq_api, settings.smq_username, settings.smq_password)
        images = images or ImageClient(settings.img_api)
        auth = auth or AuthClient(settings.auth_api, settings.token_cache_seconds)
    run_consumer = settings.run_consumer if start_consumer is None else start_consumer
    pool = WorkerPool(settings, store, smq, manager_factory, run_threads=run_consumer, make_music=music_factory)
    pool.seed()
    if not run_consumer:
        pool.reconcile()          # the consumers exist (tests drive them by hand) but no thread runs them
    stop = threading.Event()

    def watch() -> None:
        while not stop.wait(30):
            try:
                reap(store, settings)
            except Exception:
                log.exception("watchdog error")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        for queue in queues:
            try:
                smq.ensure_queue(queue, settings.visibility_seconds)
            except Exception as exc:  # keep starting; the consumer retries with backoff
                log.warning("could not verify queue %s: %s", queue, exc)
        if run_consumer:
            pool.reconcile()
            threading.Thread(target=watch, name="watchdog", daemon=True).start()
        yield
        stop.set()
        pool.stop()

    app = FastAPI(title="TTS backend", lifespan=lifespan)
    if settings.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["*"],
                           allow_headers=["*"])
    app.state.settings, app.state.store, app.state.pool, app.state.smq = settings, store, pool, smq

    # --- helpers --------------------------------------------------------------------------------------------

    def identify(authorization: str | None, fresh: bool = False) -> User:
        try:
            return auth.current(authorization, fresh=fresh)
        except Unauthorized as exc:
            raise HTTPException(401, str(exc), headers={"WWW-Authenticate": "Bearer"})
        except AuthUnavailable as exc:
            raise HTTPException(503, str(exc))

    def get_user(authorization: str | None = Header(default=None)) -> User:
        user = identify(authorization)
        if not user.email_verified:
            raise HTTPException(403, "email_not_verified")
        return user

    def require_music(user: User = Depends(get_user)) -> User:
        check_music(user)
        return user

    def check_music(user: User) -> None:
        if not settings.music_enabled:
            raise HTTPException(404, "Not Found")
        if not user.can_use_music(settings):
            raise HTTPException(403, "Music generation is still being tested and is not open to your account.")

    def require_admin(user: User = Depends(get_user)) -> User:
        if not user.can_manage_workers:
            raise HTTPException(403, "Only admins and moderators can use this.")
        return user

    if isinstance(auth, LocalAuth):
        add_account_routes(app, auth.accounts, LocalImages(settings.data_dir / "avatars"), get_user)

    def stored_peaks(table: str, row: dict, path: str | None) -> list[int] | None:
        """The row's peaks. Rows from before peaks existed are computed once from the audio and saved."""
        found = waveform.loads(row["peaks"])
        if found is not None or not path or not Path(path).exists():
            return found
        found = waveform.peaks_for_file(path)
        if found is not None:
            store.set_peaks(table, row["id"], waveform.dumps(found))  # type: ignore[arg-type]
        return found

    def jview(job: dict, shared: int | None = None) -> dict:
        done = job["state"] == "done"
        view = job_view(job, stored_peaks("jobs", job, job["raw_path"]) if done else None)
        if done:
            view["shares"] = store.share_counts([job["id"]]).get(job["id"], 0) if shared is None else shared
        return view

    def vview(voice: dict, uses: int | None = None) -> dict:
        n = store.voice_uses([voice["id"]]).get(voice["id"], 0) if uses is None else uses
        view = voice_view(voice, stored_peaks("voices", voice, voice["ref_path"]), n)
        view["image_url"] = images.thumb_url(voice["image_id"]) if voice["image_id"] else None
        return view

    def job_for(user: User, job_id: str, trashed: bool = False) -> dict:
        """A job this user may act on. One in the Trash is only found when `trashed` is set."""
        job = store.get_job(job_id)
        if job is None or (job["owner_id"] != user.id and not user.is_admin) or (job["deleted_at"] and not trashed):
            raise HTTPException(404, "Job not found")
        return job

    def voice_for(user: User, voice_id: str) -> dict:
        voice = store.get_voice(voice_id)
        if voice is None or (voice["owner_id"] != user.id and not user.is_admin):
            raise HTTPException(404, "Voice not found")
        return voice

    def voice_for_owner(user: User, voice_id: str) -> dict:
        # Cloned voices are private: only the owner may speak with one, admins included.
        voice = store.get_voice(voice_id)
        if voice is None or voice["owner_id"] != user.id:
            raise HTTPException(404, "Voice not found")
        return voice

    def lview(voice: dict, user: User, uses: int | None = None, added: bool | None = None) -> dict:
        """Lists pass `uses` and `added`, looked up once for all their voices."""
        n = store.voice_uses([voice["id"]]).get(voice["id"], 0) if uses is None else uses
        has = store.has_added(user.id, voice["id"]) if added is None else added
        view = library_view(voice, uses=n, added=has, mine=voice["owner_id"] == user.id)
        view["image_url"] = images.thumb_url(voice["image_id"]) if voice["image_id"] else None
        return view

    def voice_for_use(user_id: str, voice_id: str) -> dict:
        """A voice you may generate with: your own, or a shared one you have added to your list."""
        voice = store.get_voice(voice_id)
        if voice is None or (voice["owner_id"] != user_id and (voice["visibility"] == "private" or not store.has_added(user_id, voice_id))):
            raise HTTPException(404, "Voice not found")
        return voice

    def audio_path(job: dict) -> str:
        if job["state"] != "done" or not job["raw_path"] or not Path(job["raw_path"]).exists():
            raise HTTPException(404, "No audio for this job")
        return job["raw_path"]

    def check_voice_name(name: str) -> str:
        name = name.strip()
        if not 1 <= len(name) <= 60:
            raise HTTPException(422, "The voice name must be 1 to 60 characters.")
        return name

    def read_clip(file: UploadFile) -> tuple[np.ndarray, int]:
        data = file.file.read(settings.max_ref_bytes + 1)
        if len(data) > settings.max_ref_bytes:
            raise HTTPException(413, "The audio file is too large.")
        try:
            return sf.read(io.BytesIO(data), dtype="float32", always_2d=True)
        except Exception:
            raise HTTPException(422, "Could not read the audio. Send a WAV, FLAC or OGG file.") from None

    def check_storage(user: User, extra: int = 0) -> None:
        """Refuse when the user's stored audio plus `extra` bytes would go over the storage quota."""
        quota = settings.storage_quota_bytes
        if quota and store.storage_used(user.id) + extra > quota:
            raise HTTPException(413, f"This would go over your {quota / 1_000_000:g} MB of storage. Delete some audio and empty the Trash to make room.")

    def check_effects_allowed(job: dict) -> None:
        if job["kind"] == "music":
            raise HTTPException(422, "Effects are not available for music yet.")

    def render_to_file(target: Path, raw: str, fx: Effects, user: User) -> int:
        rendered = render_wav(raw, fx)
        check_storage(user, len(rendered))
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(rendered)
        return len(rendered)

    def check_job_quota(user: User, extra_bytes: int = 0) -> None:
        if store.count_active(user.id) >= settings.max_queued_per_user:
            raise HTTPException(429, f"You already have {settings.max_queued_per_user} jobs waiting.")
        check_storage(user, extra_bytes)  # the size of the new audio is not known yet, so this only stops users already at the limit

    # --- general --------------------------------------------------------------------------------------------

    @app.get("/api/mode")
    def mode():
        """No login: it is how the UI knows which sign-in to show, or whether the first admin is still to be made."""
        if isinstance(auth, LocalAuth):
            return {"mode": settings.app_mode, "setup": auth.accounts.needs_setup()}
        return {"mode": settings.app_mode}

    if isinstance(images, LocalImages):
        @app.get("/api/images/{image_id}")
        def picture(image_id: str):
            found = images.read(image_id)
            if found is None:
                raise HTTPException(404, "Picture not found")
            return Response(found[0], media_type=found[1],
                            headers={"X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=86400"})

    def gpu_state() -> dict:
        """Is any GPU worker answering, and what does the first one that does have loaded."""
        health = pool.health()
        up = [consumer for _row, consumer, is_up in health if is_up]
        return {"gpu": bool(up), "loaded": up[0].manager.loaded_kind if up else None,
                "workers": {"online": len(up), "total": len(health)}}

    @app.get("/api/health")
    def health():
        return {"status": "ok", **gpu_state()}

    @app.get("/api/me")
    def me(authorization: str | None = Header(default=None)):
        # The one call open to users who have not verified their email: it is how the UI finds out. It skips the
        # token cache so "I have verified" takes effect at once.
        user = identify(authorization, fresh=True)
        return {"id": user.id, "username": user.username, "roles": list(user.roles), "admin": user.is_admin,
                "email_verified": user.email_verified}

    @app.get("/api/config")
    def config(user: User = Depends(get_user)):
        music = {"min_seconds": MUSIC_MIN_SECONDS, "max_seconds": settings.music_max_seconds,
                 "max_lyrics_chars": settings.music_max_lyrics_chars, "max_style_chars": MUSIC_MAX_STYLE_CHARS}
        return {"music": music if user.can_use_music(settings) else None,"kinds": catalog["kinds"], "presets": catalog["presets"], "languages": catalog["languages"],
                "consent_text": settings.consent_text, "max_text_chars": user.max_text_chars(settings),
                "max_queued_per_user": settings.max_queued_per_user,
                "max_conversation_chars": settings.max_conversation_chars,
                "max_conversation_lines": settings.max_conversation_lines,
                "reference_seconds": {"min": settings.min_ref_seconds, "max": settings.max_ref_seconds},
                "trash_retention_days": settings.trash_retention_days}

    @app.get("/api/storage")
    def storage(user: User = Depends(get_user)):
        parts = store.storage_breakdown(user.id)
        return {"used_bytes": sum(parts.values()), "quota_bytes": settings.storage_quota_bytes, "breakdown": parts}

    @app.get("/api/queue")
    def queue_status(_user: User = Depends(get_user)):
        try:
            counts = smq.counts(settings.queue)
        except SmqError as exc:
            raise HTTPException(503, f"Queue unavailable: {exc}")
        return {"queue": counts, **gpu_state()}

    # --- voices ---------------------------------------------------------------------------------------------

    @app.get("/api/voices")
    def list_voices(user: User = Depends(get_user)):
        mine = store.list_voices(user.id)
        added = store.list_added_voices(user.id)
        uses = store.voice_uses([v["id"] for v in mine + added])
        return {"presets": [{"id": name, "name": name} for name in catalog["presets"]],
                "clones": [vview(v, uses.get(v["id"], 0)) for v in mine],
                "library": [lview(v, user, uses.get(v["id"], 0), True) for v in added],
                "favorites": store.list_favorite_voices(user.id)}

    @app.put("/api/favorite-voices/{kind}/{voice_id}", status_code=204)
    def favorite_voice(kind: str, voice_id: str, user: User = Depends(get_user)):
        voice_label_for(user.id, kind, voice_id, None)   # only voices this user can speak with
        store.set_favorite_voice(user.id, f"{kind}:{voice_id}", True)

    @app.delete("/api/favorite-voices/{kind}/{voice_id}", status_code=204)
    def unfavorite_voice(kind: str, voice_id: str, user: User = Depends(get_user)):
        store.set_favorite_voice(user.id, f"{kind}:{voice_id}", False)

    @app.post("/api/voices", status_code=201)
    def create_voice(name: str = Form(...), transcript: str = Form(...), consent: bool = Form(False),
                     file: UploadFile = File(...), user: User = Depends(get_user)):
        if not consent:
            raise HTTPException(400, "Confirm that you own this voice or have the speaker's permission.")
        name, transcript = check_voice_name(name), transcript.strip()
        if not transcript:
            raise HTTPException(422, "Type the exact words spoken in the clip.")
        audio, rate = read_clip(file)
        audio = audio.mean(axis=1)  # the cloning model wants mono
        seconds = len(audio) / rate
        if not settings.min_ref_seconds <= seconds <= settings.max_ref_seconds:
            raise HTTPException(422, f"The clip is {seconds:.1f}s long; use {settings.min_ref_seconds:g} to "
                                     f"{settings.max_ref_seconds:g} seconds.")
        check_storage(user, len(audio) * 2 + 44)  # 16-bit mono WAV
        voice_id = new_id()
        path = settings.data_dir / "voices" / voice_id / "ref.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, audio, rate, subtype="PCM_16")
        voice = store.add_voice(voice_id=voice_id, owner_id=user.id, owner_name=user.username, name=name,
                                ref_text=transcript, ref_path=str(path),
                                consent_text=f"{settings.consent_text} [accepted by {user.username}]",
                                peaks=waveform.dumps(waveform.compute_peaks(audio)), size_bytes=path.stat().st_size)
        return vview(voice)

    MAX_PENDING_TRANSCRIPTIONS = 3

    @app.post("/api/voices/transcribe", status_code=202)
    def transcribe_voice(file: UploadFile = File(...), user: User = Depends(get_user)):
        """Ask for a suggested transcript of a clip. It is queued like a job (same queue, same GPUs, one at a time), so
        this answers at once with an id to poll. It is only a suggestion: the form shows it for review, and the voice
        is created from whatever text the person confirms."""
        audio, rate = read_clip(file)
        if len(audio) / rate > settings.max_ref_seconds:
            raise HTTPException(422, f"The clip is longer than {settings.max_ref_seconds:g} seconds.")
        if store.count_pending_transcriptions(user.id) >= MAX_PENDING_TRANSCRIPTIONS:
            raise HTTPException(429, "Wait for your earlier transcriptions to finish.")
        path = settings.data_dir / "transcriptions" / f"{new_id()}.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, audio.mean(axis=1), rate, subtype="PCM_16")
        row = store.create_transcription(user.id, str(path))
        try:
            smq.send(settings.queue, json.dumps({"transcriptionId": row["id"]}))
            pool.wake()
        except SmqError as exc:
            log.error("could not queue transcription %s: %s", row["id"], exc)
            store.fail_transcription(row["id"], "Could not put the transcription in the queue")
            path.unlink(missing_ok=True)
            raise HTTPException(503, "The queue is unavailable. Try again shortly.")
        return tview(row)

    def tview(row: dict) -> dict:
        return {"id": row["id"], "state": row["state"], "text": row["text"], "error": row["error"]}

    @app.get("/api/voices/transcribe/{transcription_id}")
    def get_transcription(transcription_id: str, user: User = Depends(get_user)):
        row = store.get_transcription(transcription_id)
        if row is None or row["owner_id"] != user.id:
            raise HTTPException(404, "Transcription not found")
        return tview(row)

    @app.get("/api/voices/{voice_id}/audio")
    def voice_audio(voice_id: str, user: User = Depends(get_user)):
        voice = voice_for(user, voice_id)
        if not Path(voice["ref_path"]).exists():
            raise HTTPException(404, "Audio not found")
        return FileResponse(voice["ref_path"], media_type="audio/wav")

    @app.put("/api/voices/{voice_id}/image")
    def set_voice_image(voice_id: str, file: UploadFile = File(...), user: User = Depends(get_user),
                        authorization: str = Header(...)):
        voice = voice_for_owner(user, voice_id)
        if (file.content_type or "").lower() not in ALLOWED_TYPES:
            raise HTTPException(422, "Use a JPEG, PNG, GIF or WebP picture.")
        data = file.file.read(MAX_IMAGE_BYTES + 1)
        if not data:
            raise HTTPException(422, "Choose a picture to upload.")
        if len(data) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "That picture is too large (maximum 1 MB).")
        try:
            image_id = images.upload(data, file.filename or "voice", file.content_type or "image/png", authorization)
        except ImageError as exc:
            raise HTTPException(422 if exc.bad_picture else 503, str(exc))
        updated = store.set_voice_image(voice["id"], image_id)
        images.delete(voice["image_id"])
        return vview(updated)

    @app.delete("/api/voices/{voice_id}/image")
    def remove_voice_image(voice_id: str, user: User = Depends(get_user)):
        voice = voice_for_owner(user, voice_id)
        updated = store.set_voice_image(voice_id, None)
        images.delete(voice["image_id"])
        return vview(updated)

    # --- the shared voice library ---------------------------------------------------------------------------

    @app.put("/api/voices/{voice_id}/share")
    def share_voice(voice_id: str, body: VoiceShare, user: User = Depends(get_user)):
        voice = voice_for_owner(user, voice_id)
        if not body.consent and voice["visibility"] == "private":
            raise HTTPException(400, "Confirm that you have the speaker's permission to share this voice.")
        if body.visibility not in ("public", "link"):
            raise HTTPException(422, "Visibility must be 'public' or 'link'.")
        if body.language not in catalog["languages"]:
            raise HTTPException(422, f"Unsupported language '{body.language}'.")
        description = body.description.strip()
        if len(description) > 160:
            raise HTTPException(422, "The description must be 160 characters or fewer.")
        shared = store.share_voice(voice["id"], description=description, language=body.language, visibility=body.visibility,
                                   shared_by=ANONYMOUS if body.anonymous else user.label)
        return vview(shared)

    @app.delete("/api/voices/{voice_id}/share")
    def unshare_voice(voice_id: str, user: User = Depends(get_user)):
        voice_for_owner(user, voice_id)
        return vview(store.unshare_voice(voice_id))

    @app.get("/api/library")
    def library(q: str = "", user: User = Depends(get_user)):
        """Public voices, most used first. Voices shared by link are not listed."""
        voices = store.list_public_voices()
        needle = q.strip().lower()
        if needle:
            voices = [v for v in voices if needle in f"{v['name']} {v['description'] or ''} {v['shared_by'] or v['owner_name']} {v['language'] or ''}".lower()]
        uses = store.voice_uses([v["id"] for v in voices])
        added = store.added_ids(user.id)
        return sorted((lview(v, user, uses.get(v["id"], 0), v["id"] in added) for v in voices), key=lambda v: -v["uses"])

    @app.get("/api/library/{voice_id}")
    def library_voice(voice_id: str, user: User = Depends(get_user)):
        voice = store.get_voice(voice_id)
        if voice is None or (voice["visibility"] == "private" and voice["owner_id"] != user.id):
            raise HTTPException(404, "Voice not found")
        return lview(voice, user)

    @app.post("/api/library/{voice_id}/add", status_code=204)
    def add_library_voice(voice_id: str, user: User = Depends(get_user)):
        voice = store.get_voice(voice_id)
        if voice is None or voice["visibility"] == "private":
            raise HTTPException(404, "Voice not found")
        if voice["owner_id"] == user.id:
            raise HTTPException(400, "This is your own voice.")
        store.add_to_library(user.id, voice_id)

    @app.delete("/api/library/{voice_id}/add", status_code=204)
    def remove_library_voice(voice_id: str, user: User = Depends(get_user)):
        store.remove_from_library(user.id, voice_id)

    @app.get("/api/voices/export")
    def export_voices(user: User = Depends(get_user)):
        """Every cloned voice you own, as one zip."""
        data = voices_zip(store.list_voices(user.id))
        return Response(data, media_type="application/zip",
                        headers={"Content-Disposition": 'attachment; filename="voices.zip"'})

    @app.get("/api/voices/{voice_id}/export")
    def export_voice(voice_id: str, user: User = Depends(get_user)):
        voice = voice_for_owner(user, voice_id)
        if not Path(voice["ref_path"]).exists():
            raise HTTPException(404, "Audio not found")
        return Response(voices_zip([voice]), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{export_filename(voice["name"], set())}.zip"'})

    @app.patch("/api/voices/{voice_id}")
    def rename_voice(voice_id: str, body: VoiceRename, user: User = Depends(get_user)):
        voice_for_owner(user, voice_id)
        return vview(store.rename_voice(voice_id, check_voice_name(body.name)))

    @app.delete("/api/voices/{voice_id}", status_code=204)
    def delete_voice(voice_id: str, user: User = Depends(get_user)):
        voice = voice_for(user, voice_id)
        shutil.rmtree(Path(voice["ref_path"]).parent, ignore_errors=True)
        store.delete_voice(voice_id)
        images.delete(voice["image_id"])
        return Response(status_code=204)

    # --- jobs -----------------------------------------------------------------------------------------------

    def voice_label_for(user_id: str, kind: str, voice: str, instruct: str | None) -> str:
        """Check that this user may speak with this voice, and return the name to show for it."""
        if kind not in ("preset", "clone") or kind not in catalog["kinds"]:
            raise HTTPException(422, f"Unknown kind '{kind}'.")
        if kind == "preset":
            if voice not in catalog["presets"]:
                raise HTTPException(404, f"Unknown preset voice '{voice}'.")
            return voice
        if instruct:
            raise HTTPException(422, "Style instructions only work with preset voices.")
        return voice_for_use(user_id, voice)["name"]

    def script_for(user: User, body: JobCreate) -> list[dict]:
        if not body.lines:
            raise HTTPException(422, "Add at least one line.")
        if len(body.lines) > settings.max_conversation_lines:
            raise HTTPException(422, f"A conversation can have at most {settings.max_conversation_lines} lines.")
        texts = [line.text.strip() for line in body.lines]
        if not all(texts):
            raise HTTPException(422, "Every line needs some text.")
        limit = user.max_text_chars(settings)
        if any(len(text) > limit for text in texts):
            raise HTTPException(422, f"Each line can be at most {limit} characters.")
        if sum(map(len, texts)) > settings.max_conversation_chars:
            raise HTTPException(422, f"The conversation is longer than {settings.max_conversation_chars} characters.")
        return [{"kind": line.kind, "voice": line.voice, "label": voice_label_for(user.id, line.kind, line.voice, line.instruct),
                 "text": text, "instruct": line.instruct or None} for line, text in zip(body.lines, texts)]

    @app.post("/api/jobs", status_code=201)
    def create_job(body: JobCreate, user: User = Depends(get_user)):
        if body.kind not in ("preset", "clone", "conversation"):
            raise HTTPException(422, f"Unknown kind '{body.kind}'.")
        if body.language not in catalog["languages"]:
            raise HTTPException(422, f"Unsupported language '{body.language}'.")
        script = None
        if body.kind == "conversation":
            lines = script_for(user, body)
            voice, instruct = "", None
            label, text = conversation.label(lines), conversation.transcript(lines)
            script = json.dumps({"gap": body.gap_seconds, "lines": lines})
        else:
            text, voice, instruct = body.text.strip(), body.voice, body.instruct or None
            if not text:
                raise HTTPException(422, "The text is empty.")
            limit = user.max_text_chars(settings)
            if len(text) > limit:
                raise HTTPException(422, f"The text is longer than {limit} characters.")
            label = voice_label_for(user.id, body.kind, voice, instruct)
        check_job_quota(user)
        job = store.create_job(owner_id=user.id, owner_name=user.username, kind=body.kind, voice=voice,
                               voice_label=label, text=text, language=body.language, instruct=instruct, script=script)
        return jview(enqueue(job))

    @app.post("/api/music", status_code=201)
    def create_music(body: MusicCreate, user: User = Depends(require_music)):
        style, lyrics = body.style.strip(), body.lyrics.strip()
        if not 1 <= len(style) <= MUSIC_MAX_STYLE_CHARS:
            raise HTTPException(422, f"Describe the style in 1 to {MUSIC_MAX_STYLE_CHARS} characters.")
        if len(lyrics) > settings.music_max_lyrics_chars:
            raise HTTPException(422, f"The lyrics are longer than {settings.music_max_lyrics_chars} characters.")
        if not lyrics and not body.instrumental:
            raise HTTPException(422, "Write some lyrics, or make it instrumental.")
        if not MUSIC_MIN_SECONDS <= body.duration <= settings.music_max_seconds:
            raise HTTPException(422, f"A song is {MUSIC_MIN_SECONDS} to {settings.music_max_seconds} seconds long.")
        check_job_quota(user, body.duration * MUSIC_BYTES_PER_SECOND)
        params = {"duration": body.duration, "instrumental": body.instrumental, "model": body.model,
                  "use_lm": body.use_lm, "shift": body.shift,
                  "seed": secrets.randbelow(2**31) if body.seed is None else body.seed}
        job = store.create_job(owner_id=user.id, owner_name=user.username, kind="music", voice="",
                               voice_label=style if len(style) <= 60 else style[:59] + "…", text=lyrics,
                               language="English", instruct=style, params=json.dumps(params))
        return jview(enqueue(job))

    def enqueue(job: dict) -> dict:
        try:
            smq.send(settings.music_queue if job["kind"] == "music" else settings.queue, json.dumps({"jobId": job["id"]}))
            pool.wake()                          # start now, however long the idle poll delay has grown
        except SmqError as exc:
            log.error("could not queue job %s: %s", job["id"], exc)
            store.fail(job["id"], "Could not put the job in the queue")
            raise HTTPException(503, "The queue is unavailable. Try again shortly.")
        return job

    @app.post("/api/jobs/{job_id}/retry")
    def retry_job(job_id: str, user: User = Depends(get_user)):
        """Run a failed or cancelled job again, with the same text, voice and settings."""
        job = job_for(user, job_id)
        if job["state"] not in ("failed", "cancelled"):
            raise HTTPException(409, "Only a failed or cancelled job can be retried.")
        if job["kind"] == "music":
            check_music(user)
        used = json.loads(job["script"])["lines"] if job["kind"] == "conversation" else [job]
        for line in used:
            if line["kind"] != "clone":
                continue
            try:
                voice_for_use(job["owner_id"], line["voice"])
            except HTTPException:
                raise HTTPException(404, "The cloned voice for this job no longer exists or is no longer shared with you.")
        check_job_quota(user)
        store.retry(job_id)
        return jview(enqueue(store.get_job(job_id)))

    @app.get("/api/jobs")
    def list_jobs(limit: int = Query(50, ge=1, le=200), offset: int = Query(0, ge=0), all: bool = False,
                  favorite: bool = False, state: str = Query("all", pattern="^(all|active|done|trash)$"),
                  q: str = Query("", max_length=200), kind: str = Query("", pattern="^(|speech|music|all)$"),
                  response: Response = None, user: User = Depends(get_user)):
        if all and not user.is_admin:
            raise HTTPException(403, "Only admins can list everyone's jobs.")
        owner = None if all else user.id
        # Speech and music each have their own history. The Trash holds both, and "active" counts both.
        kind = kind or ("all" if state in ("trash", "active") else "speech")
        response.headers["X-Total-Count"] = str(store.count_jobs(owner, favorite, state, q, kind))   # for the page numbers
        jobs = store.list_jobs(owner, limit, offset, favorite, state, q, kind)
        counts = store.share_counts([j["id"] for j in jobs if j["state"] == "done"])
        return [jview(j, counts.get(j["id"], 0)) for j in jobs]

    @app.get("/api/jobs/{job_id}")
    def get_job(job_id: str, user: User = Depends(get_user)):
        return jview(job_for(user, job_id))

    @app.get("/api/jobs/{job_id}/audio")
    def job_audio(job_id: str, format: str = Query("wav", pattern="^(wav|mp3)$"), user: User = Depends(get_user)):
        path = audio_path(job_for(user, job_id, trashed=True))   # listen before deciding whether to restore
        if format == "mp3":
            return Response(to_mp3(path), media_type="audio/mpeg")
        return FileResponse(path, media_type="audio/wav")

    @app.put("/api/jobs/{job_id}/favorite")
    def favorite_job(job_id: str, user: User = Depends(get_user)):
        job_for(user, job_id)
        store.set_favorite(job_id, True)
        return jview(store.get_job(job_id))

    @app.delete("/api/jobs/{job_id}/favorite")
    def unfavorite_job(job_id: str, user: User = Depends(get_user)):
        job_for(user, job_id)
        store.set_favorite(job_id, False)
        return jview(store.get_job(job_id))

    @app.post("/api/jobs/{job_id}/render")
    def render_job(job_id: str, fx: Effects, user: User = Depends(get_user)):
        """Apply effects to the stored raw audio on the CPU. Nothing is saved; the original stays untouched."""
        job = job_for(user, job_id)
        check_effects_allowed(job)
        return Response(render_wav(audio_path(job), fx), media_type="audio/wav")

    @app.post("/api/jobs/{job_id}/effects-clip", status_code=201)
    def save_effects_clip(job_id: str, fx: Effects, user: User = Depends(get_user)):
        """Keep a rendering with effects as a clip of its own in the history. It needs no GPU, so it uses no job slot,
        but it counts against the storage quota like any audio."""
        source = job_for(user, job_id)
        check_effects_allowed(source)
        raw = audio_path(source)
        if fx == Effects():
            raise HTTPException(422, "Set at least one effect first.")
        clip_id = new_id()
        target = settings.data_dir / "jobs" / clip_id / "raw.wav"
        size_bytes = render_to_file(target, raw, fx, user)
        job = store.create_finished_job(
            owner_id=user.id, owner_name=user.username, kind=source["kind"], voice=source["voice"], voice_label=source["voice_label"],
            text=source["text"], language=source["language"], instruct=source["instruct"], raw_path=str(target),
            duration=sf.info(target).duration, peaks=waveform.dumps(waveform.peaks_for_file(str(target))), size_bytes=size_bytes, job_id=clip_id,
            script=source["script"])
        return jview(job)

    # --- share links ----------------------------------------------------------------------------------------

    signer = sharing.AccessSigner()
    app.state.signer = signer

    def share_for(user: User, token: str) -> dict:
        share = store.get_share(token)
        if share is None or share["owner_id"] != user.id:
            raise HTTPException(404, "Link not found")
        return share

    @app.post("/api/jobs/{job_id}/shares", status_code=201)
    def create_share(job_id: str, body: ShareCreate, user: User = Depends(get_user)):
        job = job_for(user, job_id)
        raw = audio_path(job)
        pin = (body.pin or "").strip() or None
        if pin and not sharing.valid_pin(pin):
            raise HTTPException(422, f"The PIN must be {sharing.PIN_MIN} to {sharing.PIN_MAX} digits.")
        token = secrets.token_urlsafe(16)
        copy: str | None = None
        copy_size: int | None = None
        if body.effects is not None and body.effects != Effects():
            check_effects_allowed(job)
            target = settings.data_dir / "jobs" / job_id / "shares" / f"{token}.wav"
            copy, copy_size = str(target), render_to_file(target, raw, body.effects, user)
        expires = None
        if body.expires_in_hours:
            expires = (datetime.now(timezone.utc) + timedelta(hours=body.expires_in_hours)).isoformat(timespec="microseconds")
        share = store.add_share(token=token, job_id=job_id, owner_id=user.id, pin_hash=sharing.hash_pin(pin) if pin else None, pin_plain=pin,
                                audio_path=copy, allow_download=body.allow_download, show_text=body.show_text, expires_at=expires,
                                size_bytes=copy_size)
        return share_view(share)

    @app.get("/api/jobs/{job_id}/shares")
    def list_shares(job_id: str, user: User = Depends(get_user)):
        job_for(user, job_id)
        return [share_view(s) for s in store.list_shares(job_id) if s["owner_id"] == user.id]

    @app.delete("/api/shares/{token}", status_code=204)
    def revoke_share(token: str, user: User = Depends(get_user)):
        share = share_for(user, token)
        if share["audio_path"]:
            Path(share["audio_path"]).unlink(missing_ok=True)
        store.delete_share(token)
        return Response(status_code=204)

    # The routes below are open to anyone who has the link: no login. Every failure for a link that does not
    # exist, has expired or was revoked is the same 404, so a visitor learns nothing about which it was.

    def live_share(token: str) -> tuple[dict, dict]:
        share = store.get_share(token)
        gone = HTTPException(404, "This link is no longer available.")
        if share is None or (share["expires_at"] and share["expires_at"] <= now_iso()):
            raise gone
        job = store.get_job(share["job_id"])
        if job is None or job["deleted_at"]:     # in the Trash the link is paused; restoring the job brings it back
            raise gone
        try:
            audio_path(job)
        except HTTPException:
            raise gone
        if share["audio_path"] and not Path(share["audio_path"]).exists():
            raise gone
        return share, job

    def lock_remaining(share: dict) -> int:
        until = share["locked_until"]
        if not until or until <= now_iso():
            return 0
        return max(1, int((datetime.fromisoformat(until) - datetime.now(timezone.utc)).total_seconds()))

    def locked_error(seconds: int) -> HTTPException:
        minutes = -(-seconds // 60)
        return HTTPException(429, f"Too many attempts. Try again in {minutes} minute{'s' if minutes != 1 else ''}.",
                             headers={"Retry-After": str(seconds)})

    def speakers_of(job: dict) -> list[dict] | None:
        """Who is heard in a conversation, in the order they first speak, each with the picture of their voice if any."""
        if job["kind"] != "conversation":
            return None
        lines = {(line["kind"], line["voice"]): line for line in json.loads(job["script"])["lines"]}   # one per voice
        found = []
        for (kind, voice_id), line in lines.items():
            voice = store.get_voice(voice_id) if kind == "clone" else None
            found.append({"name": line["label"],
                          "image_url": images.thumb_url(voice["image_id"]) if voice and voice["image_id"] else None})
        return found

    def public_view(share: dict, job: dict, access: str | None) -> dict:
        path = share["audio_path"] or job["raw_path"]
        if share["audio_path"]:
            duration, peaks = sf.info(path).duration, waveform.peaks_for_file(path)
        else:
            duration, peaks = job["duration_seconds"], stored_peaks("jobs", job, path)
        url = f"/api/public/{share['id']}/audio" + (f"?access={access}" if access else "")
        voice = store.get_voice(job["voice"]) if job["kind"] == "clone" else None
        image = images.thumb_url(voice["image_id"]) if voice and voice["image_id"] else None
        return {"requires_pin": False, "voice_label": job["voice_label"], "image_url": image, "language": job["language"],
                "speakers": speakers_of(job),
                "duration_seconds": duration, "peaks": peaks, "allow_download": bool(share["allow_download"]),
                "text": job["text"] if share["show_text"] else None, "audio_url": url}

    @app.get("/api/public/{token}")
    def public_share(token: str):
        share, job = live_share(token)
        if share["pin_hash"]:
            return {"requires_pin": True, "locked_seconds": lock_remaining(share)}
        store.note_opened(token)
        return public_view(share, job, None)

    @app.post("/api/public/{token}/unlock")
    def public_unlock(token: str, body: PinAttempt):
        share, job = live_share(token)
        if not share["pin_hash"]:
            return public_view(share, job, None)
        remaining = lock_remaining(share)
        if remaining:
            raise locked_error(remaining)
        if not (sharing.valid_pin(body.pin) and sharing.check_pin(body.pin, share["pin_hash"])):
            updated = store.note_failed_pin(token, sharing.MAX_FAILED_PINS, sharing.LOCK_SECONDS) or share
            remaining = lock_remaining(updated)
            if remaining:
                raise locked_error(remaining)
            left = sharing.MAX_FAILED_PINS - updated["failed_attempts"]
            raise HTTPException(403, f"Wrong PIN. {left} {'try' if left == 1 else 'tries'} left.")
        store.clear_failed_pins(token)
        store.note_opened(token)
        return public_view(share, job, signer.issue(token))

    @app.get("/api/public/{token}/audio")
    def public_audio(token: str, access: str | None = None, download: bool = False,
                     format: str = Query("wav", pattern="^(wav|mp3)$")):
        share, job = live_share(token)
        if share["pin_hash"] and not signer.valid(token, access):
            raise HTTPException(403, "Enter the PIN to listen.")
        if download and not share["allow_download"]:
            raise HTTPException(403, "The owner turned downloads off for this link.")
        if format == "mp3" and not download:
            raise HTTPException(403, "MP3 is only available as a download.")
        path = share["audio_path"] or job["raw_path"]
        stem = re.sub(r'[^A-Za-z0-9._-]+', '_', job['voice_label'] or 'audio')
        headers = {"Cache-Control": "private, no-store"}
        if format == "mp3":
            headers["Content-Disposition"] = f'attachment; filename="{stem}.mp3"'
            return Response(to_mp3(path), media_type="audio/mpeg", headers=headers)
        return FileResponse(path, media_type="audio/wav",
                            **({"filename": f"{stem}.wav", "content_disposition_type": "attachment"} if download else {}),
                            headers=headers)

    # --- GPU workers (admin) --------------------------------------------------------------------------------

    def worker_fields(name: str | None, url: str | None, token: str | None, *, others: list[dict]) -> dict:
        fields: dict = {}
        if name is not None:
            name = name.strip()
            if not 1 <= len(name) <= 60:
                raise HTTPException(422, "The worker name must be 1 to 60 characters.")
            fields["name"] = name
        if url is not None:
            try:
                fields["url"] = check_worker_url(url)
            except ValueError as exc:
                raise HTTPException(422, str(exc))
            if any(o["url"] == fields["url"] for o in others):
                raise HTTPException(409, "A worker with this address is already registered.")
        if token:
            fields["token"] = token.strip()
        return fields

    def worker_view(worker_id: str) -> dict:
        return next(v for v in pool.views() if v["id"] == worker_id)

    def music_address(url: str) -> str | None:
        if not url.strip():
            return None
        try:
            return check_worker_url(url)
        except ValueError as exc:
            raise HTTPException(422, f"Music address: {exc}")

    @app.get("/api/admin/workers")
    def list_workers(_admin: User = Depends(require_admin)):
        return pool.views()

    @app.get("/api/admin/stats")
    def usage_stats(days: int = Query(30, ge=1, le=180), scope: str = Query("all", pattern="^(all|me)$"),
                    user: User = Depends(require_admin)):
        """Usage numbers for the analytics page. Admins and moderators may read them; the per-user table is only
        for admins, because only admins see other people's jobs."""
        now = datetime.now(timezone.utc)
        rows = store.stat_jobs(window_start(now, 2 * days).isoformat(), user.id if scope == "me" else None)
        everyone = scope == "all" and user.is_admin
        return build_stats(rows, days, now, include_users=everyone, clone_counts=store.clone_counts() if everyone else None)

    @app.post("/api/admin/workers", status_code=201)
    def add_worker(body: WorkerCreate, _admin: User = Depends(require_admin)):
        existing = store.list_workers()
        if len(existing) >= MAX_WORKERS:
            raise HTTPException(422, f"At most {MAX_WORKERS} workers can be registered.")
        if not body.token.strip():
            raise HTTPException(422, "The worker's token is required.")
        fields = worker_fields(body.name, body.url, body.token, others=existing)
        row = store.add_worker(fields["name"], fields["url"], fields["token"], body.enabled,
                               music_url=music_address(body.music_url))
        pool.reconcile()
        return worker_view(row["id"])

    @app.patch("/api/admin/workers/{worker_id}")
    def edit_worker(worker_id: str, body: WorkerUpdate, _admin: User = Depends(require_admin)):
        if store.get_worker(worker_id) is None:
            raise HTTPException(404, "Worker not found")
        others = [w for w in store.list_workers() if w["id"] != worker_id]
        fields = worker_fields(body.name, body.url, body.token, others=others)
        if body.enabled is not None:
            fields["enabled"] = body.enabled
        if body.music_url is not None:
            fields["music_url"] = music_address(body.music_url)
        store.update_worker(worker_id, **fields)
        pool.reconcile()
        return worker_view(worker_id)

    @app.delete("/api/admin/workers/{worker_id}", status_code=204)
    def remove_worker(worker_id: str, _admin: User = Depends(require_admin)):
        if store.get_worker(worker_id) is None:
            raise HTTPException(404, "Worker not found")
        store.delete_worker(worker_id)
        pool.reconcile()          # fails the job it was running, if any
        return Response(status_code=204)

    @app.post("/api/admin/workers/probe")
    def probe_worker(body: WorkerProbe, _admin: User = Depends(require_admin)):
        """Try an address and token before (or after) saving them. Always answers 200; `ok` says how it went."""
        try:
            url = check_worker_url(body.url)
        except ValueError as exc:
            raise HTTPException(422, str(exc))
        token = body.token.strip()
        if not token and body.id and (saved := store.get_worker(body.id)):
            token = saved["token"]
        row = {"id": body.id, "name": "probe", "url": url, "token": token, "enabled": 1, "music_url": url}
        probe_manager = music_factory(row) if body.music else manager_factory(row)
        try:
            return probe_manager.probe()
        finally:
            probe_manager.close()

    @app.get("/api/effect-presets")
    def list_effect_presets(user: User = Depends(get_user)):
        return [preset_view(p) for p in store.list_effect_presets(user.id)]

    @app.post("/api/effect-presets", status_code=201)
    def save_effect_preset(body: EffectPresetCreate, user: User = Depends(get_user)):
        name = body.name.strip()
        if not 1 <= len(name) <= 40:
            raise HTTPException(422, "The preset name must be 1 to 40 characters.")
        return preset_view(store.save_effect_preset(user.id, name, body.settings.model_dump_json()))

    @app.delete("/api/effect-presets/{preset_id}", status_code=204)
    def delete_effect_preset(preset_id: str, user: User = Depends(get_user)):
        preset = store.get_effect_preset(preset_id)
        if preset is None or preset["owner_id"] != user.id:
            raise HTTPException(404, "Preset not found")
        store.delete_effect_preset(preset_id)
        return Response(status_code=204)

    @app.post("/api/jobs/{job_id}/cancel")
    def cancel_job(job_id: str, user: User = Depends(get_user)):
        job = job_for(user, job_id)
        if job["state"] not in ("queued", "running"):
            raise HTTPException(409, "The job has already finished.")
        store.cancel(job_id)
        return jview(store.get_job(job_id))

    @app.delete("/api/jobs/{job_id}", status_code=204)
    def delete_job(job_id: str, user: User = Depends(get_user)):
        """Move a job to the Trash."""
        job_for(user, job_id)
        if not store.trash_job(job_id):
            raise HTTPException(409, "Cancel the job first.")
        return Response(status_code=204)

    # --- trash ----------------------------------------------------------------------------------------------

    @app.post("/api/jobs/{job_id}/restore")
    def restore_job(job_id: str, user: User = Depends(get_user)):
        job_for(user, job_id, trashed=True)
        if not store.restore_job(job_id):
            raise HTTPException(409, "This job is not in the Trash.")
        return jview(store.get_job(job_id))

    @app.delete("/api/trash/{job_id}", status_code=204)
    def delete_forever(job_id: str, user: User = Depends(get_user)):
        job_for(user, job_id, trashed=True)
        if not trash.purge(store, settings, [job_id]):
            raise HTTPException(409, "This job is not in the Trash.")
        return Response(status_code=204)

    @app.delete("/api/trash", status_code=204)
    def empty_trash(user: User = Depends(get_user)):
        """Only ever your own, admins included."""
        trash.purge(store, settings, store.trashed_ids(owner_id=user.id))
        return Response(status_code=204)

    return app
