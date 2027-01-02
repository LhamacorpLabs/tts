"""The worker's HTTP contract, with the fake engine (no GPU, no model downloads)."""
from __future__ import annotations

import io
import time

import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.engine import FakeEngine
from app.main import create_app

AUTH = {"Authorization": "Bearer secret"}


@pytest.fixture
def clock():
    return {"now": 1000.0}


@pytest.fixture
def engine():
    return FakeEngine()


@pytest.fixture
def app(clock, engine):
    return create_app(engine, token="secret", idle_unload_seconds=60, clock=lambda: clock["now"], start_unloader=False)


@pytest.fixture
def client(app):
    return TestClient(app)


def generate(client, **extra):
    return client.post("/v1/generate", headers=AUTH, json={"style": "metal", "duration": 10, **extra})


def test_health_needs_no_token_but_everything_else_does(client):
    assert client.get("/health").json() == {"status": "ok", "loaded": None}
    assert client.get("/v1/info").status_code == 401
    assert client.post("/v1/unload").status_code == 401
    assert client.post("/v1/generate", json={"style": "metal"}).status_code == 401
    assert client.get("/v1/info", headers=AUTH).json()["models"] == ["turbo", "sft"]


def test_a_song_comes_back_as_a_stereo_wav(client, engine):
    res = generate(client)
    assert res.status_code == 200 and res.headers["content-type"] == "audio/wav"
    audio, rate = sf.read(io.BytesIO(res.content), always_2d=True)
    assert audio.shape == (10 * rate, 2)
    assert engine.loads == [("turbo", True)]


def test_unload_frees_the_model_and_the_next_request_loads_it_again(client, engine):
    generate(client)
    assert client.post("/v1/unload", headers=AUTH).json() == {"unloaded": ["turbo"]}
    assert client.get("/health").json()["loaded"] is None
    assert client.post("/v1/unload", headers=AUTH).json() == {"unloaded": []}


def test_the_model_is_freed_after_its_idle_time(client, app, clock):
    generate(client)
    clock["now"] += 59
    assert app.state.unload_idle() is False
    clock["now"] += 1
    assert app.state.unload_idle() is True
    assert client.get("/health").json()["loaded"] is None


@pytest.mark.parametrize("bad", [{"style": ""}, {"duration": 5}, {"duration": 700}, {"model": "xl"}, {"shift": 9}])
def test_bad_requests_are_refused(client, bad):
    assert generate(client, **bad).status_code == 422


def test_a_model_error_is_reported(client):
    res = generate(client, style="boom")
    assert res.status_code == 500 and "fake engine failure" in res.json()["detail"]


def test_a_stuck_generation_restarts_the_worker(clock):
    class Slow(FakeEngine):
        def generate(self, request):
            time.sleep(5)

    exits = []
    app = create_app(Slow(), token="secret", timeout_seconds=0.05, start_unloader=False, exit_fn=exits.append,
                     restart_delay=0)
    client = TestClient(app)
    assert generate(client).status_code == 504
    assert client.get("/health").status_code == 503
    for _ in range(100):
        if exits:
            break
        time.sleep(0.01)
    assert exits == [1]
