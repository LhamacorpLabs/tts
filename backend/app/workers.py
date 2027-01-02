"""The GPU workers an admin has registered, and the consumer thread that feeds each one.

Every enabled worker gets its own Consumer (and its own RemoteManager, so each GPU keeps track of the model it has
loaded). They all read the same SMQ queue; Store.claim is atomic, so a job is only ever run by one of them. A worker
that is down simply stops pulling messages, and the others carry on.

Changes made through the admin API call reconcile(), which starts, stops and replaces consumers to match the table:
  disabled, or its URL/token edited   the consumer finishes the job it is running, then stops
  deleted                             the job it is running is failed (the person can retry it), then it stops
"""
from __future__ import annotations

import ipaddress
import logging
import socket
import threading
import uuid
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from typing import Callable
from urllib.parse import urlsplit

from .config import Settings
from .consumer import Consumer
from .db import Store
from .remote import MusicClient, RemoteManager
from .smq import SmqClient

log = logging.getLogger("workers")

ManagerFactory = Callable[[dict], RemoteManager]
MusicFactory = Callable[[dict], MusicClient]   # gets a worker row that has a music_url


def check_worker_url(url: str) -> str:
    """The URL without a trailing slash, or ValueError saying what is wrong with it.

    The backend sends the worker token to this address, so it must be http(s) and must not point at a link-local
    address (169.254.0.0/16, fe80::/10), which is where cloud metadata services live. LAN addresses such as
    http://192.168.1.20:9000 are fine, and so is localhost."""
    url = url.strip()
    parts = urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise ValueError("The URL must look like http://192.168.1.20:9000")
    if parts.username or parts.password or parts.query or parts.fragment or parts.path not in ("", "/"):
        raise ValueError("Give only the address and port, for example http://192.168.1.20:9000")
    try:
        parts.port
    except ValueError:
        raise ValueError("The port in the URL is not valid.")
    try:
        found = {info[4][0] for info in socket.getaddrinfo(parts.hostname, parts.port or 80, proto=socket.IPPROTO_TCP)}
    except socket.gaierror:
        found = set()   # unknown for now (maybe the server is not up yet); it cannot be link-local if it has no address
    for text in found:
        address = ipaddress.ip_address(text.split("%")[0])
        if address.is_link_local or address.is_unspecified or address.is_multicast:
            raise ValueError("That address is not allowed (link-local, unspecified or multicast).")
    return f"{parts.scheme}://{parts.netloc}"


def _key(row: dict) -> tuple:
    """What a consumer is built from: a change to any of these replaces it."""
    return row["url"], row["token"], row["music_url"]


@dataclass
class _Entry:
    row: dict
    consumer: Consumer
    stop: threading.Event = field(default_factory=threading.Event)
    thread: threading.Thread | None = None

    @property
    def key(self) -> tuple:
        return _key(self.row)

    def alive(self) -> bool:
        return self.thread is not None and self.thread.is_alive()


