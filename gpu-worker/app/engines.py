"""Speech engines and the manager that keeps exactly one of them on the GPU.

Which model backs each kind of job lives in models.yaml, so swapping the 0.6B cloning model for a bigger one is a
config change. The Qwen classes import torch lazily; the fake engine needs nothing, which is what the tests use.
"""
from __future__ import annotations

import gc
import logging
import time
from dataclasses import dataclass
from typing import Callable

import numpy as np

log = logging.getLogger("engines")

Progress = Callable[[int, int], None]


@dataclass(frozen=True)
class SpeechRequest:
    kind: str
    language: str
    speaker: str | None = None      # preset voices
    ref_audio: str | None = None    # cloned voices: path to the reference clip
    ref_text: str | None = None
    instruct: str | None = None


class Engine:
    sample_rate = 24000
    gap_seconds = 0.25

    def __init__(self, cfg: dict):
        self.cfg = cfg

    def load(self) -> None: ...

    def unload(self) -> None: ...

    def _generate_chunk(self, request: SpeechRequest, chunk: str) -> tuple[np.ndarray, int]:
        raise NotImplementedError

    def synthesize(self, request: SpeechRequest, chunks: list[str], progress: Progress) -> tuple[np.ndarray, int]:
        parts: list[np.ndarray] = []
        rate = self.sample_rate
        for index, chunk in enumerate(chunks):
            audio, rate = self._generate_chunk(request, chunk)
            if parts:
                parts.append(np.zeros(int(rate * self.gap_seconds), dtype=np.float32))
            parts.append(audio)
            progress(index + 1, len(chunks))
        return np.concatenate(parts) if parts else np.zeros(0, dtype=np.float32), rate


class FakeEngine(Engine):
    """A tone per chunk, 40 ms per character. For development and tests."""

    def _generate_chunk(self, request, chunk):
        if "hang" in chunk:
            time.sleep(3600)                       # a stuck synthesis, for testing the time limit
        if "boom" in chunk:
            raise RuntimeError("fake engine failure")
        samples = int(self.sample_rate * 0.04 * len(chunk))
        t = np.arange(samples) / self.sample_rate
        return (0.2 * np.sin(2 * np.pi * 220 * t)).astype(np.float32), self.sample_rate


def _to_numpy(wave) -> np.ndarray:
    if hasattr(wave, "detach"):
        wave = wave.detach().cpu().numpy()
    return np.asarray(wave, dtype=np.float32).reshape(-1)


def _free_cuda() -> None:
    gc.collect()
    try:
        import torch
        torch.cuda.empty_cache()
    except Exception:                          # torch missing or no CUDA: nothing to free
        pass


class _QwenBase(Engine):
    model = None

    def load(self) -> None:
        import torch
        from qwen_tts import Qwen3TTSModel

        self.model = Qwen3TTSModel.from_pretrained(
            self.cfg["model"],
            device_map=self.cfg.get("device", "cuda:0"),
            dtype=getattr(torch, self.cfg.get("dtype", "float16")),
            attn_implementation=self.cfg.get("attn", "sdpa"),
        )

    def unload(self) -> None:
        self.model = None
        _free_cuda()


class QwenPresetEngine(_QwenBase):
    def _generate_chunk(self, request, chunk):
        kwargs = {"text": chunk, "language": request.language, "speaker": request.speaker}
        arg = self.cfg.get("instruct_arg")
        if request.instruct:
            if arg:
                kwargs[arg] = request.instruct
            else:
                log.warning("instruct given but 'instruct_arg' is not set in models.yaml; ignoring it")
        wavs, rate = self.model.generate_custom_voice(**kwargs)
        return _to_numpy(wavs[0]), rate


