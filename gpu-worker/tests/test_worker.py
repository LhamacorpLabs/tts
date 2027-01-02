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
    assert client.get("/health").json() == {"status": "ok", "loaded": None, "models": []}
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
    assert not manager.unload_idle(clock["now"]) and manager.loaded_kind == "preset"
    clock["now"] += 2
    assert manager.unload_idle(clock["now"]) == ["preset"] and manager.loaded_kind is None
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


def test_a_clip_is_transcribed_and_whisper_is_freed_after_its_own_idle_time(client, app, clock):
    manager = app.state.manager
    res = transcribe(client)
    assert res.status_code == 200 and res.json() == {"text": "This is a fake transcript.", "language": "en"}
    assert manager.transcriber.loaded and manager.loaded_models == ["transcribe"]   # warm for the next clip...
    assert client.get("/health").json()["loaded"] is None                           # ...and no speech model was touched
    clock["now"] += 59
    assert manager.unload_idle(clock["now"]) == []
    clock["now"] += 2
    assert manager.unload_idle(clock["now"]) == ["transcribe"]                      # 60 s idle: offloaded
    assert not manager.transcriber.loaded
    assert transcribe(client).status_code == 200 and manager.load_log == ["transcribe", "transcribe"]


def test_transcription_needs_the_token_and_a_readable_clip(client):
    assert client.post("/v1/transcribe", files={"ref_audio": ("a.wav", wav_bytes(), "audio/wav")}).status_code == 401
    assert transcribe(client, b"not audio").status_code == 422


def test_a_failed_transcription_is_a_500_and_the_worker_stays_healthy(client, app):
    app.state.manager.transcriber.cfg["fail"] = True
    res = transcribe(client)
    assert res.status_code == 500 and "fake transcriber failure" in res.json()["detail"]
    app.state.manager.transcriber.cfg["fail"] = False
    assert transcribe(client).status_code == 200


def test_the_whisper_weights_are_released_on_unload(monkeypatch):
    import sys, types
    from app.engines import WhisperTranscriber
    freed = []

    class Model:
        def __init__(self, name, device, compute_type):
            assert (name, device, compute_type) == ("small", "cuda", "int8")

        def __del__(self):
            freed.append(True)

    monkeypatch.setitem(sys.modules, "faster_whisper", types.SimpleNamespace(WhisperModel=Model))
    transcriber = WhisperTranscriber({"model": "small", "device": "cuda", "compute_type": "int8"})
    transcriber.load()
    assert freed == []
    transcriber.unload()
    assert freed == [True] and transcriber.model is None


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


# --- the VRAM budget -------------------------------------------------------------------------------------------

class FakeGpu:
    """An 8 GB card shared with another service that holds `other_gb`. Free memory is what is left after that and
    the models the worker has loaded."""

    def __init__(self, other_gb=0.0, total_gb=8.0):
        self.total, self.other_gb, self.capped, self.manager = total_gb, other_gb, None, None
        self.cached_gb, self.trims = 0.0, 0          # memory PyTorch keeps after a job: used on the card, free for us

    def total_bytes(self):
        return int(self.total * 1024 ** 3)

    def free_bytes(self):
        used = self.other_gb + self.cached_gb + sum(self.manager.vram_gb[n] for n in self.manager.loaded_models)
        return int((self.total - used) * 1024 ** 3)

    def cap_share(self, fraction):
        self.capped = fraction

    def trim(self):
        self.trims, self.cached_gb = self.trims + 1, 0.0


def budget_app(clock, other_gb=0.0, reserve=3.0, **vram):
    config = {**CONFIG, "gpu": {"reserve_gb": reserve},
              "engines": {"preset": {"engine": "fake", "vram_gb": vram.get("preset", 5)},
                          "clone": {"engine": "fake", "vram_gb": vram.get("clone", 3.5)}},
              "transcriber": {"engine": "fake", "vram_gb": vram.get("transcribe", 1)}}
    gpu = FakeGpu(other_gb)
    app = create_app(config, token="secret", idle_unload_seconds=300, clock=lambda: clock["now"], start_unloader=False,
                     gpu_memory=gpu)
    gpu.manager = app.state.manager
    return TestClient(app), app.state.manager, gpu


def test_the_hard_cap_can_be_turned_off_and_the_fit_check_still_works(clock):
    config = {**CONFIG, "gpu": {"reserve_gb": 3, "hard_cap": False}, "engines": {"preset": {"engine": "fake", "vram_gb": 5},
              "clone": {"engine": "fake", "vram_gb": 5}}, "transcriber": {"engine": "fake", "vram_gb": 1}}
    gpu = FakeGpu()
    app = create_app(config, token="secret", idle_unload_seconds=300, clock=lambda: clock["now"], start_unloader=False,
                     gpu_memory=gpu)
    gpu.manager = app.state.manager
    client = TestClient(app)
    assert preset(client).status_code == 200 and transcribe(client).status_code == 200
    assert gpu.capped is None                                       # PyTorch was not capped...
    assert app.state.manager.loaded_models == ["transcribe"]        # ...but Whisper still made the speech model give way
    assert client.get("/v1/info", headers=AUTH).json()["vram"]["hard_cap"] is False


def test_the_clone_model_is_assumed_to_need_5_gb():
    """Measured on a GTX 1070 in fp32: 4.4 to 4.7 GB allocated and still growing while decoding."""
    from app.engines import DEFAULT_VRAM_GB
    real = yaml.safe_load((Path(__file__).resolve().parent.parent / "models.yaml").read_text())
    assert real["engines"]["clone"]["vram_gb"] == 5 and DEFAULT_VRAM_GB["qwen_clone"] == 5.0


