"""The job queue for standalone mode: a table in the SQLite database, with the same methods as SmqClient, so the
consumer and the API cannot tell them apart. A received message is hidden for a while and comes back if it is not
deleted, which is what re-runs a job after a crash."""
from __future__ import annotations

import secrets
import sqlite3
import time
from contextlib import closing
from pathlib import Path

from .smq import SmqError, SmqNotFound

SCHEMA = """
CREATE TABLE IF NOT EXISTS queue_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  queue TEXT NOT NULL,
  body TEXT NOT NULL,
  visible_at REAL NOT NULL,
  receive_count INTEGER NOT NULL DEFAULT 0,
  receipt TEXT
);
CREATE INDEX IF NOT EXISTS queue_messages_next ON queue_messages(queue, visible_at);
"""


class DbQueue:
    def __init__(self, path: Path, *, clock=time.time):
        self._path = Path(path)
        self._clock = clock

    def _run(self, sql: str, args: tuple = ()) -> tuple[list[sqlite3.Row], int]:
        """One statement in its own transaction: the rows it returns and how many it changed."""
        try:
            with closing(sqlite3.connect(self._path, timeout=30)) as conn, conn:
                conn.row_factory = sqlite3.Row
                cursor = conn.execute(sql, args)
                rows = cursor.fetchall()
                return rows, cursor.rowcount
        except sqlite3.Error as exc:
            raise SmqError(f"Queue database error: {exc}") from exc

    def ensure_queue(self, queue: str, visibility_seconds: int) -> None:
        try:
            with closing(sqlite3.connect(self._path, timeout=30)) as conn, conn:
                conn.executescript(SCHEMA)
        except sqlite3.Error as exc:
            raise SmqError(f"Queue database error: {exc}") from exc

    def send(self, queue: str, body: str, delay_seconds: int | None = None) -> dict:
        rows, _ = self._run("INSERT INTO queue_messages(queue, body, visible_at) VALUES (?,?,?) RETURNING id",
                            (queue, body, self._clock() + (delay_seconds or 0)))
        return {"id": str(rows[0]["id"])}

    def receive(self, queue: str, max_messages: int = 1, visibility_seconds: int | None = None) -> list[dict]:
        out: list[dict] = []
        while len(out) < max_messages:
            now = self._clock()
            # Look before writing, so that polling an empty queue never takes the database's write lock.
            found, _ = self._run("SELECT 1 FROM queue_messages WHERE queue=? AND visible_at<=? LIMIT 1", (queue, now))
            if not found:
                break
            # One statement, so two consumers can never both get the same message.
            rows, _ = self._run(
                "UPDATE queue_messages SET receipt=?, receive_count=receive_count+1, visible_at=? WHERE id=("
                "SELECT id FROM queue_messages WHERE queue=? AND visible_at<=? ORDER BY id LIMIT 1) "
                "RETURNING id, body, receive_count, receipt",
                (secrets.token_hex(16), now + (visibility_seconds or 30), queue, now))
            if not rows:
                break
            row = rows[0]
            out.append({"id": str(row["id"]), "body": row["body"], "receiveCount": row["receive_count"],
                        "receiptHandle": row["receipt"]})
        return out

    def delete(self, queue: str, receipt_handle: str) -> None:
        _, changed = self._run("DELETE FROM queue_messages WHERE queue=? AND receipt=?", (queue, receipt_handle))
        if not changed:
            raise SmqNotFound("The message was received again or is gone", 404)

    def change_visibility(self, queue: str, receipt_handle: str, seconds: int) -> None:
        _, changed = self._run("UPDATE queue_messages SET visible_at=? WHERE queue=? AND receipt=?",
                               (self._clock() + seconds, queue, receipt_handle))
        if not changed:
            raise SmqNotFound("The message was received again or is gone", 404)

    def counts(self, queue: str) -> dict:
        now = self._clock()
        rows, _ = self._run(
            "SELECT COALESCE(SUM(visible_at<=?),0) AS available,"
            " COALESCE(SUM(visible_at>? AND receipt IS NOT NULL),0) AS in_flight,"
            " COALESCE(SUM(visible_at>? AND receipt IS NULL),0) AS delayed FROM queue_messages WHERE queue=?",
            (now, now, now, queue))
        return {"available": rows[0]["available"], "inFlight": rows[0]["in_flight"], "delayed": rows[0]["delayed"]}
