"""The backend's view of the GPU worker. It plays the role the in-process model manager used to: the consumer asks
for an engine and calls synthesize(); here that means one HTTP request per chunk of text.

Failures are split in two so the consumer can react properly:
  WorkerUnavailable  the worker cannot be reached or is overloaded -> try the job again later
  WorkerError        the worker answered and refused or failed    -> the job fails, with the worker's message
"""
from __future__ import annotations

import io
import logging
import threading
import time
from dataclasses import asdict, dataclass, fields
from pathlib import Path
from typing import Callable

import httpx
import numpy as np
import soundfile as sf


log = logging.getLogger("remote")

Progress = Callable[[int, int], None]
GAP_SECONDS = 0.25


@dataclass(frozen=True)
class SpeechRequest:
    kind: str
    language: str
    speaker: str | None = None      # preset voices
    ref_audio: str | None = None    # cloned voices: path to the reference clip (on the backend)
    ref_text: str | None = None
    instruct: str | None = None


class WorkerUnavailable(Exception):
    pass


class WorkerError(Exception):
    pass


def _detail(res: httpx.Response) -> str:
    try:
        detail = res.json().get("detail")
        if isinstance(detail, str):
            return detail
        if detail:
            return "; ".join(str(d.get("msg", d)) if isinstance(d, dict) else str(d) for d in detail)
    except Exception:
        pass
    return f"{res.status_code} {res.reason_phrase}".strip()


class RemoteEngine:
    def __init__(self, manager: "RemoteManager"):
        self.manager = manager

    def synthesize(self, request: SpeechRequest, chunks: list[str], progress: Progress) -> tuple[np.ndarray, int]:
        ref = Path(request.ref_audio).read_bytes() if request.ref_audio else None
        parts: list[np.ndarray] = []
        rate = 24000
        for index, chunk in enumerate(chunks):
            audio, rate = self.manager.synthesize_chunk(request, chunk, ref)
            if parts:
                parts.append(np.zeros(int(rate * GAP_SECONDS), dtype=np.float32))
            parts.append(audio)
            progress(index + 1, len(chunks))
        return (np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32)), rate


