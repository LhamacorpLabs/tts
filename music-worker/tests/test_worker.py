"""The worker's HTTP contract, with the fake engine (no GPU, no model downloads)."""
from __future__ import annotations

import io
import time

import pytest
import soundfile as sf
from fastapi.testclient import TestClient

from app.engine import FakeEngine, MusicRequest, model_inputs, swap_stages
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


def wait_ready(client):
    for _ in range(200):
        if client.get("/health").status_code == 200:
            return client
        time.sleep(0.01)
    raise AssertionError("not ready")


@pytest.fixture
def client(app):
    with TestClient(app) as client:
        yield wait_ready(client)


def generate(client, **extra):
    return client.post("/v1/generate", headers=AUTH, json={"style": "metal", "duration": 10, **extra})


def test_health_needs_no_token_but_everything_else_does(client):
    assert client.get("/health").json() == {"status": "ok", "loaded": None}
    assert client.get("/v1/info").status_code == 401
    assert client.post("/v1/unload").status_code == 401
    assert client.post("/v1/generate", json={"style": "metal"}).status_code == 401
    assert client.get("/v1/info", headers=AUTH).json()["models"] == ["nf4", "full"]


def test_a_song_comes_back_as_a_stereo_wav(client, engine):
    res = generate(client)
    assert res.status_code == 200 and res.headers["content-type"] == "audio/wav"
    audio, rate = sf.read(io.BytesIO(res.content), always_2d=True)
    assert audio.shape == (10 * rate, 2)
    assert engine.loads == ["nf4"]


def test_unload_frees_the_model_and_the_next_request_loads_it_again(client, engine):
    generate(client)
    assert client.post("/v1/unload", headers=AUTH).json() == {"unloaded": ["nf4"]}
    assert client.get("/health").json()["loaded"] is None
    assert client.post("/v1/unload", headers=AUTH).json() == {"unloaded": []}


def test_the_model_is_freed_after_its_idle_time(client, app, clock):
    generate(client)
    clock["now"] += 59
    assert app.state.unload_idle() is False
    clock["now"] += 1
    assert app.state.unload_idle() is True
    assert client.get("/health").json()["loaded"] is None


@pytest.mark.parametrize("bad", [{"style": ""}, {"duration": 5}, {"duration": 700}, {"model": "xl"}, {"steps": 500}, {"guidance": 9}])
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
    client = TestClient(app).__enter__()
    wait_ready(client)
    assert generate(client).status_code == 504
    assert client.get("/health").status_code == 503
    for _ in range(100):
        if exits:
            break
        time.sleep(0.01)
    assert exits == [1]


def test_songs_wait_while_the_models_download():
    class Downloading(FakeEngine):
        tries = 0

        def prepare(self):
            self.tries += 1
            if self.tries < 3:
                raise OSError("connection lost")

    engine = Downloading()
    app = create_app(engine, token="secret", start_unloader=False, retry_download=0.05)
    client = TestClient(app)
    assert client.get("/health").status_code == 503          # not started yet
    assert generate(client).status_code == 503
    with client:
        wait_ready(client)
        assert engine.tries == 3 and generate(client).status_code == 200


def test_an_instrumental_is_asked_for_in_the_description_and_with_tags_only():
    song = MusicRequest(style="metal.", lyrics="[Intro]\nwords\n[Solo]", duration=10, instrumental=True, seed=1)
    assert model_inputs(song) == ("metal. Instrumental, no vocals.", "[Intro]\n[Solo]")
    sung = MusicRequest(style="rock", lyrics="[verse]\nwords", duration=10, instrumental=False, seed=1)
    assert model_inputs(sung) == ("rock", "[verse]\nwords")


def test_only_one_stage_is_on_the_card_at_a_time():
    class Hook:
        def __init__(self, model_id):
            self.model_id = model_id

    names = ["language_model_1", "rvq_depth_decoder_2", "transformer_3", "vocoder_4"]
    hooks = [Hook(n) for n in names]
    out = lambda incoming: [h.model_id for h in swap_stages(hooks, incoming, None, None)]
    assert out("rvq_depth_decoder_2") == ["transformer_3", "vocoder_4"]
    assert out("transformer_3") == ["language_model_1", "rvq_depth_decoder_2"]
