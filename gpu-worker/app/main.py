"""GPU worker: a thin HTTP service around the speech models. It keeps no state worth saving: no database, no
audio storage, no users. The backend sends one chunk of text and gets a WAV back; it owns everything else.

    GET  /health            no auth; {"status": "ok", "loaded": "preset" | "clone" | null}
    GET  /v1/info           kinds, preset voices and languages this worker serves
    POST /v1/synthesize     multipart form -> audio/wav (one chunk of text)
"""
from __future__ import annotations

import hashlib
import hmac
import io
import logging
import shutil
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
import yaml
from fastapi.exceptions import RequestValidationError
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response

from .engines import ModelManager, SpeechRequest

log = logging.getLogger("worker")

MAX_REF_BYTES = 10_000_000
MAX_CACHED_REFS = 50


def create_app(config: dict | None = None, *, token: str | None = None, idle_unload_seconds: float | None = None,
               max_chunk_chars: int | None = None, clock=time.monotonic, start_unloader: bool = True,
               synthesis_timeout_seconds: float | None = None, exit_fn=None, restart_delay: float = 1.0) -> FastAPI:
    import os

    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    token = token if token is not None else os.environ.get("WORKER_TOKEN", "")
    if not token:
        raise RuntimeError("Set WORKER_TOKEN: the secret the backend sends to use this worker.")
    if config is None:
        config = yaml.safe_load(Path(os.environ.get("MODELS_CONFIG", "models.yaml")).read_text())
    idle = idle_unload_seconds if idle_unload_seconds is not None else float(os.environ.get("IDLE_UNLOAD_SECONDS", "300"))
    max_chars = max_chunk_chars or int(os.environ.get("MAX_CHUNK_CHARS", "1000"))

    # A synthesis that runs longer than this is treated as stuck. 0 turns the limit off. Loading a model is not counted.
    synth_limit = (synthesis_timeout_seconds if synthesis_timeout_seconds is not None
                   else float(os.environ.get("SYNTHESIS_TIMEOUT_SECONDS", "300")))
    exit_fn = exit_fn or os._exit
    stuck = threading.Event()                    # set once a synthesis was abandoned: the process is about to restart

    manager = ModelManager(config)
    gpu = threading.Lock()                       # one synthesis at a time; others wait their turn
    refs_dir = Path(tempfile.mkdtemp(prefix="tts-refs-"))
    stop = threading.Event()

    def unloader() -> None:
        while not stop.wait(min(10.0, max(idle / 4, 0.05))):
            if gpu.acquire(blocking=False):
                try:
                    if manager.unload_if_idle(clock(), idle):
                        shutil.rmtree(refs_dir, ignore_errors=True)
                        refs_dir.mkdir(parents=True, exist_ok=True)
                finally:
                    gpu.release()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        thread = None
        if start_unloader and idle > 0:
            thread = threading.Thread(target=unloader, name="unloader", daemon=True)
            thread.start()
        yield
        stop.set()
        if thread:
            thread.join(timeout=5)
        shutil.rmtree(refs_dir, ignore_errors=True)

    app = FastAPI(title="TTS GPU worker", lifespan=lifespan)
    app.state.manager = manager

    @app.middleware("http")
    async def show_rejected_bodies(request, call_next):
        """When a request is refused with 422, log the start of its body: the quickest way to see what a client
        really sent. (Never the token: that is a header.)"""
        body = await request.body() if request.url.path == "/v1/synthesize" else b""
        response = await call_next(request)
        if response.status_code == 422:
            log.warning("rejected body starts with: %r", body[:300])
        return response

    @app.exception_handler(RequestValidationError)
    async def log_bad_request(request, exc: RequestValidationError):
        log.warning("rejected %s %s (%s): %s", request.method, request.url.path, request.headers.get("content-type"),
                    "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors()))
        return JSONResponse({"detail": jsonable_encoder(exc.errors())}, status_code=422)

    def require_token(authorization: str | None = Header(default=None)) -> None:
        supplied = (authorization or "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(supplied.encode(), token.encode()):
            raise HTTPException(401, "Bad or missing worker token", headers={"WWW-Authenticate": "Bearer"})

    def ref_path(data: bytes) -> str:
        """Reference clips are cached on disk by content hash, so a repeated clone chunk reuses the same file (and
        the engine's cached voice prompt)."""
        path = refs_dir / f"{hashlib.sha256(data).hexdigest()}.wav"
        if not path.exists():
            files = sorted(refs_dir.glob("*.wav"), key=lambda p: p.stat().st_mtime)
            for old in files[: max(0, len(files) - MAX_CACHED_REFS + 1)]:
                old.unlink(missing_ok=True)
            path.write_bytes(data)
        return str(path)

    @app.get("/health")
    def health():
        if stuck.is_set():
            return JSONResponse({"status": "restarting", "loaded": None}, status_code=503)
        return {"status": "ok", "loaded": manager.loaded_kind}

    @app.get("/v1/info", dependencies=[Depends(require_token)])
    def info():
        return {"kinds": manager.kinds, "presets": manager.presets, "languages": manager.languages,
                "loaded": manager.loaded_kind, "max_chunk_chars": max_chars}

    @app.post("/v1/synthesize", dependencies=[Depends(require_token)])
    def synthesize(kind: str = Form(...), text: str = Form(...), language: str = Form("English"),
                   speaker: str | None = Form(None), instruct: str | None = Form(None),
                   ref_text: str | None = Form(None), ref_audio: UploadFile | None = File(None)):
        if kind not in manager.kinds:
            raise HTTPException(422, f"Unknown kind '{kind}'. This worker serves: {', '.join(manager.kinds)}.")
        text = text.strip()
        if not text:
            raise HTTPException(422, "The text is empty.")
        if len(text) > max_chars:
            raise HTTPException(422, f"The text is longer than {max_chars} characters; send it in chunks.")
        if language not in manager.languages:
            raise HTTPException(422, f"Unsupported language '{language}'.")
        if kind == "preset":
            if speaker not in manager.presets:
                raise HTTPException(422, f"Unknown preset voice '{speaker}'.")
            request = SpeechRequest(kind=kind, language=language, speaker=speaker, instruct=instruct or None)
        else:
            if ref_audio is None or not (ref_text or "").strip():
                raise HTTPException(422, "Cloning needs ref_audio and ref_text.")
            data = ref_audio.file.read(MAX_REF_BYTES + 1)
            if len(data) > MAX_REF_BYTES:
                raise HTTPException(413, "The reference audio is too large.")
            try:
                sf.info(io.BytesIO(data))
            except Exception:
                raise HTTPException(422, "Could not read the reference audio.")
            request = SpeechRequest(kind=kind, language=language, ref_audio=ref_path(data), ref_text=ref_text.strip())

        if stuck.is_set():
            raise HTTPException(503, "The worker is restarting after a stuck synthesis. Try again shortly.")
        with gpu:
            if stuck.is_set():
                raise HTTPException(503, "The worker is restarting after a stuck synthesis. Try again shortly.")
            try:
                engine = manager.engine_for(kind)       # may load or swap a model: this can take a while
                outcome: dict = {}

                def generate() -> None:
                    try:
                        outcome["audio"] = engine.synthesize(request, [text], lambda done, total: None)
                    except BaseException as exc:         # handed back to this request below
                        outcome["error"] = exc

                # Run in its own thread so this request can stop waiting. A thread stuck in a GPU call cannot be
                # killed, so the only reliable recovery is to answer, then restart the whole process; Docker's
                # restart policy brings it back with a clean GPU. The backend sees a 504 and retries the job.
                runner = threading.Thread(target=generate, name="synthesis", daemon=True)
                runner.start()
                runner.join(synth_limit or None)
                if runner.is_alive():
                    stuck.set()
                    log.error("synthesis still running after %.0f s: abandoning it and restarting the worker", synth_limit)
                    threading.Timer(restart_delay, exit_fn, args=(1,)).start()
                    return JSONResponse({"detail": f"The synthesis took longer than {synth_limit:g} s and was abandoned. "
                                                   "The worker is restarting; the job will be retried."}, status_code=504)
                if "error" in outcome:
                    raise outcome["error"]
                audio, rate = outcome["audio"]
            except Exception as exc:
                log.exception("synthesis failed")
                return JSONResponse({"detail": f"{type(exc).__name__}: {exc}"[:500]}, status_code=500)
            finally:
                manager.touch(clock())
            loaded = manager.loaded_kind
        buffer = io.BytesIO()
        sf.write(buffer, audio, rate, format="WAV", subtype="PCM_16")
        return Response(buffer.getvalue(), media_type="audio/wav", headers={"X-Loaded-Kind": loaded or ""})

    return app
