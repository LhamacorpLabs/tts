"""Reads job messages from SMQ and runs them on the GPU, one at a time.

A message carries only {"jobId": ...}. Everything else lives in the database, which makes redelivery harmless
(a finished or cancelled job is simply skipped) and makes cancelling possible even though SMQ cannot delete a
queued message by id.
"""
from __future__ import annotations

import json
import logging
import threading
import time
import uuid
from pathlib import Path

import numpy as np
import soundfile as sf

from . import peaks
from .config import Settings
from .db import Store
from .remote import MusicClient, MusicRequest, RemoteManager, SpeechRequest, WorkerError, WorkerUnavailable
from .smq import SmqClient, SmqError
from .text import split_text

log = logging.getLogger("consumer")


class Cancelled(Exception):
    pass


class Consumer:
    def __init__(self, settings: Settings, store: Store, smq: SmqClient, manager: RemoteManager,
                 process_id: str | None = None, worker_name: str | None = None, music: MusicClient | None = None):
        """One consumer per GPU worker. process_id is shared by every consumer of this process: it keeps them from
        taking over each other's running job when SMQ redelivers a message (see Store.claim)."""
        self.settings = settings
        self.store = store
        self.smq = smq
        self.manager = manager
        self.music = music               # the music worker on the same card, if it has one
        self._music_first = False        # which queue to look at first, so that neither waits for the other
        self.process_id = process_id or uuid.uuid4().hex
        self.worker_name = worker_name   # recorded on each job it runs, for the analytics page
        self.instance_id = f"{self.process_id}:{uuid.uuid4().hex}"
        self._wake = threading.Event()

    # --- loop -----------------------------------------------------------------------------------------------

    def run_once(self) -> bool:
        """Handle at most one message. Returns True if a message was received.

        Speech and music have a queue each. Both are served here, by one thread, so one card never does both at once."""
        sources = [(self.settings.queue, self.manager)]
        if self.settings.music_enabled and self.music is not None:
            sources.append((self.settings.music_queue, self.music))
        if self._music_first:
            sources.reverse()
        for queue, worker in sources:
            if not worker.available():
                continue  # the server is off or unreachable: jobs simply wait in the queue
            messages = self.smq.receive(queue, 1, self.settings.visibility_seconds)
            if messages:
                self._music_first = queue == self.settings.queue
                self._handle(queue, messages[0])
                return True
        return False

    def sweep(self) -> int:
        """Send the message again for jobs stuck in 'queued', e.g. because the API died between saving a job and
        sending its message. A duplicate is harmless: whichever message arrives second finds the job already
        claimed or finished and is skipped."""
        if self.settings.sweep_after_seconds <= 0:
            return 0
        sent = 0
        for job in self.store.stale_queued(self.settings.sweep_after_seconds):
            try:
                queue = self.settings.music_queue if job["kind"] == "music" else self.settings.queue
                self.smq.send(queue, json.dumps({"jobId": job["id"]}))
            except SmqError as exc:
                log.warning("sweeper could not re-send job %s: %s", job["id"], exc)
                break
            self.store.mark_requeued(job["id"])
            log.info("re-sent stuck job %s", job["id"])
            sent += 1
        return sent

    def wake(self) -> None:
        """Poll now instead of waiting out the idle delay. The API calls this right after it queues a job."""
        self._wake.set()

    def run_forever(self, stop: threading.Event) -> None:
        """Polls fast while there is work. Each empty poll makes the wait 1.5 times longer, up to
        poll_max_interval; a message, or wake(), brings it back to poll_interval. Errors back off up to 60 s."""
        fast, slow = self.settings.poll_interval, max(self.settings.poll_interval, self.settings.poll_max_interval)
        idle = fast
        next_sweep = 0.0
        while not stop.is_set():
            try:
                if time.monotonic() >= next_sweep:
                    next_sweep = time.monotonic() + max(30.0, self.settings.sweep_after_seconds / 4)
                    self.sweep()
                if self.run_once():
                    idle = fast
                    continue                       # a backlog drains without waiting
                wait, idle = idle, min(idle * 1.5, slow)
            except Exception:
                log.exception("consumer loop error")
                idle = min(max(idle, fast) * 2, 60.0)
                wait = idle
            if self._wake.wait(wait):
                self._wake.clear()
                idle = fast

    # --- one message ----------------------------------------------------------------------------------------

    def _handle(self, queue: str, message: dict) -> None:
        receipt = message["receiptHandle"]
        try:
            try:
                body = json.loads(message["body"])
                if "transcriptionId" in body:
                    self._transcribe(body["transcriptionId"])
                    return
                job_id = body["jobId"]
            except (ValueError, KeyError, TypeError):
                log.warning("dropping malformed message %s", message.get("id"))
                return
            if message.get("receiveCount", 1) > self.settings.max_attempts:
                self.store.fail(job_id, f"Gave up after {self.settings.max_attempts} attempts")
                return
            job = self.store.claim(job_id, self.instance_id, self.process_id, self.worker_name)
            if job is None:
                return  # cancelled, already finished, or unknown
            self._run(job, queue, receipt)
        finally:
            self._delete(queue, receipt)

    def _run(self, job: dict, queue: str, receipt: str) -> None:
        """Runs the job. Whatever goes wrong (worker error, timeout, out of memory, worker unreachable), the job ends
        as failed with the reason, so the person can retry it. Nothing is retried behind their back."""
        job_id = job["id"]
        try:
            if job["kind"] == "music":
                self._run_music(job, queue, receipt)
                return
            self._free_for_speech()
            script = json.loads(job["script"]) if job["kind"] == "conversation" else None
            if script:
                parts = [(self._request_for({**line, "language": job["language"]}),
                          split_text(line["text"], self.settings.chunk_chars)) for line in script["lines"]]
            else:
                parts = [(self._request_for(job), split_text(job["text"], self.settings.chunk_chars))]
            total = sum(len(chunks) for _, chunks in parts)
            if not total:
                raise ValueError("Nothing to say")
            self.store.set_progress(job_id, 0, total)

            def progress(done: int) -> None:
                self.store.set_progress(job_id, done, total)
                current = self.store.get_job(job_id)
                if current is None or current["state"] != "running":
                    raise Cancelled()
                self._extend(queue, receipt)

            audio, rate, spans = self._speak(parts, script["gap"] if script else 0.0, progress,
                                             lambda: self._extend(queue, receipt))
            if script:
                for line, span in zip(script["lines"], spans):
                    line["span"] = span
                self.store.set_script(job_id, json.dumps(script))
            path = self.settings.data_dir / "jobs" / job_id / "raw.wav"
            path.parent.mkdir(parents=True, exist_ok=True)
            sf.write(path, audio, rate, subtype="PCM_16")
            self.store.finish(job_id, str(path), len(audio) / rate, peaks.dumps(peaks.compute_peaks(audio)),
                              size_bytes=path.stat().st_size)
        except Cancelled:
            log.info("job %s cancelled while running", job_id)
        except (WorkerUnavailable, WorkerError) as exc:
            log.error("job %s failed in the worker: %s", job_id, exc)
            self.store.fail(job_id, str(exc)[:500])
        except Exception as exc:
            log.exception("job %s failed", job_id)
            self.store.fail(job_id, f"{type(exc).__name__}: {exc}"[:500])

    def _run_music(self, job: dict, queue: str, receipt: str) -> None:
        """One song, made by one long request. A cancel cannot interrupt it; the result is then thrown away."""
        if self.music is None:
            raise LookupError("This GPU worker has no music worker")
        job_id = job["id"]
        self.store.set_progress(job_id, 0, 1)
        try:  # keep the message hidden for as long as the song may take
            self.smq.change_visibility(queue, receipt, int(max(self.settings.visibility_seconds,
                                                              self.settings.music_timeout + 60)))
        except SmqError as exc:
            log.warning("could not extend visibility: %s", exc)
        self.manager.unload()
        params = json.loads(job["params"])
        audio, rate = self.music.generate(MusicRequest(style=job["instruct"], lyrics=job["text"], **params))
        current = self.store.get_job(job_id)
        if current is None or current["state"] != "running":
            raise Cancelled()
        self.store.set_progress(job_id, 1, 1)
        path = self.settings.data_dir / "jobs" / job_id / "raw.wav"
        path.parent.mkdir(parents=True, exist_ok=True)
        sf.write(path, audio, rate, subtype="PCM_16")
        self.store.finish(job_id, str(path), len(audio) / rate, peaks.dumps(peaks.compute_peaks(audio.mean(axis=1))),
                          size_bytes=path.stat().st_size)

    def _free_for_speech(self) -> None:
        if self.music is not None and self.settings.music_enabled:
            self.music.unload()

    def _speak(self, parts: list[tuple[SpeechRequest, list[str]]], gap: float, progress, keep_alive):
        """Speaks every part and joins them in script order, `gap` seconds apart. Returns the audio, its rate and where
        each part sits in it (as fractions).

        Preset and cloned voices are different models, which may not fit on the GPU together. So all lines of one kind
        are made first, then all of the other, and the model is swapped at most once."""
        first_seen = list(dict.fromkeys(request.kind for request, _ in parts))
        order = sorted(range(len(parts)), key=lambda i: (first_seen.index(parts[i][0].kind), i))
        spoken: dict[int, tuple[np.ndarray, int]] = {}
        done = 0
        for index in order:
            request, chunks = parts[index]
            engine = self.manager.engine_for(request.kind)  # may take a while: it can swap models
            keep_alive()
            spoken[index] = engine.synthesize(request, chunks, lambda n, _total, base=done: progress(base + n))
            done += len(chunks)

        rate = spoken[0][1]
        pieces: list[np.ndarray] = []
        bounds: list[tuple[int, int]] = []
        length = 0
        for index in range(len(parts)):
            audio, own_rate = spoken[index]
            if own_rate != rate:  # the two models answering at different rates: bring this one to the first's
                audio = np.interp(np.arange(int(len(audio) * rate / own_rate)) * own_rate / rate,
                                  np.arange(len(audio)), audio).astype(np.float32)
            if pieces:
                pieces.append(np.zeros(int(rate * gap), dtype=np.float32))
                length += len(pieces[-1])
            pieces.append(audio)
            bounds.append((length, length + len(audio)))
            length += len(audio)
        whole = np.concatenate(pieces)
        spans = [[round(a / len(whole), 4), round(b / len(whole), 4)] for a, b in bounds] if len(whole) else []
        return whole, rate, spans

    def _transcribe(self, row_id: str) -> None:
        """A suggested transcript for a clip someone is cloning. It waits in the same queue as the jobs and runs on the
        same GPU, one at a time with them. The clip is deleted afterwards; the person sees the text or the reason."""
        row = self.store.claim_transcription(row_id, self.instance_id)
        if row is None:
            return  # already handled (a duplicate message) or unknown
        path = Path(row["audio_path"])
        try:
            self._free_for_speech()
            self.store.finish_transcription(row_id, self.manager.transcribe(path.read_bytes()))
        except (WorkerUnavailable, WorkerError) as exc:
            log.error("transcription %s failed in the worker: %s", row_id, exc)
            self.store.fail_transcription(row_id, str(exc)[:500])
        except Exception as exc:
            log.exception("transcription %s failed", row_id)
            self.store.fail_transcription(row_id, f"{type(exc).__name__}: {exc}"[:500])
        finally:
            path.unlink(missing_ok=True)

    def _request_for(self, job: dict) -> SpeechRequest:
        if job["kind"] == "preset":
            return SpeechRequest(kind="preset", language=job["language"], speaker=job["voice"],
                                 instruct=job["instruct"])
        voice = self.store.get_voice(job["voice"])
        if voice is None:
            raise LookupError("The voice no longer exists")
        return SpeechRequest(kind="clone", language=job["language"], ref_audio=voice["ref_path"],
                             ref_text=voice["ref_text"])

    # --- SMQ housekeeping -----------------------------------------------------------------------------------

    def _extend(self, queue: str, receipt: str) -> None:
        try:
            self.smq.change_visibility(queue, receipt, self.settings.visibility_seconds)
        except SmqError as exc:
            log.warning("could not extend visibility: %s", exc)

    def _delete(self, queue: str, receipt: str) -> None:
        try:
            self.smq.delete(queue, receipt)
        except SmqError as exc:
            # The message comes back after its visibility timeout; the job is final by then, so it is skipped.
            log.warning("could not delete message: %s", exc)
