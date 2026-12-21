"""Makes sure no job stays unfinished forever. It runs on its own thread, so it still works if the consumer is stuck.

- A job that has waited too long for the GPU is failed (the GPU server may be off for good).
- A job that has been running too long is failed (something under it is stuck). If the consumer is still working on
  it, the consumer notices on its next chunk and stops.
Failing is always safe: the person sees the reason and can retry the job.
"""
from __future__ import annotations

import logging
from pathlib import Path
from datetime import datetime, timedelta, timezone

from .config import Settings
from .db import Store

log = logging.getLogger("watchdog")

TRANSCRIPTION_MAX_SECONDS = 600


def _human(seconds: float) -> str:
    if seconds >= 5400:
        return f"{seconds / 3600:g} hours"
    if seconds >= 90:
        return f"{round(seconds / 60):g} minutes"
    return f"{seconds:g} seconds"


def reap(store: Store, settings: Settings, now: datetime | None = None) -> int:
    now = now or datetime.now(timezone.utc)
    failed = 0
    if settings.job_max_wait_seconds > 0:
        cutoff = (now - timedelta(seconds=settings.job_max_wait_seconds)).isoformat(timespec="seconds")
        for job in store.stale_waiting(cutoff):
            store.fail(job["id"], f"It waited more than {_human(settings.job_max_wait_seconds)} for the GPU and was "
                                  "stopped. Retry it when the GPU is back.")
            log.warning("job %s waited too long for the GPU: failed", job["id"])
            failed += 1
    if settings.job_max_run_seconds > 0:
        cutoff = (now - timedelta(seconds=settings.job_max_run_seconds)).isoformat(timespec="seconds")
        for job in store.stale_running(cutoff):
            store.fail(job["id"], f"It ran for more than {_human(settings.job_max_run_seconds)} and was stopped. "
                                  "Retry it.")
            log.warning("job %s ran too long: failed", job["id"])
            failed += 1
    # Suggested transcripts are only useful for a few minutes: fail the ones nobody served, drop old finished ones.
    stale = (now - timedelta(seconds=TRANSCRIPTION_MAX_SECONDS)).isoformat(timespec="microseconds")
    for row in store.stale_transcriptions("queued", stale) + store.stale_transcriptions("running", stale):
        store.fail_transcription(row["id"], "It waited too long for the GPU. Type the words instead.")
        if row["audio_path"]:
            Path(row["audio_path"]).unlink(missing_ok=True)
        failed += 1
    for row in store.purge_transcriptions((now - timedelta(hours=1)).isoformat(timespec="microseconds")):
        if row["audio_path"]:
            Path(row["audio_path"]).unlink(missing_ok=True)
    return failed