class RemoteManager:
    def __init__(self, catalog: dict, url: str, token: str, *, http: httpx.Client | None = None,
                 timeout: float = 60.0, health_ttl: float = 5.0, clock=time.monotonic):
        self.kinds: list[str] = list(catalog["kinds"])
        self.presets: list[str] = list(catalog["presets"])
        self.languages: list[str] = list(catalog["languages"])
        self._owns_http = http is None
        self.http = http or httpx.Client(base_url=url.rstrip("/"))
        self.headers = {"Authorization": f"Bearer {token}"}
        self.transcribe_timeout = 120.0  # a cold Whisper load plus its own 60 s run limit, which the worker reports itself
        self.timeout = timeout          # the first request after an idle spell includes loading a model
        self.health_ttl, self.clock = health_ttl, clock
        self.loaded_kind: str | None = None    # best effort: the worker may have unloaded since
        self._up: bool | None = None
        self._checked = float("-inf")
        self._checking = threading.Lock()      # held while a background check is under way

    def close(self) -> None:
        if self._owns_http:
            self.http.close()

    # --- health ---------------------------------------------------------------------------------------------

    def refresh(self) -> bool:
        """Ask the worker if it is up and what it has loaded. Cached for health_ttl seconds."""
        now = self.clock()
        if self._up is not None and now - self._checked < self.health_ttl:
            return self._up
        try:
            res = self.http.get("/health", timeout=3.0)
            self._up = res.status_code == 200
            if self._up:
                self.loaded_kind = res.json().get("loaded")
        except (httpx.HTTPError, ValueError):
            self._up = False
        self._checked = self.clock()           # from the answer: a check that timed out is remembered just as long
        return self._up

    def available(self) -> bool:
        return self.refresh()

    def status(self) -> bool:
        """Like available(), for requests from people: they should not wait on a server that is switched off. An answer
        that is a little old is returned at once while a new check runs behind it. Only with no answer yet, or one older
        than twelve checks' worth (a minute by default), does the caller wait."""
        up, age = self._up, self.clock() - self._checked
        if up is None or age >= self.health_ttl * 12:
            return self.refresh()
        if age >= self.health_ttl and self._checking.acquire(blocking=False):
            threading.Thread(target=self._check_behind, name="health", daemon=True).start()
        return up

    def _check_behind(self) -> None:
        try:
            self.refresh()
        except Exception:                      # e.g. the worker was removed and its client closed meanwhile
            log.debug("health check failed", exc_info=True)
        finally:
            self._checking.release()

    def probe(self) -> dict:
        """One live check for the admin page: is the worker up, does it accept this token, and does it offer what the
        backend's catalog promises users? Never raises."""
        try:
            health = self.http.get("/health", timeout=3.0)
        except httpx.HTTPError as exc:
            return {"ok": False, "message": f"Cannot reach the worker ({type(exc).__name__})."}
        if health.status_code != 200:
            return {"ok": False, "message": f"The worker answered {health.status_code} on /health (is it restarting?)."}
        try:
            info = self.http.get("/v1/info", headers=self.headers, timeout=3.0)
        except httpx.HTTPError as exc:
            return {"ok": False, "message": f"Cannot reach the worker ({type(exc).__name__})."}
        if info.status_code in (401, 403):
            return {"ok": False, "message": "The worker rejected the token."}
        if info.status_code != 200:
            return {"ok": False, "message": f"The worker answered {info.status_code} on /v1/info."}
        try:
            offered = info.json()
        except ValueError:
            return {"ok": False, "message": "That does not look like a TTS GPU worker."}
        warnings = []
        for field, wanted in (("kinds", self.kinds), ("presets", self.presets), ("languages", self.languages)):
            missing = [item for item in wanted if item not in (offered.get(field) or [])]
            if missing:
                warnings.append(f"The worker does not offer these {field}: {', '.join(missing)}.")
        try:
            loaded = health.json().get("loaded")
        except ValueError:
            loaded = None
        return {"ok": True, "message": "Reachable, and the token is accepted.", "loaded": loaded, "warnings": warnings}

    # --- synthesis ------------------------------------------------------------------------------------------

    def unload(self) -> None:
        """Ask for the GPU back before the music worker uses it. A worker that is down is not holding it."""
        try:
            res = self.http.post("/v1/unload", headers=self.headers, timeout=self.timeout)
            if res.status_code == 200:
                self.loaded_kind = None
            else:
                log.warning("the GPU worker did not free the GPU (%s); update it", res.status_code)
        except httpx.HTTPError as exc:
            log.debug("could not ask the GPU worker to unload: %s", exc)

    def engine_for(self, kind: str) -> RemoteEngine:
        return RemoteEngine(self)

    def _check_response(self, res: httpx.Response) -> None:
        if res.status_code in (502, 503, 504):
            self._up = False
            raise WorkerUnavailable(_detail(res) if "detail" in res.text else f"The GPU worker is unavailable ({res.status_code}).")
        if res.status_code in (401, 403):
            raise WorkerError("The GPU worker rejected the backend's token (check the worker's token in the admin page).")
        if res.status_code != 200:
            raise WorkerError(_detail(res))
        self._up = True

    def synthesize_chunk(self, request: SpeechRequest, text: str, ref: bytes | None) -> tuple[np.ndarray, int]:
        data = {"kind": request.kind, "text": text, "language": request.language}
        for key, value in (("speaker", request.speaker), ("instruct", request.instruct), ("ref_text", request.ref_text)):
            if value:
                data[key] = value
        files = {"ref_audio": ("ref.wav", ref, "audio/wav")} if ref is not None else None
        try:
            res = self.http.post("/v1/synthesize", data=data, files=files, headers=self.headers, timeout=self.timeout)
        except httpx.HTTPError as exc:
            self._up = False
            raise WorkerUnavailable(f"The GPU worker is unreachable ({type(exc).__name__})") from exc
        self._check_response(res)
        self.loaded_kind = res.headers.get("x-loaded-kind") or None
        audio, rate = sf.read(io.BytesIO(res.content), dtype="float32", always_2d=True)
        return audio.mean(axis=1), rate

    def transcribe(self, audio: bytes) -> str:
        """The words spoken in a clip, from the worker's speech-to-text model (loaded for the call, freed after)."""
        try:
            res = self.http.post("/v1/transcribe", files={"ref_audio": ("ref.wav", audio, "audio/wav")},
                                 headers=self.headers, timeout=self.transcribe_timeout)
        except httpx.TimeoutException:
            raise WorkerError("The GPU worker did not answer the transcription in time.") from None
        except httpx.HTTPError as exc:
            self._up = False
            raise WorkerUnavailable(f"The GPU worker is unreachable ({type(exc).__name__})") from exc
        self._check_response(res)
        return str(res.json().get("text", "")).strip()


