from __future__ import annotations

import dataclasses
import io
from pathlib import Path

import numpy as np
import pytest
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
    smq = SmqClient(settings.auth_api, settings.smq_api, settings.smq_username, settings.smq_password,
                    http=world.client, clock=lambda: world.now)
    auth = AuthClient(settings.auth_api, settings.token_cache_seconds, http=world.client, clock=lambda: world.now)
    gpu = gpu or FakeWorker()
    manager = RemoteManager.from_file(CATALOG, "http://worker.test", FakeWorker.TOKEN, http=gpu.client, health_ttl=0)
    for kind in manager.kinds:
        smq.ensure_queue(settings.queue_name(kind), settings.visibility_seconds)
    app = create_app(settings, smq=smq, auth=auth, manager=manager, start_consumer=False)
    app.state.gpu = gpu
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
    return w


@pytest.fixture
def settings(tmp_path) -> Settings:
    return Settings(auth_api="http://auth.test/api", smq_api="http://smq.test", smq_username="tts-backend",
                    smq_password="pw", data_dir=tmp_path, catalog_path=CATALOG, worker_token=FakeWorker.TOKEN, retry_delay_seconds=30, max_streak=2,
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
    return {name: {"Authorization": f"Bearer {world.issue_token(name)}"} for name in ("alice", "bob", "root")}


@pytest.fixture
def drain(app):
    def run() -> int:
        consumer, handled = app.state.consumer, 0
        while consumer.run_once():
            handled += 1
            assert handled < 100, "consumer did not settle"
        return handled
    return run


def with_settings(settings: Settings, world: FakeWorld, **changes):
    return make_app(dataclasses.replace(settings, **changes), world)