def test_pytorch_is_capped_to_the_card_minus_the_reserve(clock):
    client, manager, gpu = budget_app(clock)
    transcribe(client)
    assert gpu.capped == pytest.approx(5 / 8)                     # 8 GB card, 3 GB reserve: the worker gets 5 GB


def test_whisper_stays_next_to_the_clone_model_when_they_fit(clock):
    client, manager, gpu = budget_app(clock)                      # 3.5 + 1 + 3 reserve = 7.5 of 8 GB
    assert client.post("/v1/synthesize", data={"kind": "clone", "text": "hi", "language": "English", "ref_text": "x"},
                       files={"ref_audio": ("a.wav", wav_bytes(), "audio/wav")}, headers=AUTH).status_code == 200
    assert transcribe(client).status_code == 200
    assert manager.loaded_models == ["clone", "transcribe"]


def test_the_least_recently_used_model_is_unloaded_when_the_reserve_would_be_broken(clock):
    client, manager, gpu = budget_app(clock)                      # preset 5 + whisper 1 + reserve 3 = 9 GB: no room
    assert preset(client).status_code == 200
    clock["now"] += 5
    assert transcribe(client).status_code == 200
    assert manager.loaded_models == ["transcribe"]                # the idle speech model made room for Whisper
    clock["now"] += 5
    assert preset(client).status_code == 200
    assert manager.loaded_models == ["preset"]                    # and back again, never breaking the reserve
    assert gpu.free_bytes() / 1024 ** 3 >= 3


def test_another_service_on_the_card_makes_the_worker_give_way(clock):
    client, manager, gpu = budget_app(clock, other_gb=2.5)        # Moondream is holding 2.5 GB
    assert transcribe(client).status_code == 200
    clock["now"] += 1
    assert client.post("/v1/synthesize", data={"kind": "clone", "text": "hi", "language": "English", "ref_text": "x"},
                       files={"ref_audio": ("a.wav", wav_bytes(), "audio/wav")}, headers=AUTH).status_code == 200
    assert manager.loaded_models == ["clone"]                     # 8 - 2.5 - 3 reserve = 2.5 left: Whisper had to go


def test_the_preset_and_clone_models_never_share_the_gpu_even_with_room(clock):
    client, manager, gpu = budget_app(clock, reserve=0, preset=1, clone=1)
    preset(client)
    client.post("/v1/synthesize", data={"kind": "clone", "text": "hi", "language": "English", "ref_text": "x"},
                files={"ref_audio": ("a.wav", wav_bytes(), "audio/wav")}, headers=AUTH)
    assert manager.loaded_models == ["clone"]


def test_without_a_gpu_to_measure_nothing_is_unloaded_early(client, app):
    preset(client)
    transcribe(client)
    assert app.state.manager.loaded_models == ["preset", "transcribe"]


def test_info_reports_the_vram_when_it_can_be_read(clock):
    client, manager, gpu = budget_app(clock, other_gb=2)
    assert client.get("/v1/info", headers=AUTH).json()["vram"] == {"total_gb": 8.0, "free_gb": 6.0, "reserve_gb": 3.0,
                                                                         "hard_cap": True}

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
    transcriber = WhisperTranscriber({})
    transcriber.load()
    text, language = transcriber.transcribe(str(path))
    assert (text, language) == ("hello there", "en")
    assert isinstance(seen[0], np.ndarray) and seen[0].dtype == np.float32 and len(seen[0]) == 16000


def test_cached_memory_is_given_back_before_a_model_is_evicted(clock):
    """The clone job left 1 GB cached by PyTorch: the card shows 2 GB free, but Whisper (0.8 + 2 reserve) fits once the
    cache is released, so the clone model must stay loaded."""
    client, manager, gpu = budget_app(clock, reserve=2, clone=5, transcribe=0.8)
    assert client.post("/v1/synthesize", data={"kind": "clone", "text": "hi", "language": "English", "ref_text": "x"},
                       files={"ref_audio": ("a.wav", wav_bytes(), "audio/wav")}, headers=AUTH).status_code == 200
    gpu.cached_gb = 1.0                                           # what the job left behind
    assert gpu.free_bytes() / 1024 ** 3 == pytest.approx(2.0)     # 8 - 5 - 1: looks too small for Whisper
    assert transcribe(client).status_code == 200
    assert gpu.trims == 1 and manager.loaded_models == ["clone", "transcribe"]


def test_a_model_is_still_evicted_when_trimming_does_not_free_enough(clock):
    client, manager, gpu = budget_app(clock, reserve=3, preset=5, transcribe=1)
    assert preset(client).status_code == 200
    gpu.cached_gb = 0.5
    assert transcribe(client).status_code == 200
    assert gpu.trims == 1 and manager.loaded_models == ["transcribe"]


def test_the_shipped_defaults_match_what_was_measured_on_the_8_gb_card():
    real = yaml.safe_load((Path(__file__).resolve().parent.parent / "models.yaml").read_text())
    assert real["gpu"]["reserve_gb"] == 2 and real["transcriber"]["vram_gb"] == 0.8


def test_unload_frees_the_card_and_the_next_request_loads_again(client, app):
    assert client.post("/v1/unload").status_code == 401
    preset(client)
    assert client.post("/v1/unload", headers=AUTH).json() == {"unloaded": ["preset"]}
    assert client.get("/health").json()["loaded"] is None
    assert preset(client).status_code == 200
    assert app.state.manager.load_log == ["preset", "preset"]