class WorkerPool:
    def __init__(self, settings: Settings, store: Store, smq: SmqClient, make_manager: ManagerFactory, *,
                 run_threads: bool = True, make_music: MusicFactory | None = None):
        self.settings, self.store, self.smq = settings, store, smq
        self.make_manager = make_manager
        self.make_music = make_music
        self.run_threads = run_threads
        self.process_id = uuid.uuid4().hex
        self._entries: dict[str, _Entry] = {}      # the workers that take new jobs
        self._draining: list[_Entry] = []          # replaced or disabled, finishing the job they have
        self._lock = threading.RLock()

    # --- the table -> running consumers ---------------------------------------------------------------------

    def seed(self) -> None:
        """First start: turn WORKER_URL/WORKER_TOKEN into a registered worker, so an existing setup keeps working."""
        if self.store.list_workers() or not (self.settings.worker_url and self.settings.worker_token):
            return
        self.store.add_worker("default", self.settings.worker_url, self.settings.worker_token,
                              music_url=self.settings.music_worker_url)
        log.info("registered the worker from WORKER_URL (%s)", self.settings.worker_url)

    def reconcile(self) -> None:
        rows = {row["id"]: row for row in self.store.list_workers()}
        with self._lock:
            for worker_id, entry in list(self._entries.items()):
                row = rows.get(worker_id)
                if row is None:
                    self._retire(worker_id, entry, removed=True)
                elif not row["enabled"] or _key(row) != entry.key:
                    self._retire(worker_id, entry, removed=False)
                else:
                    entry.row = row                  # a rename
                    entry.consumer.worker_name = row["name"]   # so the next job it claims is recorded under it
            for worker_id, row in rows.items():
                if row["enabled"] and worker_id not in self._entries:
                    self._start(row)
            self._draining = [e for e in self._draining if e.alive()]

    def _start(self, row: dict) -> None:
        music = self.make_music(row) if row["music_url"] and self.make_music else None
        consumer = Consumer(self.settings, self.store, self.smq, self.make_manager(row), self.process_id,
                            worker_name=row["name"], music=music)
        entry = _Entry(row, consumer)
        if self.run_threads:
            entry.thread = threading.Thread(target=consumer.run_forever, args=(entry.stop,),
                                            name=f"consumer-{row['name']}", daemon=True)
            entry.thread.start()
        self._entries[row["id"]] = entry
        log.info("worker %s (%s) started", row["name"], row["url"])

    def _retire(self, worker_id: str, entry: _Entry, *, removed: bool) -> None:
        del self._entries[worker_id]
        if removed:
            failed = self.store.fail_claimed_by(entry.consumer.instance_id,
                                                "The GPU worker running this job was removed. Retry it.")
            if failed:
                log.warning("worker %s removed while running a job: failed it", entry.row["name"])
        entry.stop.set()
        entry.consumer.wake()
        if entry.alive() and not removed:
            self._draining.append(entry)             # the loop ends once its current job is done
        log.info("worker %s (%s) %s", entry.row["name"], entry.row["url"], "removed" if removed else "stopping")

    def stop(self, timeout: float = 5.0) -> None:
        with self._lock:
            entries = [*self._entries.values(), *self._draining]
            self._entries, self._draining = {}, []
        for entry in entries:
            entry.stop.set()
            entry.consumer.wake()
        for entry in entries:
            if entry.thread:
                entry.thread.join(timeout=timeout)

    # --- use ------------------------------------------------------------------------------------------------

    @property
    def consumers(self) -> list[Consumer]:
        with self._lock:
            return [entry.consumer for entry in self._entries.values()]

    def wake(self) -> None:
        for consumer in self.consumers:
            consumer.wake()

    def health(self) -> list[tuple[dict, Consumer, bool]]:
        """Every active worker with whether it answers right now. The managers cache a check for a few seconds, and
        the checks run side by side so one dead server does not delay the others."""
        with self._lock:
            entries = list(self._entries.values())
        if not entries:
            return []
        with ThreadPoolExecutor(len(entries)) as pool:
            ups = list(pool.map(lambda e: e.consumer.manager.status(), entries))
        return [(e.row, e.consumer, up) for e, up in zip(entries, ups)]

    def views(self) -> list[dict]:
        """What the admin page shows for every registered worker. The token is never included."""
        up = {row["id"]: is_up for row, _consumer, is_up in self.health()}
        with self._lock:
            entries = dict(self._entries)
            draining = list(self._draining)
        out = []
        for row in self.store.list_workers():
            entry = entries.get(row["id"])
            mine = ([entry] if entry else []) + [e for e in draining if e.row["id"] == row["id"]]
            running = next((r for r in (self.store.running_on(e.consumer.instance_id) for e in mine) if r), None)
            if not row["enabled"]:
                state = "disabled"
            elif entry is None:
                state = "starting"
            else:
                state = "online" if up.get(row["id"]) else "offline"
            music = entry.consumer.music if entry else None
            out.append({"id": row["id"], "name": row["name"], "url": row["url"], "enabled": bool(row["enabled"]),
                        "music_url": row["music_url"] or "",
                        "music_online": music.available() if music and self.settings.music_enabled else None,
                        "token_set": bool(row["token"]), "state": state,
                        "loaded": entry.consumer.manager.loaded_kind if state == "online" and entry else None,
                        "job": {"id": running["id"], "voice": running["voice_label"],
                                "started_at": running["started_at"]} if running else None})
        return out