@dataclass(frozen=True)
class MusicRequest:
    style: str
    lyrics: str
    duration: float
    instrumental: bool
    seed: int
    model: str = "nf4"
    steps: int = 30
    guidance: float = 1.7

    @classmethod
    def from_job(cls, style: str, lyrics: str, params: dict) -> "MusicRequest":
        """Settings saved by an earlier engine (a retry of an old song) are dropped."""
        known = {f.name for f in fields(cls)}
        params = {k: v for k, v in params.items() if k in known}
        if params.get("model") not in ("nf4", "full"):
            params.pop("model", None)
        return cls(style=style, lyrics=lyrics, **params)


class MusicClient:
    """The music worker (MiniMax-Music3) that shares a card with a speech worker. It fails the same two ways."""

    def __init__(self, url: str, token: str, *, http: httpx.Client | None = None, timeout: float = 3600.0,
                 health_ttl: float = 5.0, clock=time.monotonic):
        self._owns_http = http is None
        self.http = http or httpx.Client(base_url=url.rstrip("/"))
        self.headers = {"Authorization": f"Bearer {token}"}
        self.timeout, self.health_ttl, self.clock = timeout, health_ttl, clock
        self._up = False
        self._checked = float("-inf")

    def close(self) -> None:
        if self._owns_http:
            self.http.close()

    def available(self) -> bool:
        if self.clock() - self._checked >= self.health_ttl:
            try:
                self._up = self.http.get("/health", timeout=3.0).status_code == 200
            except httpx.HTTPError:
                self._up = False
            self._checked = self.clock()
        return self._up

    def unload(self) -> None:
        """Ask for the GPU back. A worker that cannot be reached is not holding it, so that is not an error."""
        try:
            res = self.http.post("/v1/unload", headers=self.headers, timeout=self.timeout)
            if res.status_code != 200:
                log.warning("the music worker did not free the GPU (%s)", res.status_code)
        except httpx.HTTPError as exc:
            log.debug("could not ask the music worker to unload: %s", exc)

    def generate(self, request: MusicRequest) -> tuple[np.ndarray, int]:
        """Samples x channels, and the rate."""
        try:
            res = self.http.post("/v1/generate", json=asdict(request), headers=self.headers, timeout=self.timeout)
        except httpx.TimeoutException:
            raise WorkerError("The music worker did not finish the song in time.") from None
        except httpx.HTTPError as exc:
            self._up = False
            raise WorkerUnavailable(f"The music worker is unreachable ({type(exc).__name__})") from exc
        if res.status_code in (401, 403):
            raise WorkerError("The music worker rejected the token (it must be the same as the GPU worker's).")
        if res.status_code != 200:
            raise WorkerError(_detail(res))
        return sf.read(io.BytesIO(res.content), dtype="float32", always_2d=True)

    def probe(self) -> dict:
        """One live check for the admin page. Never raises."""
        try:
            health = self.http.get("/health", timeout=3.0)
            if health.status_code == 503 and "downloading" in health.text:
                return {"ok": False, "message": "The music worker is still downloading its models."}
            if health.status_code != 200:
                return {"ok": False, "message": f"The music worker answered {health.status_code} on /health."}
            info = self.http.get("/v1/info", headers=self.headers, timeout=3.0)
            if info.status_code in (401, 403):
                return {"ok": False, "message": "The music worker rejected the token."}
            if info.status_code != 200 or info.json().get("service") != "music":
                return {"ok": False, "message": "That does not look like a TTS music worker."}
        except httpx.HTTPError as exc:
            return {"ok": False, "message": f"Cannot reach the music worker ({type(exc).__name__})."}
        except ValueError:
            return {"ok": False, "message": "That does not look like a TTS music worker."}
        return {"ok": True, "message": "The music worker is reachable, and the token is accepted."}
