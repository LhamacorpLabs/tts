"""GPU worker: a thin HTTP service around the speech models. It keeps no state worth saving: no database, no
audio storage, no users. The backend sends one chunk of text and gets a WAV back; it owns everything else.

    GET  /health            no auth; {"status": "ok", "loaded": "preset" | "clone" | null, "models": [...]}
    GET  /v1/info           kinds, preset voices and languages this worker serves
    POST /v1/synthesize     multipart form -> audio/wav (one chunk of text)
    POST /v1/transcribe     multipart form (ref_audio) -> {"text", "language"}; the model is freed after its idle time
"""
from __future__ import annotations

import hashlib
import hmac
import io
import logging
import os
import shutil
import tempfile
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path

import soundfile as sf
import yaml
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response

from .engines import TRANSCRIBE, GpuMemory, ModelManager, SpeechRequest, TorchGpu

log = logging.getLogger("worker")

MAX_REF_BYTES = 10_000_000
MAX_CACHED_REFS = 50


def create_app(config: dict | None = None, *, token: str | None = None, idle_unload_seconds: float | None = None,
               max_chunk_chars: int | None = None, clock=time.monotonic, start_unloader: bool = True,
               synthesis_timeout_seconds: float | None = None, transcribe_timeout_seconds: float | None = None, exit_fn=None, restart_delay: float = 1.0,
               gpu_memory: GpuMemory | None = None, gpu_reserve_gb: float | None = None, gpu_hard_cap: bool | None = None) -> FastAPI:
    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    token = token if token is not None else os.environ.get("WORKER_TOKEN", "")
    if not token:
        raise RuntimeError("Set WORKER_TOKEN: the secret the backend sends to use this worker.")
    if config is None:
        config = yaml.safe_load(Path(os.environ.get("MODELS_CONFIG", "models.yaml")).read_text())
    idle = idle_unload_seconds if idle_unload_seconds is not None else float(os.environ.get("IDLE_UNLOAD_SECONDS", "300"))
    max_chars = max_chunk_chars or int(os.environ.get("MAX_CHUNK_CHARS", "1000"))

    # A synthesis (or a model load) that runs longer than its limit is treated as stuck. 0 turns a limit off.
    synth_limit = (synthesis_timeout_seconds if synthesis_timeout_seconds is not None
                   else float(os.environ.get("SYNTHESIS_TIMEOUT_SECONDS", "120")))
    # Whisper must finish within this, or the transcription is answered with an error (and the worker restarts, as
    # for a stuck synthesis, because a thread stuck in a GPU call cannot be killed). A first run also downloads the
    # model, so raise TRANSCRIBE_TIMEOUT_SECONDS for that one time if the connection is slow.
    transcribe_limit = (transcribe_timeout_seconds if transcribe_timeout_seconds is not None
                        else float(os.environ.get("TRANSCRIBE_TIMEOUT_SECONDS", "60")))
    load_limit = float(os.environ.get("MODEL_LOAD_TIMEOUT_SECONDS", "1800"))   # a first download can be slow
    exit_fn = exit_fn or os._exit
    stuck = threading.Event()                    # set once a synthesis was abandoned: the process is about to restart

    if gpu_reserve_gb is None and os.environ.get("GPU_RESERVE_GB"):
        gpu_reserve_gb = float(os.environ["GPU_RESERVE_GB"])
    if gpu_hard_cap is None and os.environ.get("GPU_HARD_CAP"):
        gpu_hard_cap = os.environ["GPU_HARD_CAP"].strip().lower() not in ("0", "false", "no", "off")
    manager = ModelManager(config, default_idle=idle, clock=clock, gpu=gpu_memory or TorchGpu(), reserve_gb=gpu_reserve_gb,
                           hard_cap=gpu_hard_cap)
    gpu = threading.Lock()                       # one synthesis at a time; others wait their turn
    refs_dir = Path(tempfile.mkdtemp(prefix="tts-refs-"))
    stop = threading.Event()

    def unloader() -> None:
        while not stop.wait(min(10.0, max(manager.idle_check_seconds / 4, 0.05))):
            if gpu.acquire(blocking=False):
                try:
                    if manager.unload_idle(clock()):
                        shutil.rmtree(refs_dir, ignore_errors=True)
                        refs_dir.mkdir(parents=True, exist_ok=True)
                finally:
                    gpu.release()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        thread = None
        if start_unloader and manager.idle_check_seconds > 0:
            thread = threading.Thread(target=unloader, name="unloader", daemon=True)
            thread.start()
        yield
        stop.set()
        if thread:
            thread.join(timeout=5)
        shutil.rmtree(refs_dir, ignore_errors=True)

    app = FastAPI(title="TTS GPU worker", lifespan=lifespan)
    app.state.manager = manager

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

    def limited(fn, seconds: float):
        """Run fn in its own thread so this request can stop waiting. Returns ("done", result), ("error", exception)
        or ("timeout", None). A thread stuck in a GPU call cannot be killed, which is why a timeout ends in a restart."""
        outcome: dict = {}

        def run() -> None:
            try:
                outcome["value"] = fn()
            except BaseException as exc:                 # handed back to the request
                outcome["error"] = exc

        thread = threading.Thread(target=run, name="gpu-call", daemon=True)
        thread.start()
        thread.join(seconds or None)
        if thread.is_alive():
            return "timeout", None
        return ("error", outcome["error"]) if "error" in outcome else ("done", outcome["value"])

    def abandon(reason: str) -> JSONResponse:
        """Give up on a stuck GPU call: answer 504, then exit so Docker's restart policy starts a clean process."""
        stuck.set()
        log.error("%s: abandoning it and restarting the worker", reason)
        threading.Timer(restart_delay, exit_fn, args=(1,)).start()
        return JSONResponse({"detail": f"{reason}, so it was abandoned and the worker is restarting. "
                                       "Retry the job in a minute."}, status_code=504)

    def describe(exc: BaseException) -> str:
        message = f"{type(exc).__name__}: {exc}"
        if "out of memory" in message.lower():
            try:
                import torch
                torch.cuda.empty_cache()                 # give back what the failed call held
            except Exception:
                pass
            return ("The GPU ran out of memory. Retry in a moment, or use shorter text. " + message)[:500]
        return message[:500]

    @app.get("/health")
    def health():
        if stuck.is_set():
            return JSONResponse({"status": "restarting", "loaded": None}, status_code=503)
        return {"status": "ok", "loaded": manager.loaded_kind, "models": manager.loaded_models}

    @app.get("/v1/info", dependencies=[Depends(require_token)])
    def info():
        return {"kinds": manager.kinds, "transcribe": manager.transcriber is not None, "presets": manager.presets, "languages": manager.languages,
                "loaded": manager.loaded_kind, "models": manager.loaded_models, "vram": manager.vram(),
                "max_chunk_chars": max_chars}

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

        with gpu:
            if stuck.is_set():
                raise HTTPException(503, "The worker is restarting after a stuck job. Try again shortly.")
            try:
                state, value = limited(lambda: manager.engine_for(kind), load_limit)   # may load, or swap a model
                if state == "timeout":
                    return abandon(f"Loading the model took longer than {load_limit:g} s")
                if state == "error":
                    raise value
                engine = value
                state, value = limited(lambda: engine.synthesize(request, [text], lambda done, total: None), synth_limit)
                if state == "timeout":
                    return abandon(f"The synthesis took longer than {synth_limit:g} s")
                if state == "error":
                    raise value
                audio, rate = value
            except Exception as exc:
                log.exception("synthesis failed")
                return JSONResponse({"detail": describe(exc)}, status_code=500)
            finally:
                manager.touch(kind, clock())
            loaded = manager.loaded_kind
        buffer = io.BytesIO()
        sf.write(buffer, audio, rate, format="WAV", subtype="PCM_16")
        return Response(buffer.getvalue(), media_type="audio/wav", headers={"X-Loaded-Kind": loaded or ""})

    @app.post("/v1/transcribe", dependencies=[Depends(require_token)])
    def transcribe(ref_audio: UploadFile = File(...)):
        """The words spoken in a clip. Whisper is loaded for this request only and freed again afterwards (even when
        it fails), so it never sits in GPU memory next to the speech model."""
        if manager.transcriber is None:
            raise HTTPException(501, "This worker has no transcriber configured.")
        data = ref_audio.file.read(MAX_REF_BYTES + 1)
        if len(data) > MAX_REF_BYTES:
            raise HTTPException(413, "The audio is too large.")
        try:
            sf.info(io.BytesIO(data))
        except Exception:
            raise HTTPException(422, "Could not read the audio.")
        path = ref_path(data)
        with gpu:
            if stuck.is_set():
                raise HTTPException(503, "The worker is restarting after a stuck job. Try again shortly.")
            try:
                state, value = limited(manager.transcriber_for, load_limit)      # loads Whisper if it is not there
                if state == "timeout":
                    return abandon(f"Loading the transcription model took longer than {load_limit:g} s")
                if state == "error":
                    raise value
                transcriber = value
                state, value = limited(lambda: transcriber.transcribe(path), transcribe_limit)
                if state == "timeout":
                    return abandon(f"The transcription took longer than {transcribe_limit:g} s")
                if state == "error":
                    raise value
                text, language = value
            except Exception as exc:
                log.exception("transcription failed")
                return JSONResponse({"detail": describe(exc)}, status_code=500)
            finally:
                manager.touch(TRANSCRIBE, clock())
        return {"text": text, "language": language}

    return app
