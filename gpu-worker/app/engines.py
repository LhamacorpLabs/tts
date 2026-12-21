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
        gc.collect()
        try:
            import torch
            torch.cuda.empty_cache()
        except Exception:  # torch missing or no CUDA: nothing to free
            pass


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
    """Speech to text. Unlike the speech engines it is not kept loaded: transcribe() loads the model, runs it and
    frees the GPU again, so it only holds memory while a clip is being transcribed."""

    def __init__(self, cfg: dict):
        self.cfg = cfg

    def transcribe(self, path: str) -> tuple[str, str]:
        """(text, detected language code) of the audio file at path."""
        raise NotImplementedError


class FakeTranscriber(Transcriber):
    """Returns a fixed sentence (or the one in the config). For development and tests."""
    loads = 0
    loaded = False

    def transcribe(self, path):
        if self.cfg.get("fail"):
            raise RuntimeError("fake transcriber failure")
        FakeTranscriber.loads += 1
        self.loaded = True
        if self.cfg.get("sleep"):
            time.sleep(self.cfg["sleep"])          # a slow transcription, for testing the time limit
        try:
            return self.cfg.get("text", "This is a fake transcript."), "en"
        finally:
            self.loaded = False                    # offloaded again as soon as the clip is done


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
    def transcribe(self, path):
        from faster_whisper import WhisperModel

        model = WhisperModel(self.cfg.get("model", "small"), device=self.cfg.get("device", "cuda"),
                             compute_type=self.cfg.get("compute_type", "int8"))
        try:
            segments, info = model.transcribe(load_audio_16k(path), vad_filter=True, beam_size=int(self.cfg.get("beam_size", 5)))
            text = " ".join(segment.text.strip() for segment in segments).strip()
            return text, info.language
        finally:
            del model                              # offload: drop the weights from the GPU right away
            gc.collect()
            try:
                import torch
                torch.cuda.empty_cache()
            except Exception:                      # torch missing or no CUDA: nothing more to free
                pass


TRANSCRIBER_CLASSES = {"fake": FakeTranscriber, "whisper": WhisperTranscriber}

ENGINE_CLASSES = {"fake": FakeEngine, "qwen_preset": QwenPresetEngine, "qwen_clone": QwenCloneEngine}


class ModelManager:
    def __init__(self, config: dict):
        self.config = config
        self.presets: list[str] = list(config.get("presets", []))
        self.languages: list[str] = list(config.get("languages", ["English"]))
        self._engines = {kind: ENGINE_CLASSES[spec["engine"]](spec) for kind, spec in config["engines"].items()}
        spec = config.get("transcriber")
        self.transcriber: Transcriber | None = TRANSCRIBER_CLASSES[spec["engine"]](spec) if spec else None
        self.loaded_kind: str | None = None
        self.last_used = 0.0            # monotonic time of the last job; used by unload_if_idle
        self.load_log: list[str] = []   # every load, in order; handy for tests and for spotting thrashing

    @property
    def kinds(self) -> list[str]:
        return list(self._engines)

    def touch(self, now: float) -> None:
        self.last_used = now

    def unload_if_idle(self, now: float, idle_seconds: float) -> bool:
        """Free the GPU when nothing has run for idle_seconds. The next job reloads the model on demand."""
        if self.loaded_kind is None or idle_seconds <= 0 or now - self.last_used < idle_seconds:
            return False
        log.info("unloading %s after %.0fs idle", self.loaded_kind, now - self.last_used)
        self._engines[self.loaded_kind].unload()
        self.loaded_kind = None
        return True

    def engine_for(self, kind: str) -> Engine:
        if self.loaded_kind != kind:
            if self.loaded_kind is not None:
                log.info("unloading %s", self.loaded_kind)
                self._engines[self.loaded_kind].unload()
                self.loaded_kind = None
            log.info("loading %s", kind)
            self._engines[kind].load()
            self.loaded_kind = kind
            self.load_log.append(kind)
        return self._engines[kind]
