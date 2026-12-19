"""The worker's HTTP contract, with the fake engine (no GPU, no model downloads)."""
from __future__ import annotations

import io
import time
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf
import yaml
from fastapi.testclient import TestClient

from app.main import create_app

CONFIG = yaml.safe_load((Path(__file__).resolve().parent.parent / "models.fake.yaml").read_text())
AUTH = {"Authorization": "Bearer secret"}


def wav_bytes(seconds: float = 2.0, rate: int = 16000) -> bytes:
    t = np.arange(int(seconds * rate)) / rate
    buffer = io.BytesIO()
    sf.write(buffer, (0.1 * np.sin(2 * np.pi * 180 * t)).astype(np.float32), rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


@pytest.fixture
def clock():
    return {"now": 1000.0}


@pytest.fixture
def app(clock):
    return create_app(CONFIG, token="secret", idle_unload_seconds=300, clock=lambda: clock["now"],
                      start_unloader=False)


@pytest.fixture
def client(app):
    return TestClient(app)


def preset(client, text="Hello there", **extra):
    data = {"kind": "preset", "text": text, "language": "English", "speaker": "aiden", **extra}
    return client.post("/v1/synthesize", data=data, headers=AUTH)


def test_health_needs_no_token_but_everything_else_does(client):
    assert client.get("/health").json() == {"status": "ok", "loaded": None}
    assert client.get("/v1/info").status_code == 401
    assert client.get("/v1/info", headers={"Authorization": "Bearer nope"}).status_code == 401
    assert client.post("/v1/synthesize", data={"kind": "preset", "text": "x"}).status_code == 401
    info = client.get("/v1/info", headers=AUTH).json()
    assert info["kinds"] == ["preset", "clone"] and "aiden" in info["presets"]


def test_a_preset_chunk_comes_back_as_wav(client):
    res = preset(client, "Hello there")
    assert res.status_code == 200 and res.headers["content-type"] == "audio/wav"
    assert res.headers["x-loaded-kind"] == "preset"
    audio, rate = sf.read(io.BytesIO(res.content))
    assert rate == 24000 and len(audio) / rate == pytest.approx(0.04 * len("Hello there"), abs=0.01)
    assert client.get("/health").json()["loaded"] == "preset"


def test_a_clone_chunk_needs_the_reference_clip_and_its_transcript(client):
    files = {"ref_audio": ("ref.wav", wav_bytes(), "audio/wav")}
    ok = client.post("/v1/synthesize", headers=AUTH, files=files,
                     data={"kind": "clone", "text": "Hi", "language": "English", "ref_text": "hello"})
    assert ok.status_code == 200 and ok.headers["x-loaded-kind"] == "clone"
    no_file = client.post("/v1/synthesize", headers=AUTH, data={"kind": "clone", "text": "Hi", "ref_text": "hello"})
    assert no_file.status_code == 422
    no_text = client.post("/v1/synthesize", headers=AUTH, files=files, data={"kind": "clone", "text": "Hi"})
    assert no_text.status_code == 422
    junk = client.post("/v1/synthesize", headers=AUTH, files={"ref_audio": ("a.wav", b"not audio")},
                       data={"kind": "clone", "text": "Hi", "ref_text": "hello"})
    assert junk.status_code == 422


def test_bad_requests_are_rejected_with_a_reason(client):
    assert preset(client, kind="nope").status_code == 422
    assert preset(client, "  ").status_code == 422
    assert preset(client, "x" * 1001).status_code == 422
    assert preset(client, language="Klingon").status_code == 422
    assert preset(client, speaker="nobody").status_code == 422


def test_an_engine_failure_is_a_500_with_the_message(client):
    res = preset(client, "this will go boom")
    assert res.status_code == 500 and "fake engine failure" in res.json()["detail"]
    assert preset(client, "fine again").status_code == 200       # the worker is still healthy


def test_switching_kind_swaps_the_model(client, app):
    preset(client)
    client.post("/v1/synthesize", headers=AUTH, files={"ref_audio": ("r.wav", wav_bytes())},
                data={"kind": "clone", "text": "Hi", "ref_text": "hello"})
    preset(client)
    assert app.state.manager.load_log == ["preset", "clone", "preset"]


def test_the_model_is_freed_after_idle_time_and_reloaded_on_demand(client, app, clock):
    manager = app.state.manager
    preset(client)
    clock["now"] += 299
    assert not manager.unload_if_idle(clock["now"], 300) and manager.loaded_kind == "preset"
    clock["now"] += 2
    assert manager.unload_if_idle(clock["now"], 300) and manager.loaded_kind is None
    assert preset(client).status_code == 200
    assert manager.load_log == ["preset", "preset"]


def test_the_background_unloader_frees_an_idle_model():
    app = create_app(CONFIG, token="secret", idle_unload_seconds=0.2)
    with TestClient(app) as client:
        preset(client)
        assert app.state.manager.loaded_kind == "preset"
        deadline = time.time() + 5
        while app.state.manager.loaded_kind and time.time() < deadline:
            time.sleep(0.05)
        assert app.state.manager.loaded_kind is None


def test_a_token_is_required_to_start():
    with pytest.raises(RuntimeError):
        create_app(CONFIG, token="")
