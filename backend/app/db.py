"""SQLite store for voices and jobs. One short-lived connection per call, so request threads and the consumer
thread never share a connection."""
from __future__ import annotations

import json
import sqlite3
import uuid
from contextlib import closing
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import conversation

SCHEMA = """
CREATE TABLE IF NOT EXISTS voices (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  name TEXT NOT NULL,
  ref_text TEXT NOT NULL,
  ref_path TEXT NOT NULL,
  size_bytes INTEGER,                -- size of the file at ref_path
  consent_text TEXT NOT NULL,
  consent_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  peaks TEXT
);
CREATE INDEX IF NOT EXISTS voices_owner ON voices(owner_id);

-- Shared voices other people have added to their own list. A row only matters while the voice is still shared.
CREATE TABLE IF NOT EXISTS voice_adds (
  user_id TEXT NOT NULL,
  voice_id TEXT NOT NULL,
  added_at TEXT NOT NULL,
  PRIMARY KEY (user_id, voice_id)
);

-- The voices a user starred, keyed as the frontend's picker names them: "preset:<name>" or "clone:<id>".
CREATE TABLE IF NOT EXISTS voice_favorites (
  user_id TEXT NOT NULL,
  voice TEXT NOT NULL,
  PRIMARY KEY (user_id, voice)
);

CREATE TABLE IF NOT EXISTS jobs (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  voice TEXT NOT NULL,
  voice_label TEXT,
  text TEXT NOT NULL,
  language TEXT NOT NULL,
  instruct TEXT,
  state TEXT NOT NULL,
  error TEXT,
  claimed_by TEXT,
  worker_name TEXT,
  progress_done INTEGER NOT NULL DEFAULT 0,
  progress_total INTEGER NOT NULL DEFAULT 0,
  raw_path TEXT,
  size_bytes INTEGER,                -- size of the file at raw_path
  duration_seconds REAL,
  peaks TEXT,
  created_at TEXT NOT NULL,
  started_at TEXT,
  finished_at TEXT,
  queued_at TEXT,
  favorite INTEGER NOT NULL DEFAULT 0,
  deleted_at TEXT                    -- set: the job is in the Trash, and is removed for good once it has been there too long
);
CREATE INDEX IF NOT EXISTS jobs_owner ON jobs(owner_id, created_at);

-- A suggested transcript for a clip someone is about to clone. It rides the same queue as the jobs (so it waits its
-- turn for the GPU) but is kept apart from them: it is not history, not analytics and not quota.
CREATE TABLE IF NOT EXISTS transcriptions (
    id          TEXT PRIMARY KEY,
    owner_id    TEXT NOT NULL,
    state       TEXT NOT NULL DEFAULT 'queued',   -- queued | running | done | failed
    audio_path  TEXT,
    text        TEXT,
    error       TEXT,
    claimed_by  TEXT,
    created_at  TEXT NOT NULL,
    finished_at TEXT
);

CREATE TABLE IF NOT EXISTS gpu_workers (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  token TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS effect_presets (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  settings TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(owner_id, name)
);

CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,               -- the secret token in the public link
  job_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  pin_hash TEXT,                     -- NULL: anyone with the link can listen
  pin_plain TEXT,                    -- the PIN as typed, so its owner can look it up; NULL for links made before this existed
  audio_path TEXT,                   -- a rendered copy with effects; NULL: serve the job's raw audio
  size_bytes INTEGER,                -- size of the file at audio_path
  allow_download INTEGER NOT NULL DEFAULT 0,
  show_text INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT,                   -- NULL: until revoked
  created_at TEXT NOT NULL,
  opened INTEGER NOT NULL DEFAULT 0,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT
);
CREATE INDEX IF NOT EXISTS shares_job ON shares(job_id);
"""


