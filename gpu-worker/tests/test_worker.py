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


def test_an_engine_failure_is_a_500_with_the_message(client):
    res = preset(client, "this will go boom")
    assert res.status_code == 500 and "fake engine failure" in res.json()["detail"]
    assert preset(client, "fine again").status_code == 200       # the worker is still healthy


def test_the_model_is_freed_after_idle_time_and_reloaded_on_demand(client, app, clock):
    manager = app.state.manager
    preset(client)
    clock["now"] += 299
    assert not manager.unload_if_idle(clock["now"], 300) and manager.loaded_kind == "preset"
    clock["now"] += 2
    assert manager.unload_if_idle(clock["now"], 300) and manager.loaded_kind is None
    assert preset(client).status_code == 200
    assert manager.load_log == ["preset", "preset"]




def test_a_stuck_synthesis_is_abandoned_with_a_504_and_the_worker_restarts():
    exits = []
    app = create_app(CONFIG, token="secret", idle_unload_seconds=0, synthesis_timeout_seconds=0.3,
                     exit_fn=exits.append, restart_delay=0.05)
    client = TestClient(app)
    res = preset(client, "this will hang")
    assert res.status_code == 504 and "abandoned" in res.json()["detail"] and "Retry" in res.json()["detail"]
    time.sleep(0.3)
    assert exits == [1]                                            # the process asked to restart
    assert client.get("/health").status_code == 503                # so callers stop sending work meanwhile
    assert preset(client, "anything").status_code == 503


def test_running_out_of_memory_is_reported_in_plain_words(client, monkeypatch):
    import app.engines as engines
    monkeypatch.setattr(engines.FakeEngine, "_generate_chunk",
                        lambda self, request, chunk: (_ for _ in ()).throw(RuntimeError("CUDA out of memory. Tried to allocate 2 GiB")))
    res = preset(client, "anything")
    assert res.status_code == 500 and "ran out of memory" in res.json()["detail"] and "shorter text" in res.json()["detail"]


def transcribe(client, data=None, **kwargs):
    return client.post("/v1/transcribe", files={"ref_audio": ("a.wav", data or wav_bytes(), "audio/wav")},
                       headers=AUTH, **kwargs)


def test_a_clip_is_transcribed_and_the_model_is_freed_afterwards(client, app):
    transcriber = app.state.manager.transcriber
    res = transcribe(client)
    assert res.status_code == 200 and res.json() == {"text": "This is a fake transcript.", "language": "en"}
    assert transcriber.loads == 1 and not transcriber.loaded          # loaded for the clip, offloaded after it
    assert client.get("/health").json()["loaded"] is None             # and the speech model was never touched


def test_transcription_needs_the_token_and_a_readable_clip(client):
    assert client.post("/v1/transcribe", files={"ref_audio": ("a.wav", wav_bytes(), "audio/wav")}).status_code == 401
    assert transcribe(client, b"not audio").status_code == 422


def test_a_failed_transcription_is_a_500_and_the_worker_stays_healthy(client, app):
    app.state.manager.transcriber.cfg["fail"] = True
    res = transcribe(client)
    assert res.status_code == 500 and "fake transcriber failure" in res.json()["detail"]
    assert not app.state.manager.transcriber.loaded
    app.state.manager.transcriber.cfg["fail"] = False
    assert transcribe(client).status_code == 200


def test_the_whisper_weights_are_released_even_when_transcription_raises(monkeypatch):
    import sys, types
    from app.engines import WhisperTranscriber
    freed = []

    class Model:
        def __init__(self, name, device, compute_type):
            assert (name, device, compute_type) == ("small", "cuda", "int8")

        def transcribe(self, path, **kwargs):
            raise RuntimeError("decode failed")

        def __del__(self):
            freed.append(True)

    monkeypatch.setitem(sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=Model))
    with pytest.raises(RuntimeError):
        WhisperTranscriber({"model": "small", "device": "cuda", "compute_type": "int8"}).transcribe("x.wav")
    assert freed == [True]


def test_a_transcription_over_the_time_limit_is_an_error_and_the_worker_restarts():
    exits = []
    config = {**CONFIG, "transcriber": {"engine": "fake", "sleep": 5}}
    client = TestClient(create_app(config, token="secret", idle_unload_seconds=0, transcribe_timeout_seconds=0.3,
                                   exit_fn=exits.append, restart_delay=0.05))
    res = transcribe(client)
    assert res.status_code == 504 and "took longer than 0.3 s" in res.json()["detail"]
    time.sleep(0.3)
    assert exits == [1] and client.get("/health").status_code == 503


def test_the_transcription_limit_defaults_to_sixty_seconds(monkeypatch):
    seen = []
    import app.main as main
    real = main.threading.Thread.join
    monkeypatch.setattr(main.threading.Thread, "join", lambda self, timeout=None: (seen.append(timeout), real(self, timeout))[1])
    transcribe(TestClient(create_app(CONFIG, token="secret", idle_unload_seconds=0, start_unloader=False)))
    assert 60.0 in seen


def test_a_clip_is_decoded_to_16k_mono_samples_for_whisper(tmp_path):
    from app.engines import load_audio_16k
    path = tmp_path / "clip.wav"
    path.write_bytes(wav_bytes(seconds=1.5, rate=24000))
    audio = load_audio_16k(str(path))
    assert audio.dtype == np.float32 and audio.ndim == 1 and len(audio) == 24000 and audio.max() > 0.05
    path.write_bytes(wav_bytes(seconds=1.0, rate=16000))
    assert len(load_audio_16k(str(path))) == 16000


def test_whisper_gets_samples_not_a_file_path_so_pyav_is_never_called(monkeypatch, tmp_path):
    """faster-whisper decodes a path with av.open(..., metadata_errors=...), which PyAV 19 no longer accepts."""
    import sys, types
    from app.engines import WhisperTranscriber
    seen = []

    class Model:
        def __init__(self, *args, **kwargs): ...

        def transcribe(self, audio, **kwargs):
            seen.append(audio)
            return [types.SimpleNamespace(text=" hello "), types.SimpleNamespace(text="there ")], types.SimpleNamespace(language="en")

    monkeypatch.setitem(sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=Model))
    path = tmp_path / "clip.wav"
    path.write_bytes(wav_bytes(seconds=1.0, rate=22050))
    text, language = WhisperTranscriber({}).transcribe(str(path))
    assert (text, language) == ("hello there", "en")
    assert isinstance(seen[0], np.ndarray) and seen[0].dtype == np.float32 and len(seen[0]) == 16000
