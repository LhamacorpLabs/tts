"""Music worker: a thin HTTP service around MiniMax-Music3. Like the speech worker it keeps no state worth saving: the
backend sends one request and gets a WAV back.

    GET  /health        no auth; {"status": "ok", "loaded": "nf4" | "full" | null}; 503 while the models download
    GET  /v1/info       token; the models offered
    POST /v1/generate   token; JSON -> audio/wav (44.1 kHz stereo)
    POST /v1/unload     token; frees the GPU, so the speech worker can use it
"""
from __future__ import annotations

import hmac
import io
import logging
import os
import threading
import time
from contextlib import asynccontextmanager

import numpy as np
import soundfile as sf
from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field

from .engine import MODELS, Engine, FakeEngine, MiniMaxEngine, MusicRequest

log = logging.getLogger("music")


class Generate(BaseModel):
    style: str = Field(min_length=1, max_length=5000)
    lyrics: str = Field(default="", max_length=4096)
    duration: float = Field(default=60, ge=10, le=600)
    instrumental: bool = False
    seed: int = Field(default=1, ge=0, le=2**31 - 1)
    model: str = "nf4"
    steps: int = Field(default=30, ge=10, le=60)
    guidance: float = Field(default=1.7, ge=1, le=5)


def create_app(engine: Engine | None = None, *, token: str | None = None, idle_unload_seconds: float | None = None,
               timeout_seconds: float | None = None, clock=time.monotonic, start_unloader: bool = True,
               exit_fn=None, restart_delay: float = 1.0, retry_download: float = 30.0) -> FastAPI:
    if not logging.getLogger().handlers:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    token = token if token is not None else os.environ.get("WORKER_TOKEN", "")
    if not token:
        raise RuntimeError("Set WORKER_TOKEN: the secret the backend sends to use this worker.")
    engine = engine or (FakeEngine() if os.environ.get("MUSIC_FAKE") else MiniMaxEngine())
    idle = idle_unload_seconds if idle_unload_seconds is not None else float(os.environ.get("IDLE_UNLOAD_SECONDS", "300"))
    # Covers loading the model and making the song. 0 turns the limit off.
    limit = timeout_seconds if timeout_seconds is not None else float(os.environ.get("MUSIC_TIMEOUT_SECONDS", "3600"))
    exit_fn = exit_fn or os._exit
    gpu = threading.Lock()                       # one request at a time; others wait their turn
    stuck = threading.Event()
    stop = threading.Event()
    ready = threading.Event()                    # the models are downloaded
    used = [clock()]

    def unload_idle() -> bool:
        if not engine.loaded or idle <= 0 or clock() - used[0] < idle or not gpu.acquire(blocking=False):
            return False
        try:
            log.info("unloading after %.0fs idle", idle)
            engine.unload()
        finally:
            gpu.release()
        return True

    def unloader() -> None:
        while not stop.wait(min(10.0, max(idle / 4, 0.05))):
            unload_idle()

    def prepare() -> None:
        while not stop.is_set():
            try:
                log.info("checking the models (the first start downloads about 30 GB)")
                engine.prepare()
                ready.set()
                log.info("the models are ready")
                return
            except Exception:
                log.exception("could not download the models; trying again in %g s", retry_download)
                stop.wait(retry_download)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        threading.Thread(target=prepare, name="download", daemon=True).start()
        thread = None
        if start_unloader and idle > 0:
            thread = threading.Thread(target=unloader, name="unloader", daemon=True)
            thread.start()
        yield
        stop.set()
        if thread:
            thread.join(timeout=5)

    app = FastAPI(title="TTS music worker", lifespan=lifespan)
    app.state.engine, app.state.unload_idle = engine, unload_idle

    def require_token(authorization: str | None = Header(default=None)) -> None:
        supplied = (authorization or "").removeprefix("Bearer ").strip()
        if not hmac.compare_digest(supplied.encode(), token.encode()):
            raise HTTPException(401, "Bad or missing worker token", headers={"WWW-Authenticate": "Bearer"})

    @app.get("/health")
    def health():
        if stuck.is_set():
            return JSONResponse({"status": "restarting", "loaded": None}, status_code=503)
        if not ready.is_set():                   # the backend leaves songs waiting meanwhile
            return JSONResponse({"status": "downloading", "loaded": None}, status_code=503)
        return {"status": "ok", "loaded": engine.loaded}

    @app.get("/v1/info", dependencies=[Depends(require_token)])
    def info():
        return {"service": "music", "models": list(MODELS), "loaded": engine.loaded}

    @app.post("/v1/unload", dependencies=[Depends(require_token)])
    def unload():
        with gpu:
            was = engine.loaded
            engine.unload()
        return {"unloaded": [was] if was else []}

    @app.post("/v1/generate", dependencies=[Depends(require_token)])
    def generate(body: Generate):
        if body.model not in MODELS:
            raise HTTPException(422, f"Unknown model '{body.model}'. This worker serves: {', '.join(MODELS)}.")
        request = MusicRequest(**body.model_dump())
        if not ready.is_set():
            raise HTTPException(503, "The music models are still downloading. Try again later.")
        with gpu:
            if stuck.is_set():
                raise HTTPException(503, "The worker is restarting after a stuck job. Try again shortly.")
            outcome: dict = {}

            def run() -> None:
                try:
                    outcome["value"] = engine.generate(request)
                except BaseException as exc:                 # handed back to the request
                    outcome["error"] = exc

            thread = threading.Thread(target=run, name="gpu-call", daemon=True)
            thread.start()
            thread.join(limit or None)
            if thread.is_alive():
                # A thread stuck in a GPU call cannot be killed: exit, and Docker starts a clean process.
                stuck.set()
                log.error("the generation took longer than %g s: restarting the worker", limit)
                threading.Timer(restart_delay, exit_fn, args=(1,)).start()
                return JSONResponse({"detail": f"The generation took longer than {limit:g} s, so it was abandoned and "
                                               "the worker is restarting. Retry the job in a minute."}, status_code=504)
            used[0] = clock()
        if "error" in outcome:
            exc = outcome["error"]
            log.error("generation failed", exc_info=exc)
            message = f"{type(exc).__name__}: {exc}"
            if "out of memory" in message.lower():
                engine.unload()
                message = "The GPU ran out of memory. Retry in a moment, or make a shorter song. " + message
            return JSONResponse({"detail": message[:500]}, status_code=500)
        audio, rate = outcome["value"]
        if not np.isfinite(audio).all() or np.sqrt(np.mean(np.square(audio))) < 0.001:
            return JSONResponse({"detail": "The model produced silence or invalid audio. Try another seed."},
                                status_code=500)
        buffer = io.BytesIO()
        sf.write(buffer, audio, rate, format="WAV", subtype="PCM_16")
        return Response(buffer.getvalue(), media_type="audio/wav")

    return app