class QwenCloneEngine(_QwenBase):
    def __init__(self, cfg):
        super().__init__(cfg)
        self._prompts: dict[str, object] = {}

    def unload(self) -> None:
        self._prompts.clear()
        super().unload()

    def _prompt(self, request: SpeechRequest):
        key = f"{request.ref_audio}\n{request.ref_text}"
        if key not in self._prompts:
            self._prompts[key] = self.model.create_voice_clone_prompt(ref_audio=request.ref_audio,
                                                                      ref_text=request.ref_text)
        return self._prompts[key]

    def _generate_chunk(self, request, chunk):
        wavs, rate = self.model.generate_voice_clone(text=chunk, language=request.language,
                                                     voice_clone_prompt=self._prompt(request))
        return _to_numpy(wavs[0]), rate


class Transcriber:
    """Speech to text. Like the speech engines it is loaded on demand and freed after its idle time (see
    ModelManager); transcribe() needs it loaded."""

    def __init__(self, cfg: dict):
        self.cfg = cfg

    def load(self) -> None: ...

    def unload(self) -> None: ...

    def transcribe(self, path: str) -> tuple[str, str]:
        """(text, detected language code) of the audio file at path."""
        raise NotImplementedError


class FakeTranscriber(Transcriber):
    """Returns a fixed sentence (or the one in the config). For development and tests."""
    loads = 0
    loaded = False

    def load(self):
        FakeTranscriber.loads += 1
        self.loaded = True

    def unload(self):
        self.loaded = False

    def transcribe(self, path):
        assert self.loaded, "transcribe() called without load()"
        if self.cfg.get("fail"):
            raise RuntimeError("fake transcriber failure")
        if self.cfg.get("sleep"):
            time.sleep(self.cfg["sleep"])          # a slow transcription, for testing the time limit
        return self.cfg.get("text", "This is a fake transcript."), "en"


WHISPER_RATE = 16000


def load_audio_16k(path: str) -> np.ndarray:
    """The clip as the mono 16 kHz float32 array Whisper wants. faster-whisper would decode a file path with PyAV, and
    PyAV 19 removed an argument faster-whisper still passes (`TypeError: open() got an unexpected keyword argument
    'metadata_errors'`), so the worker decodes the clip itself (soundfile, which it already uses) and hands over the
    samples. This also keeps transcription independent of whichever PyAV version pip picks."""
    import soundfile as sf

    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if rate != WHISPER_RATE:
        try:
            import torch
            import torchaudio.functional as F
            audio = F.resample(torch.from_numpy(audio), rate, WHISPER_RATE).numpy()
        except Exception:                          # no torchaudio (tests, CPU-only dev): plain interpolation
            n = max(1, round(len(audio) * WHISPER_RATE / rate))
            audio = np.interp(np.linspace(0, len(audio) - 1, n), np.arange(len(audio)), audio)
    return np.ascontiguousarray(audio, dtype=np.float32)


class WhisperTranscriber(Transcriber):
    model = None

    def load(self) -> None:
        from faster_whisper import WhisperModel

        self.model = WhisperModel(self.cfg.get("model", "small"), device=self.cfg.get("device", "cuda"),
                                  compute_type=self.cfg.get("compute_type", "int8"))

    def unload(self) -> None:
        self.model = None                          # drop the weights from the GPU
        _free_cuda()

    def transcribe(self, path):
        segments, info = self.model.transcribe(load_audio_16k(path), vad_filter=True,
                                              beam_size=int(self.cfg.get("beam_size", 5)))
        return " ".join(segment.text.strip() for segment in segments).strip(), info.language


TRANSCRIBER_CLASSES = {"fake": FakeTranscriber, "whisper": WhisperTranscriber}

ENGINE_CLASSES = {"fake": FakeEngine, "qwen_preset": QwenPresetEngine, "qwen_clone": QwenCloneEngine}

GB = 1024 ** 3
# Rough VRAM each model needs once loaded, used to decide whether it fits next to what is already there. They are
# estimates: set `vram_gb` per model in models.yaml after reading the "GB free" log line that follows each load.
DEFAULT_VRAM_GB = {"qwen_preset": 5.0, "qwen_clone": 5.0, "whisper": 0.8, "fake": 0.0}
TRANSCRIBE = "transcribe"                  # the manager's name for the speech-to-text model
DEFAULT_TRANSCRIBE_IDLE = 60.0


