"""Removing trashed jobs for good: their audio first leaves the database, then the disk."""
from __future__ import annotations

import shutil

from .config import Settings
from .db import Store


def purge(store: Store, settings: Settings, job_ids: list[str]) -> int:
    removed = 0
    for job_id in job_ids:
        if store.delete_job(job_id):          # skips a job restored in the meantime
            shutil.rmtree(settings.data_dir / "jobs" / job_id, ignore_errors=True)
            removed += 1
    return removed