# Which cloned voices each job spoke with, so counting a voice's uses reads an index instead of every job and script.
# Triggers keep it in step. It runs after the column migrations, and the two inserts at the end fill it for jobs made
# before it existed. A job's voices never change after it is created, so there is no trigger for updates.
JOB_VOICES = """
CREATE TABLE IF NOT EXISTS job_voices (
  voice_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  PRIMARY KEY (voice_id, job_id)          -- a conversation counts once per voice, however many lines it has
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS job_voices_job ON job_voices(job_id);

CREATE TRIGGER IF NOT EXISTS job_voices_add AFTER INSERT ON jobs BEGIN
  INSERT OR IGNORE INTO job_voices(voice_id, job_id) SELECT NEW.voice, NEW.id WHERE NEW.kind='clone';
  INSERT OR IGNORE INTO job_voices(voice_id, job_id)
    SELECT json_extract(l.value, '$.voice'), NEW.id FROM json_each(NEW.script, '$.lines') l
    WHERE NEW.kind='conversation' AND json_extract(l.value, '$.kind')='clone';
END;
CREATE TRIGGER IF NOT EXISTS job_voices_remove AFTER DELETE ON jobs BEGIN
  DELETE FROM job_voices WHERE job_id=OLD.id;
END;

INSERT OR IGNORE INTO job_voices(voice_id, job_id) SELECT voice, id FROM jobs WHERE kind='clone';
INSERT OR IGNORE INTO job_voices(voice_id, job_id)
  SELECT json_extract(l.value, '$.voice'), j.id FROM jobs j, json_each(j.script, '$.lines') l
  WHERE j.kind='conversation' AND json_extract(l.value, '$.kind')='clone';
"""


def now_iso() -> str:
    # Microseconds, so jobs created in the same second still sort in creation order. Rows written before this
    # change have second resolution; they sort correctly against these (string order puts "...:05+" before "...:05.").
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


def new_id() -> str:
    return uuid.uuid4().hex


# DELETE is SQLite's classic rollback journal and the one that is safe on a network share such as NFS. WAL is faster
# for many concurrent writers on a local disk, but SQLite documents that it does not work over a network filesystem.
JOURNAL_MODES = ("DELETE", "TRUNCATE", "PERSIST", "WAL")