class GpuMemory:
    """What the manager needs to know about the card. It reports the whole device, so memory held by other services
    on the same GPU (an Ollama model, say) counts as used. Every method may answer None when it cannot tell."""

    def total_bytes(self) -> int | None:
        return None

    def free_bytes(self) -> int | None:
        return None

    def cap_share(self, fraction: float) -> None:
        """Never let this process's PyTorch allocations grow past this share of the card."""

    def trim(self) -> None:
        """Hand back the memory PyTorch keeps cached after a job: it is free for this process, but the card reports it
        as used."""


class TorchGpu(GpuMemory):
    def _cuda(self):
        try:
            import torch
            return torch if torch.cuda.is_available() else None
        except Exception:                      # torch missing: no GPU to look after
            return None

    def total_bytes(self):
        torch = self._cuda()
        return torch.cuda.mem_get_info()[1] if torch else None

    def free_bytes(self):
        torch = self._cuda()
        return torch.cuda.mem_get_info()[0] if torch else None

    def cap_share(self, fraction):
        torch = self._cuda()
        if torch:
            torch.cuda.set_per_process_memory_fraction(max(0.05, min(1.0, fraction)))

    def trim(self):
        torch = self._cuda()
        if torch:
            torch.cuda.empty_cache()


class ModelManager:
    """Loads the models on demand and frees each one after its own idle time. Three models: the preset and clone
    speech engines (never both at once) and the transcriber, which can sit next to one of them.

    `reserve_gb` is the VRAM always left to other services on the card. It is enforced twice (the cap can be turned
    off with `hard_cap: false`, which leaves only the fit check): PyTorch is capped to
    the rest of the card, and before a model loads, idle models are unloaded (least recently used first) until the
    new one fits with the reserve to spare. A model that is still too big is loaded anyway and may fail with an
    out-of-memory error, which the worker reports in plain words."""

    def __init__(self, config: dict, *, default_idle: float = 300.0, clock: Callable[[], float] = time.monotonic,
                 gpu: GpuMemory | None = None, reserve_gb: float | None = None, hard_cap: bool | None = None):
        self.config = config
        self.presets: list[str] = list(config.get("presets", []))
        self.languages: list[str] = list(config.get("languages", ["English"]))
        engines = config["engines"]
        self._engines = {kind: ENGINE_CLASSES[spec["engine"]](spec) for kind, spec in engines.items()}
        spec = config.get("transcriber")
        self.transcriber: Transcriber | None = TRANSCRIBER_CLASSES[spec["engine"]](spec) if spec else None
        self._models: dict[str, Engine | Transcriber] = dict(self._engines)
        specs = dict(engines)
        if self.transcriber:
            self._models[TRANSCRIBE] = self.transcriber
            specs[TRANSCRIBE] = spec
        self.idle = {name: float(s.get("idle_seconds", DEFAULT_TRANSCRIBE_IDLE if name == TRANSCRIBE else default_idle))
                     for name, s in specs.items()}
        self.vram_gb = {name: float(s.get("vram_gb", DEFAULT_VRAM_GB.get(s["engine"], 0.0))) for name, s in specs.items()}
        self.clock = clock
        self.gpu = gpu or GpuMemory()
        gpu_cfg = config.get("gpu") or {}
        self.reserve_gb = float(reserve_gb if reserve_gb is not None else gpu_cfg.get("reserve_gb", 0))
        # Without the hard cap, only the fit check at load time protects the reserve: a running model may use the free
        # memory (and grow into another service's) instead of failing with an out-of-memory error at the cap.
        self.hard_cap = bool(hard_cap if hard_cap is not None else gpu_cfg.get("hard_cap", True))
        self._used: dict[str, float] = {}      # loaded model -> time it was last used (self.clock)
        self._capped = False
        self.load_log: list[str] = []          # every load, in order; handy for tests and for spotting thrashing

    @property
    def kinds(self) -> list[str]:
        return list(self._engines)

    @property
    def loaded_models(self) -> list[str]:
        return list(self._used)

    @property
    def loaded_kind(self) -> str | None:
        """The speech model on the GPU (the transcriber is not a kind)."""
        return next((name for name in self._used if name in self._engines), None)

    @property
    def idle_check_seconds(self) -> float:
        """The shortest idle limit: how often the unloader should look."""
        limits = [v for v in self.idle.values() if v > 0]
        return min(limits) if limits else 0.0

    def vram(self) -> dict | None:
        total, free = self.gpu.total_bytes(), self.gpu.free_bytes()
        if total is None or free is None:
            return None
        return {"total_gb": round(total / GB, 2), "free_gb": round(free / GB, 2), "reserve_gb": self.reserve_gb,
                "hard_cap": self.hard_cap}

    def touch(self, name: str, now: float | None = None) -> None:
        if name in self._used:
            self._used[name] = self.clock() if now is None else now

    def unload_idle(self, now: float) -> list[str]:
        """Free every model that nothing has used for its idle time. The next request reloads it on demand."""
        freed = []
        for name, last in list(self._used.items()):
            if self.idle[name] > 0 and now - last >= self.idle[name]:
                log.info("unloading %s after %.0fs idle", name, now - last)
                self._unload(name)
                freed.append(name)
        return freed

    def unload_all(self) -> list[str]:
        """Free every model, so another service on the card can use it. The next request loads again."""
        freed = list(self._used)
        for name in freed:
            self._unload(name)
        self.gpu.trim()
        return freed

    def engine_for(self, kind: str) -> Engine:
        self._ensure(kind)
        return self._engines[kind]

    def transcriber_for(self) -> Transcriber:
        self._ensure(TRANSCRIBE)
        return self.transcriber

    # --- loading and freeing ---------------------------------------------------------------------------------

    def _unload(self, name: str) -> None:
        self._models[name].unload()
        self._used.pop(name, None)

    def _free_gb(self) -> float | None:
        free = self.gpu.free_bytes()
        return None if free is None else free / GB

    def _ensure(self, name: str) -> None:
        if name in self._used:
            return
        if name in self._engines:                       # one speech model at a time: a different kind takes its place
            for other in [n for n in self._used if n in self._engines]:
                log.info("unloading %s to make room for %s", other, name)
                self._unload(other)
        if self.reserve_gb > 0:
            if self.hard_cap:
                self._cap_once()
            need = self.vram_gb[name] + self.reserve_gb
            trimmed = False
            while self._used and (free := self._free_gb()) is not None and free < need:
                if not trimmed:
                    # What PyTorch caches after a job counts as used on the card but is free for us: give it back and
                    # look again before evicting a model that may fit after all.
                    trimmed = True
                    self.gpu.trim()
                    continue
                victim = min(self._used, key=self._used.get)       # least recently used
                log.info("only %.1f GB free and %s needs %.1f with the %.1f GB reserve: unloading %s",
                         free, name, need, self.reserve_gb, victim)
                self._unload(victim)
        log.info("loading %s", name)
        self._models[name].load()
        self._used[name] = self.clock()
        self.load_log.append(name)
        free = self._free_gb()
        if free is not None:
            log.info("loaded %s: %.1f GB free on the GPU (reserve %.1f GB)%s", name, free, self.reserve_gb,
                     "" if free >= self.reserve_gb else " - BELOW THE RESERVE, other services may run short")

    def _cap_once(self) -> None:
        if self._capped:
            return
        total = self.gpu.total_bytes()
        if total:
            self.gpu.cap_share(max(0.0, total - self.reserve_gb * GB) / total)
            self._capped = True
