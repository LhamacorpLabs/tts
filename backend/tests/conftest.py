from __future__ import annotations

import dataclasses
import io
from pathlib import Path

import numpy as np
import pytest
import yaml
import soundfile as sf
from fastapi.testclient import TestClient

from app.auth import AuthClient
from app.config import Settings
from app.main import create_app
from app.remote import RemoteManager
from app.smq import SmqClient

from .fakes import FakeWorker, FakeWorld

CATALOG = Path(__file__).resolve().parent.parent / "catalog.yaml"


def make_app(settings: Settings, world: FakeWorld, gpu: FakeWorker | None = None):
    """gpu is the fake behind settings.worker_url (the seeded worker). More fakes can be added to app.state.gpus by
    address; a worker registered at an address with no fake there gets a fresh one."""
    smq = SmqClient(settings.auth_api, settings.smq_api, settings.smq_username, settings.smq_password,
                    http=world.client, clock=lambda: world.now)
    auth = AuthClient(settings.auth_api, settings.token_cache_seconds, http=world.client, clock=lambda: world.now)
    gpu = gpu or FakeWorker()
    gpus: dict[str, FakeWorker] = {settings.worker_url: gpu}
    catalog = yaml.safe_load(CATALOG.read_text())

    def manager_factory(row: dict) -> RemoteManager:
        fake = gpus.setdefault(row["url"], FakeWorker())
        return RemoteManager(catalog, row["url"], row["token"], http=fake.client, health_ttl=0)

    smq.ensure_queue(settings.queue, settings.visibility_seconds)
    app = create_app(settings, smq=smq, auth=auth, manager_factory=manager_factory, start_consumer=False)
    app.state.gpu, app.state.gpus, app.state.manager_factory = gpu, gpus, manager_factory
    return app


def wav_bytes(seconds: float = 3.0, rate: int = 16000) -> bytes:
    t = np.arange(int(seconds * rate)) / rate
    buffer = io.BytesIO()
    sf.write(buffer, (0.1 * np.sin(2 * np.pi * 180 * t)).astype(np.float32), rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


@pytest.fixture
def world() -> FakeWorld:
    w = FakeWorld()
    for name in ("tts-backend", "alice", "bob"):
        w.add_user(name)
    w.add_user("root", roles=("ADMIN",))
    w.add_user("mod", roles=("MODERATOR",))
    w.add_user("tester", roles=("TESTER",))
    return w


@pytest.fixture
def settings(tmp_path) -> Settings:
    return Settings(auth_api="http://auth.test/api", smq_api="http://smq.test", smq_username="tts-backend",
                    smq_password="pw", data_dir=tmp_path, catalog_path=CATALOG, worker_url="http://gpu-1:9000", worker_token=FakeWorker.TOKEN,
                    visibility_seconds=60, max_attempts=3, max_queued_per_user=5, poll_interval=0.0)


@pytest.fixture
def app(settings, world):
    return make_app(settings, world)


@pytest.fixture
def client(app) -> TestClient:
    return TestClient(app)


@pytest.fixture
def tokens(world) -> dict[str, dict[str, str]]:
    """Authorization headers per user."""
    return {name: {"Authorization": f"Bearer {world.issue_token(name)}"} for name in ("alice", "bob", "root", "mod", "tester")}


@pytest.fixture
def drain(app):
    def run() -> int:
        """Let every worker's consumer take turns until the queue is empty."""
        handled = 0
        while any([c.run_once() for c in app.state.pool.consumers]):
            handled += 1
            assert handled < 100, "consumer did not settle"
        return handled
    return run


def with_settings(settings: Settings, world: FakeWorld, **changes):
    return make_app(dataclasses.replace(settings, **changes), world)