class Store:
    def __init__(self, path: Path, journal_mode: str = "DELETE"):
        mode = journal_mode.strip().upper()
        if mode not in JOURNAL_MODES:
            raise ValueError(f"SQLITE_JOURNAL_MODE must be one of {', '.join(JOURNAL_MODES)}, not '{journal_mode}'.")
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        try:
            with closing(self._connect()) as conn, conn:
                conn.execute(f"PRAGMA journal_mode={mode}")
                conn.executescript(SCHEMA)
                for table, column, decl in (("jobs", "queued_at", "TEXT"), ("jobs", "peaks", "TEXT"), ("jobs", "worker_name", "TEXT"),
                                            ("jobs", "favorite", "INTEGER NOT NULL DEFAULT 0"), ("voices", "peaks", "TEXT"),
                                            ("shares", "pin_plain", "TEXT"), ("voices", "size_bytes", "INTEGER"),
                                            ("jobs", "size_bytes", "INTEGER"), ("shares", "size_bytes", "INTEGER"), ("jobs", "script", "TEXT"),
                                            ("voices", "visibility", "TEXT NOT NULL DEFAULT 'private'"), ("voices", "description", "TEXT"),
                                            ("voices", "language", "TEXT"), ("voices", "shared_at", "TEXT"),
                                            ("voices", "shared_by", "TEXT"), ("voices", "image_id", "TEXT"),
                                            ("jobs", "deleted_at", "TEXT"), ("jobs", "params", "TEXT"),
                                            ("gpu_workers", "music_url", "TEXT")):  # older databases
                    if column not in {r["name"] for r in conn.execute(f"PRAGMA table_info({table})")}:
                        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {decl}")
                conn.executescript(JOB_VOICES)
        except sqlite3.OperationalError as exc:
            raise RuntimeError(
                f"Cannot use the database at {self.path}: {exc}. Check that the folder is writable by the container's "
                "user (an NFS export with root_squash refuses root) and that no other process has the file open. On a "
                "network share, file locking must work (NFSv4, or NFSv3 with the lock daemon) and the service must run "
                "as a single replica.") from exc

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=30)
        conn.row_factory = sqlite3.Row
        return conn

    def _one(self, sql: str, args: tuple = ()) -> dict | None:
        with closing(self._connect()) as conn:
            row = conn.execute(sql, args).fetchone()
        return dict(row) if row else None

    def _all(self, sql: str, args: tuple = ()) -> list[dict]:
        with closing(self._connect()) as conn:
            return [dict(r) for r in conn.execute(sql, args).fetchall()]

    def _exec(self, sql: str, args: tuple = ()) -> int:
        with closing(self._connect()) as conn, conn:
            return conn.execute(sql, args).rowcount

    # --- voices ---------------------------------------------------------------------------------------------

    def add_voice(self, *, voice_id: str, owner_id: str, owner_name: str, name: str, ref_text: str, ref_path: str,
                  consent_text: str, peaks: str | None = None, size_bytes: int | None = None) -> dict:
        now = now_iso()
        self._exec(
            "INSERT INTO voices(id, owner_id, owner_name, name, ref_text, ref_path, consent_text, consent_at, created_at, peaks, size_bytes)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (voice_id, owner_id, owner_name, name, ref_text, ref_path, consent_text, now, now, peaks, size_bytes))
        return self.get_voice(voice_id)  # type: ignore[return-value]

    def get_voice(self, voice_id: str) -> dict | None:
        return self._one("SELECT * FROM voices WHERE id=?", (voice_id,))

    def list_voices(self, owner_id: str) -> list[dict]:
        return self._all("SELECT * FROM voices WHERE owner_id=? ORDER BY created_at DESC", (owner_id,))

    def rename_voice(self, voice_id: str, name: str) -> dict | None:
        """Rename a voice and the label of every job that used it, in one transaction."""
        with closing(self._connect()) as conn, conn:
            conn.execute("UPDATE voices SET name=? WHERE id=?", (name, voice_id))
            conn.execute("UPDATE jobs SET voice_label=? WHERE kind='clone' AND voice=?", (name, voice_id))
            rows = conn.execute("SELECT id, script FROM jobs WHERE kind='conversation' AND instr(script, ?) > 0", (voice_id,)).fetchall()
            for row in rows:
                script = json.loads(row["script"])
                for line in script["lines"]:
                    if line["kind"] == "clone" and line["voice"] == voice_id:
                        line["label"] = name
                conn.execute("UPDATE jobs SET script=?, voice_label=?, text=? WHERE id=?",
                             (json.dumps(script), conversation.label(script["lines"]), conversation.transcript(script["lines"]), row["id"]))
        return self.get_voice(voice_id)

    def set_voice_image(self, voice_id: str, image_id: str | None) -> dict | None:
        self._exec("UPDATE voices SET image_id=? WHERE id=?", (image_id, voice_id))
        return self.get_voice(voice_id)

    def delete_voice(self, voice_id: str) -> None:
        self._exec("DELETE FROM voices WHERE id=?", (voice_id,))
        self._exec("DELETE FROM voice_adds WHERE voice_id=?", (voice_id,))
        self._exec("DELETE FROM voice_favorites WHERE voice=?", (f"clone:{voice_id}",))

    def list_favorite_voices(self, user_id: str) -> list[str]:
        return [r["voice"] for r in self._all("SELECT voice FROM voice_favorites WHERE user_id=? ORDER BY voice", (user_id,))]

    def set_favorite_voice(self, user_id: str, voice: str, favorite: bool) -> None:
        sql = ("INSERT OR IGNORE INTO voice_favorites(user_id, voice) VALUES (?,?)" if favorite
               else "DELETE FROM voice_favorites WHERE user_id=? AND voice=?")
        self._exec(sql, (user_id, voice))

    # --- the shared voice library ---------------------------------------------------------------------------

    def share_voice(self, voice_id: str, *, description: str, language: str, visibility: str, shared_by: str) -> dict | None:
        self._exec("UPDATE voices SET visibility=?, description=?, language=?, shared_at=?, shared_by=? WHERE id=?",
                   (visibility, description, language, now_iso(), shared_by, voice_id))
        return self.get_voice(voice_id)

    def unshare_voice(self, voice_id: str) -> dict | None:
        """Make a voice private again. Everyone who had added it loses it; what they already generated stays theirs."""
        self._exec("UPDATE voices SET visibility='private', shared_at=NULL WHERE id=?", (voice_id,))
        self._exec("DELETE FROM voice_adds WHERE voice_id=?", (voice_id,))
        return self.get_voice(voice_id)

    def list_public_voices(self) -> list[dict]:
        return self._all("SELECT * FROM voices WHERE visibility='public' ORDER BY shared_at DESC")

    def add_to_library(self, user_id: str, voice_id: str) -> None:
        self._exec("INSERT OR IGNORE INTO voice_adds(user_id, voice_id, added_at) VALUES (?,?,?)", (user_id, voice_id, now_iso()))

    def remove_from_library(self, user_id: str, voice_id: str) -> None:
        self._exec("DELETE FROM voice_adds WHERE user_id=? AND voice_id=?", (user_id, voice_id))

    def has_added(self, user_id: str, voice_id: str) -> bool:
        return self._one("SELECT 1 AS x FROM voice_adds WHERE user_id=? AND voice_id=?", (user_id, voice_id)) is not None

    def added_ids(self, user_id: str) -> set[str]:
        return {r["voice_id"] for r in self._all("SELECT voice_id FROM voice_adds WHERE user_id=?", (user_id,))}

    def list_added_voices(self, user_id: str) -> list[dict]:
        return self._all("SELECT v.* FROM voices v JOIN voice_adds a ON a.voice_id=v.id WHERE a.user_id=? AND v.visibility!='private'"
                         " ORDER BY a.added_at DESC", (user_id,))

    def voice_uses(self, voice_ids: list[str]) -> dict[str, int]:
        """Generations made with each voice, by anyone including its owner."""
        if not voice_ids:
            return {}
        marks = ",".join("?" * len(voice_ids))
        rows = self._all(f"SELECT u.voice_id AS id, COUNT(*) AS n FROM job_voices u JOIN jobs j ON j.id=u.job_id"
                         f" WHERE u.voice_id IN ({marks}) AND j.deleted_at IS NULL GROUP BY u.voice_id", tuple(voice_ids))
        return {r["id"]: r["n"] for r in rows}

    # --- jobs -----------------------------------------------------------------------------------------------

    def create_job(self, *, owner_id: str, owner_name: str, kind: str, voice: str, voice_label: str, text: str,
                   language: str, instruct: str | None, script: str | None = None, params: str | None = None) -> dict:
        job_id, now = new_id(), now_iso()
        self._exec(
            "INSERT INTO jobs(id, owner_id, owner_name, kind, voice, voice_label, text, language, instruct, script, params, state, created_at, queued_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?,'queued',?,?)",
            (job_id, owner_id, owner_name, kind, voice, voice_label, text, language, instruct, script, params, now, now))
        return self.get_job(job_id)  # type: ignore[return-value]

    def create_finished_job(self, *, owner_id: str, owner_name: str, kind: str, voice: str, voice_label: str, text: str, language: str,
                            instruct: str | None, raw_path: str, duration: float, peaks: str | None, size_bytes: int, job_id: str,
                            script: str | None = None) -> dict:
        """A job that is done from the start: a copy of another clip's audio with effects baked in. It never waits for a GPU."""
        now = now_iso()
        self._exec(
            "INSERT INTO jobs(id, owner_id, owner_name, kind, voice, voice_label, text, language, instruct, state, created_at, queued_at,"
            " started_at, finished_at, raw_path, duration_seconds, peaks, size_bytes, script)"
            " VALUES (?,?,?,?,?,?,?,?,?,'done',?,?,?,?,?,?,?,?,?)",
            (job_id, owner_id, owner_name, kind, voice, voice_label, text, language, instruct, now, now, now, now, raw_path, duration, peaks,
             size_bytes, script))
        return self.get_job(job_id)  # type: ignore[return-value]

    def get_job(self, job_id: str) -> dict | None:
        return self._one("SELECT * FROM jobs WHERE id=?", (job_id,))

    @staticmethod
    def _job_filter(owner_id: str | None, favorites_only: bool, state: str, q: str,
                    kind: str = "all") -> tuple[str, list]:
        where, args = ["deleted_at IS NOT NULL" if state == "trash" else "deleted_at IS NULL"], []
        if kind == "music":
            where.append("kind='music'")
        elif kind == "speech":
            where.append("kind!='music'")
        if state == "active":
            where.append("state IN ('queued','running')")
        elif state == "done":
            where.append("state='done'")
        if q.strip():
            like = "%" + q.strip().lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            where.append("(LOWER(text) LIKE ? ESCAPE '\\' OR LOWER(voice_label) LIKE ? ESCAPE '\\')"); args += [like, like]
        if owner_id is not None:
            where.append("owner_id=?"); args.append(owner_id)
        if favorites_only:
            where.append("favorite=1")
        return f" WHERE {' AND '.join(where)}", args

    def list_jobs(self, owner_id: str | None, limit: int, offset: int, favorites_only: bool = False,
                  state: str = "all", q: str = "", kind: str = "all") -> list[dict]:
        clause, args = self._job_filter(owner_id, favorites_only, state, q, kind)
        newest = "deleted_at" if state == "trash" else "created_at"
        return self._all(f"SELECT * FROM jobs{clause} ORDER BY {newest} DESC, id DESC LIMIT ? OFFSET ?", (*args, limit, offset))

    def count_jobs(self, owner_id: str | None, favorites_only: bool = False, state: str = "all", q: str = "",
                   kind: str = "all") -> int:
        clause, args = self._job_filter(owner_id, favorites_only, state, q, kind)
        row = self._one(f"SELECT COUNT(*) AS n FROM jobs{clause}", tuple(args))
        return row["n"] if row else 0

    def set_favorite(self, job_id: str, favorite: bool) -> None:
        self._exec("UPDATE jobs SET favorite=? WHERE id=?", (1 if favorite else 0, job_id))

    def count_active(self, owner_id: str) -> int:
        row = self._one("SELECT COUNT(*) AS n FROM jobs WHERE owner_id=? AND state IN ('queued','running')", (owner_id,))
        return row["n"] if row else 0

    def stale_queued(self, older_than_seconds: float, limit: int = 50) -> list[dict]:
        """Jobs still 'queued' whose queue message was sent (or last re-sent) longer ago than this."""
        cutoff = (datetime.now(timezone.utc) - timedelta(seconds=older_than_seconds)).isoformat(timespec="seconds")
        return self._all("SELECT id, kind FROM jobs WHERE state='queued' AND COALESCE(queued_at, created_at) < ?"
                         " ORDER BY created_at LIMIT ?", (cutoff, limit))

    def mark_requeued(self, job_id: str) -> None:
        self._exec("UPDATE jobs SET queued_at=? WHERE id=? AND state='queued'", (now_iso(), job_id))

    def stale_waiting(self, cutoff: str) -> list[dict]:
        return self._all("SELECT id FROM jobs WHERE state='queued' AND created_at < ?", (cutoff,))

    def stale_running(self, cutoff: str) -> list[dict]:
        return self._all("SELECT id, kind, started_at, progress_total FROM jobs WHERE state='running' AND started_at < ?", (cutoff,))

    def retry(self, job_id: str) -> bool:
        """Put a failed or cancelled job back in the queue, as if it had just been made."""
        now = now_iso()
        return self._exec(
            "UPDATE jobs SET state='queued', error=NULL, claimed_by=NULL, worker_name=NULL, progress_done=0, progress_total=0, raw_path=NULL,"
            " size_bytes=NULL, duration_seconds=NULL, peaks=NULL, started_at=NULL, finished_at=NULL, created_at=?, queued_at=?"
            " WHERE id=? AND state IN ('failed','cancelled')", (now, now, job_id)) > 0

    # --- suggested transcripts ------------------------------------------------------------------------------

    def create_transcription(self, owner_id: str, audio_path: str) -> dict:
        row_id = new_id()
        self._exec("INSERT INTO transcriptions (id, owner_id, audio_path, created_at) VALUES (?,?,?,?)",
                   (row_id, owner_id, audio_path, now_iso()))
        return self.get_transcription(row_id)

    def get_transcription(self, row_id: str) -> dict | None:
        return self._one("SELECT * FROM transcriptions WHERE id=?", (row_id,))

    def count_pending_transcriptions(self, owner_id: str) -> int:
        return self._one("SELECT COUNT(*) AS n FROM transcriptions WHERE owner_id=? AND state IN ('queued','running')",
                         (owner_id,))["n"]

    def claim_transcription(self, row_id: str, instance_id: str) -> dict | None:
        changed = self._exec("UPDATE transcriptions SET state='running', claimed_by=? WHERE id=? AND state='queued'",
                             (instance_id, row_id))
        return self.get_transcription(row_id) if changed else None

    def finish_transcription(self, row_id: str, text: str) -> None:
        self._exec("UPDATE transcriptions SET state='done', text=?, finished_at=? WHERE id=? AND state='running'",
                   (text, now_iso(), row_id))

    def fail_transcription(self, row_id: str, error: str) -> None:
        self._exec("UPDATE transcriptions SET state='failed', error=?, finished_at=? WHERE id=? AND state IN ('queued','running')",
                   (error, now_iso(), row_id))

    def stale_transcriptions(self, state: str, cutoff: str) -> list[dict]:
        return self._all("SELECT * FROM transcriptions WHERE state=? AND created_at < ?", (state, cutoff))

    def purge_transcriptions(self, cutoff: str) -> list[dict]:
        """Delete finished suggestions older than cutoff; returns them so the caller can remove any audio left."""
        old = self._all("SELECT * FROM transcriptions WHERE state IN ('done','failed') AND created_at < ?", (cutoff,))
        self._exec("DELETE FROM transcriptions WHERE state IN ('done','failed') AND created_at < ?", (cutoff,))
        return old

    def claim(self, job_id: str, instance_id: str, process_id: str | None = None,
              worker_name: str | None = None) -> dict | None:
        """Take a queued job, or one left 'running' by a consumer that died. Returns None if it is not claimable.

        Several consumers (one per GPU worker) live in the same process, and their instance ids all start with
        process_id. A job running under one of them is never taken over by another: only a job left behind by an
        earlier process is."""
        own = f"{process_id}:%" if process_id else instance_id
        changed = self._exec(
            "UPDATE jobs SET state='running', claimed_by=?, worker_name=?, started_at=?, error=NULL, progress_done=0"
            " WHERE id=? AND (state='queued' OR (state='running' AND claimed_by IS NOT ? AND claimed_by NOT LIKE ?))",
            (instance_id, worker_name, now_iso(), job_id, instance_id, own))
        return self.get_job(job_id) if changed else None

    def fail_claimed_by(self, instance_id: str, error: str) -> int:
        """Fail the running job(s) a consumer holds, e.g. because its GPU worker was removed."""
        return self._exec("UPDATE jobs SET state='failed', error=?, finished_at=? WHERE claimed_by=? AND state='running'",
                          (error, now_iso(), instance_id))

    def running_on(self, instance_id: str) -> dict | None:
        return self._one("SELECT id, voice_label, started_at FROM jobs WHERE claimed_by=? AND state='running'",
                         (instance_id,))

    def set_script(self, job_id: str, script: str) -> None:
        self._exec("UPDATE jobs SET script=? WHERE id=?", (script, job_id))

    def set_progress(self, job_id: str, done: int, total: int) -> None:
        self._exec("UPDATE jobs SET progress_done=?, progress_total=? WHERE id=?", (done, total, job_id))

    def finish(self, job_id: str, raw_path: str, duration: float, peaks: str | None = None,
               size_bytes: int | None = None) -> bool:
        # Only a running job can finish, so a cancel that arrived meanwhile wins.
        return self._exec(
            "UPDATE jobs SET state='done', raw_path=?, size_bytes=?, duration_seconds=?, peaks=?, finished_at=?"
            " WHERE id=? AND state='running'", (raw_path, size_bytes, duration, peaks, now_iso(), job_id)) > 0

    def set_peaks(self, table: str, row_id: str, peaks: str) -> None:
        assert table in ("jobs", "voices")
        self._exec(f"UPDATE {table} SET peaks=? WHERE id=?", (peaks, row_id))

    def fail(self, job_id: str, error: str) -> None:
        self._exec("UPDATE jobs SET state='failed', error=?, finished_at=? WHERE id=? AND state IN ('queued','running')",
                   (error, now_iso(), job_id))

    def cancel(self, job_id: str) -> bool:
        return self._exec("UPDATE jobs SET state='cancelled', finished_at=? WHERE id=? AND state IN ('queued','running')",
                          (now_iso(), job_id)) > 0

    # --- trash ----------------------------------------------------------------------------------------------

    def trash_job(self, job_id: str) -> bool:
        """Move a finished job to the Trash. Its audio and links are kept, so it can be restored."""
        return self._exec("UPDATE jobs SET deleted_at=? WHERE id=? AND deleted_at IS NULL AND state NOT IN ('queued','running')",
                          (now_iso(), job_id)) > 0

    def restore_job(self, job_id: str) -> bool:
        return self._exec("UPDATE jobs SET deleted_at=NULL WHERE id=? AND deleted_at IS NOT NULL", (job_id,)) > 0

    def trashed_ids(self, owner_id: str | None = None, before: str | None = None) -> list[str]:
        """Jobs in the Trash: one owner's, and/or only those put there before `before`."""
        sql, args = "SELECT id FROM jobs WHERE deleted_at IS NOT NULL", []
        if owner_id is not None:
            sql += " AND owner_id=?"
            args.append(owner_id)
        if before is not None:
            sql += " AND deleted_at < ?"
            args.append(before)
        return [r["id"] for r in self._all(sql, tuple(args))]

    def delete_job(self, job_id: str) -> bool:
        """Remove a trashed job for good. False if it is not in the Trash (e.g. it was just restored)."""
        with closing(self._connect()) as conn, conn:
            if not conn.execute("DELETE FROM jobs WHERE id=? AND deleted_at IS NOT NULL", (job_id,)).rowcount:
                return False
            conn.execute("DELETE FROM shares WHERE job_id=?", (job_id,))
        return True

    # --- storage --------------------------------------------------------------------------------------------

    def storage_breakdown(self, owner_id: str) -> dict[str, int]:
        """Bytes of audio on disk that belong to this user, by kind: job audio, cloned-voice clips, share copies, and
        everything belonging to jobs in the Trash (it is still on disk, so it still counts)."""
        in_trash = "SELECT id FROM jobs WHERE owner_id=:o AND deleted_at IS NOT NULL"
        return self._one(  # type: ignore[return-value]
            "SELECT (SELECT COALESCE(SUM(size_bytes), 0) FROM jobs WHERE owner_id=:o AND deleted_at IS NULL) AS audio,"
            " (SELECT COALESCE(SUM(size_bytes), 0) FROM voices WHERE owner_id=:o) AS voices,"
            f" (SELECT COALESCE(SUM(size_bytes), 0) FROM shares WHERE owner_id=:o AND job_id NOT IN ({in_trash})) AS share_copies,"
            " (SELECT COALESCE(SUM(size_bytes), 0) FROM jobs WHERE owner_id=:o AND deleted_at IS NOT NULL)"
            f" + (SELECT COALESCE(SUM(size_bytes), 0) FROM shares WHERE owner_id=:o AND job_id IN ({in_trash})) AS trash",
            {"o": owner_id})  # type: ignore[arg-type]

    def storage_used(self, owner_id: str) -> int:
        return sum(self.storage_breakdown(owner_id).values())

    # --- statistics -----------------------------------------------------------------------------------------

    def stat_jobs(self, since: str, owner_id: str | None = None) -> list[dict]:
        """The columns the analytics page needs for every job created since `since`, without the text itself."""
        sql = ("SELECT owner_id, owner_name, kind, voice, voice_label, language, state, error, worker_name,"
               " LENGTH(text) AS chars, script, duration_seconds, created_at, queued_at, started_at, finished_at"
               " FROM jobs WHERE created_at >= ?")
        args: tuple = (since,)
        if owner_id is not None:
            sql, args = sql + " AND owner_id=?", (since, owner_id)
        return self._all(sql, args)

    def clone_counts(self) -> dict[str, int]:
        return {r["owner_id"]: r["n"] for r in self._all("SELECT owner_id, COUNT(*) AS n FROM voices GROUP BY owner_id")}

    # --- GPU workers ----------------------------------------------------------------------------------------

    def add_worker(self, name: str, url: str, token: str, enabled: bool = True, music_url: str | None = None) -> dict:
        worker_id = new_id()
        self._exec("INSERT INTO gpu_workers(id, name, url, token, enabled, created_at, music_url) VALUES (?,?,?,?,?,?,?)",
                   (worker_id, name, url, token, int(enabled), now_iso(), music_url or None))
        return self.get_worker(worker_id)  # type: ignore[return-value]

    def get_worker(self, worker_id: str) -> dict | None:
        return self._one("SELECT * FROM gpu_workers WHERE id=?", (worker_id,))

    def list_workers(self) -> list[dict]:
        return self._all("SELECT * FROM gpu_workers ORDER BY created_at, id")

    def update_worker(self, worker_id: str, **fields) -> dict | None:
        allowed = {"name", "url", "token", "enabled", "music_url"}
        assert fields.keys() <= allowed
        if fields:
            columns = ", ".join(f"{key}=?" for key in fields)
            self._exec(f"UPDATE gpu_workers SET {columns} WHERE id=?",
                       (*(int(v) if key == "enabled" else v for key, v in fields.items()), worker_id))
        return self.get_worker(worker_id)

    def delete_worker(self, worker_id: str) -> None:
        self._exec("DELETE FROM gpu_workers WHERE id=?", (worker_id,))

    # --- effect presets -------------------------------------------------------------------------------------

    def save_effect_preset(self, owner_id: str, name: str, settings_json: str) -> dict:
        """Create, or overwrite the owner's preset with the same name."""
        self._exec(
            "INSERT INTO effect_presets(id, owner_id, name, settings, created_at) VALUES (?,?,?,?,?)"
            " ON CONFLICT(owner_id, name) DO UPDATE SET settings=excluded.settings",
            (new_id(), owner_id, name, settings_json, now_iso()))
        return self._one("SELECT * FROM effect_presets WHERE owner_id=? AND name=?", (owner_id, name))  # type: ignore[return-value]

    def list_effect_presets(self, owner_id: str) -> list[dict]:
        return self._all("SELECT * FROM effect_presets WHERE owner_id=? ORDER BY name", (owner_id,))

    def get_effect_preset(self, preset_id: str) -> dict | None:
        return self._one("SELECT * FROM effect_presets WHERE id=?", (preset_id,))

    def delete_effect_preset(self, preset_id: str) -> None:
        self._exec("DELETE FROM effect_presets WHERE id=?", (preset_id,))

    # --- shares ---------------------------------------------------------------------------------------------

    def add_share(self, *, token: str, job_id: str, owner_id: str, pin_hash: str | None, pin_plain: str | None = None, audio_path: str | None,
                  allow_download: bool, show_text: bool, expires_at: str | None, size_bytes: int | None = None) -> dict:
        self._exec(
            "INSERT INTO shares(id, job_id, owner_id, pin_hash, pin_plain, audio_path, allow_download, show_text, expires_at, created_at, size_bytes)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,?)",
            (token, job_id, owner_id, pin_hash, pin_plain, audio_path, int(allow_download), int(show_text), expires_at, now_iso(), size_bytes))
        return self.get_share(token)  # type: ignore[return-value]

    def get_share(self, token: str) -> dict | None:
        return self._one("SELECT * FROM shares WHERE id=?", (token,))

    def list_shares(self, job_id: str) -> list[dict]:
        return self._all("SELECT * FROM shares WHERE job_id=? ORDER BY created_at DESC", (job_id,))

    def share_counts(self, job_ids: list[str]) -> dict[str, int]:
        """How many links that still work each job has."""
        if not job_ids:
            return {}
        marks = ",".join("?" * len(job_ids))
        rows = self._all(f"SELECT job_id, COUNT(*) AS n FROM shares WHERE job_id IN ({marks})"
                         " AND (expires_at IS NULL OR expires_at > ?) GROUP BY job_id", (*job_ids, now_iso()))
        return {r["job_id"]: r["n"] for r in rows}

    def delete_share(self, token: str) -> None:
        self._exec("DELETE FROM shares WHERE id=?", (token,))

    def note_opened(self, token: str) -> None:
        self._exec("UPDATE shares SET opened=opened+1 WHERE id=?", (token,))

    def note_failed_pin(self, token: str, max_attempts: int, lock_seconds: float) -> dict | None:
        """Count a wrong PIN. The max_attempts-th one locks the link for lock_seconds and resets the count."""
        with closing(self._connect()) as conn, conn:
            conn.execute("UPDATE shares SET failed_attempts=failed_attempts+1 WHERE id=?", (token,))
            row = conn.execute("SELECT failed_attempts FROM shares WHERE id=?", (token,)).fetchone()
            if row and row["failed_attempts"] >= max_attempts:
                until = (datetime.now(timezone.utc) + timedelta(seconds=lock_seconds)).isoformat(timespec="microseconds")
                conn.execute("UPDATE shares SET failed_attempts=0, locked_until=? WHERE id=?", (until, token))
        return self.get_share(token)

    def clear_failed_pins(self, token: str) -> None:
        self._exec("UPDATE shares SET failed_attempts=0, locked_until=NULL WHERE id=?", (token,))
