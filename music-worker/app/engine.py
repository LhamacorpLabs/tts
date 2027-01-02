"""The music model: ACE-Step 1.5, loaded on demand and freed again, and a fake one for tests and development.

Only models that suit an 8 GB card are offered: the 2B music models and the 0.6B planning model.
"""
from __future__ import annotations

import gc
import logging
import os
from dataclasses import dataclass

import numpy as np

log = logging.getLogger("music")

MODELS = {"turbo": "acestep-v15-turbo", "sft": "acestep-v15-sft"}
STEPS = {"turbo": 8, "sft": 50}
LM_MODEL = "acestep-5Hz-lm-0.6B"


@dataclass(frozen=True)
class MusicRequest:
    style: str
    lyrics: str
    duration: float
    instrumental: bool
    seed: int
    model: str = "turbo"
    use_lm: bool = True          # the planning model
    shift: float = 3.0


class Engine:
    """generate() returns (samples x channels, sample rate). It loads what the request needs first."""

    loaded: str | None = None    # the music model in memory, by its short name

    def load(self, model: str, use_lm: bool) -> None:
        raise NotImplementedError

    def unload(self) -> None:
        raise NotImplementedError

    def generate(self, request: MusicRequest) -> tuple[np.ndarray, int]:
        raise NotImplementedError


class FakeEngine(Engine):
    """A stereo tone of the requested length. No GPU, no downloads."""

    def __init__(self):
        self.loads: list[tuple[str, bool]] = []
        self._lm = False

    def load(self, model, use_lm):
        if self.loaded != model or (use_lm and not self._lm):
            self.loads.append((model, use_lm))
            self.loaded, self._lm = model, use_lm

    def unload(self):
        self.loaded, self._lm = None, False

    def generate(self, request):
        if "boom" in request.style:
            raise RuntimeError("fake engine failure")
        self.load(request.model, request.use_lm)
        rate = 8000
        t = np.arange(int(rate * request.duration)) / rate
        tone = (0.2 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
        return np.stack([tone, tone], axis=1), rate


class AceStepEngine(Engine):
    """ACE-Step chooses the precision for the card itself (fp16 before Ampere, such as a GTX 1070). MUSIC_PRECISION=fp32
    forces the music model to fp32 if that makes noise. Weights wait in system RAM and move to the GPU while in use."""

    def __init__(self):
        self.int8 = os.environ.get("MUSIC_INT8", "true").strip().lower() not in ("0", "false", "no", "off")
        self.fp32 = os.environ.get("MUSIC_PRECISION", "").strip().lower() == "fp32"
        self._music = None
        self._lm = None

    def load(self, model, use_lm):
        import torch
        from acestep.handler import AceStepHandler
        from acestep.llm_inference import LLMHandler
        from acestep.model_downloader import ensure_lm_model, ensure_main_model, get_checkpoints_dir

        checkpoints = get_checkpoints_dir()
        if self.loaded != model:
            self.unload()
            success, message = ensure_main_model(checkpoints)
            if not success:
                raise RuntimeError(f"Could not download the models: {message}")
            music = AceStepHandler()
            if self.fp32:
                # ACE-Step has no setting for this.
                original = music._load_main_model_from_checkpoint

                def load_fp32(**kwargs):
                    music.dtype = torch.float32
                    return original(**kwargs)

                music._load_main_model_from_checkpoint = load_fp32
                music._get_vae_dtype = lambda device=None: torch.float32
            message, success = music.initialize_service(
                project_root=str(checkpoints.parent), config_path=MODELS[model], device="cuda", offload_to_cpu=True,
                offload_dit_to_cpu=True, quantization="int8_weight_only" if self.int8 else None)
            if not success:
                raise RuntimeError(message)
            log.info("%s", message)
            self._music, self.loaded = music, model
        if use_lm and self._lm is None:
            success, message = ensure_lm_model(LM_MODEL, checkpoints)
            if not success:
                raise RuntimeError(f"Could not download the planning model: {message}")
            lm = LLMHandler()
            # Never fp16: it fails with inf/nan while sampling. Cards without bfloat16 need fp32.
            dtype = torch.bfloat16 if torch.cuda.get_device_capability()[0] >= 8 else torch.float32
            message, success = lm.initialize(checkpoint_dir=str(checkpoints), lm_model_path=LM_MODEL, backend="pt",
                                             device="cuda", offload_to_cpu=True, dtype=dtype)
            if not success:
                raise RuntimeError(message)
            self._lm = lm

    def unload(self):
        self._music = self._lm = None
        self.loaded = None
        gc.collect()
        try:
            import torch
            torch.cuda.empty_cache()
        except Exception:                          # torch missing or no CUDA: nothing to free
            pass

    def generate(self, request):
        from acestep.inference import GenerationConfig, GenerationParams, generate_music
        from acestep.llm_inference import LLMHandler

        self.load(request.model, request.use_lm)
        think = request.use_lm
        params = GenerationParams(
            caption=request.style, lyrics=request.lyrics or "[Instrumental]", instrumental=request.instrumental,
            vocal_language="en", duration=request.duration, inference_steps=STEPS[request.model], shift=request.shift,
            seed=request.seed, thinking=think, use_cot_metas=think, use_cot_caption=think, use_cot_language=False)
        # An LM handler that was never initialized is how ACE-Step is told to do without one.
        result = generate_music(self._music, self._lm if think else LLMHandler(), params,
                                GenerationConfig(batch_size=1, use_random_seed=False, seeds=[request.seed]))
        if not result.success:
            raise RuntimeError(result.error or result.status_message)
        audio = result.audios[0]["tensor"].float().numpy().T          # ACE-Step gives channels x samples
        return np.clip(audio, -1.0, 1.0), int(result.audios[0]["sample_rate"])
