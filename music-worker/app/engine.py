"""The music model: MiniMax-Music3, loaded on demand and freed again, and a fake one for tests and development.

It is made for a 12 GB card. The full model needs about 22 GB, so there are two ways to fit it:

    nf4    the 8B language model compressed to 4 bits and kept on the GPU. Faster.
    full   the language model uncompressed, streamed through the GPU layer by layer. Much slower; the reference quality.

The model works in two stages, and only one stage's models are on the card at a time: "compose" (language model and
depth decoder) and then "render" (transformer, condition encoder and vocoder).
"""
from __future__ import annotations

import gc
import logging
import os
import re
from dataclasses import dataclass
from pathlib import Path

import numpy as np

log = logging.getLogger("music")

REPO = "MiniMaxAI/MiniMax-Music3"
FOLDERS = ("language_model", "rvq_depth_decoder", "condition_encoder", "transformer", "vocoder", "tokenizer", "scheduler")
MODELS = ("nf4", "full")
COMPOSE = ("language_model", "rvq_depth_decoder")


@dataclass(frozen=True)
class MusicRequest:
    style: str
    lyrics: str
    duration: float            # the longest the song may be: the model can end it sooner
    instrumental: bool
    seed: int
    model: str = "nf4"
    steps: int = 30            # flow matching steps of the render stage
    guidance: float = 1.7      # and how strongly it follows what was composed


def model_inputs(request: MusicRequest) -> tuple[str, str]:
    """The description and lyrics as the model takes them. It has no instrumental switch: it has to be told, and it
    needs lyrics, which for an instrumental are only section tags."""
    style, lyrics = request.style.strip(), request.lyrics.strip()
    if request.instrumental:
        tags = [line for line in lyrics.split("\n") if re.fullmatch(r"\s*\[[^\]]*\]\s*", line)]
        lyrics = "\n".join(tags) or "[intro]\n[instrumental]\n[outro]"
        style = f"{style.rstrip('.')}. Instrumental, no vocals."
    return style, lyrics or "[instrumental]"


def swap_stages(hooks, model_id, model, execution_device):
    """Which models leave the card when one is about to be used: everything belonging to the other stage."""
    composing = model_id.startswith(COMPOSE)
    return [hook for hook in hooks if hook.model_id.startswith(COMPOSE) != composing]


class Engine:
    """generate() returns (samples x channels, sample rate). It loads what the request needs first."""

    loaded: str | None = None    # which of MODELS is in memory

    def prepare(self) -> None:
        """Fetch whatever has to be downloaded before the first song."""

    def load(self, model: str) -> None:
        raise NotImplementedError

    def unload(self) -> None:
        raise NotImplementedError

    def generate(self, request: MusicRequest) -> tuple[np.ndarray, int]:
        raise NotImplementedError


class FakeEngine(Engine):
    """A stereo tone of the requested length. No GPU, no downloads."""

    def __init__(self):
        self.loads: list[str] = []

    def load(self, model):
        if self.loaded != model:
            self.loads.append(model)
            self.loaded = model

    def unload(self):
        self.loaded = None

    def generate(self, request):
        if "boom" in request.style:
            raise RuntimeError("fake engine failure")
        self.load(request.model)
        rate = 8000
        t = np.arange(int(rate * request.duration)) / rate
        tone = (0.2 * np.sin(2 * np.pi * 220 * t)).astype(np.float32)
        return np.stack([tone, tone], axis=1), rate


class MiniMaxEngine(Engine):
    def __init__(self, model_dir: str | None = None, device: str | None = None):
        # MUSIC_MODEL_DIR: a local copy of the model. MUSIC_DEVICE=cpu is only for checking the code with a tiny one.
        self.model_dir = model_dir or os.environ.get("MUSIC_MODEL_DIR") or None
        self.device = device or os.environ.get("MUSIC_DEVICE", "cuda")
        self._pipe = None

    def prepare(self):
        if not self.model_dir:
            from huggingface_hub import snapshot_download

            self.model_dir = snapshot_download(REPO, allow_patterns=[f"{folder}/*" for folder in FOLDERS])

    def load(self, model):
        if self.loaded == model:
            return
        self.unload()
        self.prepare()
        try:
            self._pipe = self._build(Path(self.model_dir), model)
        except BaseException:
            self.unload()                          # half a model must not stay on the card
            raise
        self.loaded = model

    def _build(self, model_dir: Path, model: str):
        import torch
        from diffusers import (ComponentsManager, FlowMatchEulerDiscreteScheduler, MiniMaxMusic3ConditionEncoder,
                               MiniMaxMusic3RVQDepthDecoder, MiniMaxMusic3Transformer1DModel, MiniMaxMusic3Vocoder)
        from diffusers.hooks import apply_group_offloading
        from diffusers.modular_pipelines import MiniMaxMusic3Blocks
        from transformers import BitsAndBytesConfig, Qwen2Tokenizer, Qwen3ForCausalLM

        def part(cls, folder, **kwargs):
            log.info("loading %s", folder)
            return cls.from_pretrained(model_dir, subfolder=folder, **kwargs)

        options: dict = {"dtype": torch.bfloat16}
        if model == "nf4":
            options["quantization_config"] = BitsAndBytesConfig(
                load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16)
            options["device_map"] = {"": 0}
        components = {
            "language_model": part(Qwen3ForCausalLM, "language_model", **options),
            "rvq_depth_decoder": part(MiniMaxMusic3RVQDepthDecoder, "rvq_depth_decoder", torch_dtype=torch.bfloat16),
            "condition_encoder": part(MiniMaxMusic3ConditionEncoder, "condition_encoder", torch_dtype=torch.bfloat16),
            "transformer": part(MiniMaxMusic3Transformer1DModel, "transformer", torch_dtype=torch.bfloat16),
            "vocoder": part(MiniMaxMusic3Vocoder, "vocoder", torch_dtype=torch.bfloat16),
            "tokenizer": part(Qwen2Tokenizer, "tokenizer"),
            "scheduler": part(FlowMatchEulerDiscreteScheduler, "scheduler"),
        }
        manager = ComponentsManager()
        pipe = MiniMaxMusic3Blocks().init_pipeline(components_manager=manager)
        pipe.update_components(**components)
        if self.device == "cuda":
            manager.enable_auto_cpu_offload(device="cuda", offload_strategy=swap_stages)
            if model == "full":
                apply_group_offloading(components["language_model"], onload_device=torch.device("cuda"),
                                       offload_type="leaf_level", use_stream=True, low_cpu_mem_usage=True)
        return pipe

    def unload(self):
        self._pipe = None
        self.loaded = None
        gc.collect()
        try:
            import torch
            torch.cuda.empty_cache()
        except Exception:                          # torch missing or no CUDA: nothing to free
            pass

    def generate(self, request):
        import torch

        self.load(request.model)
        style, lyrics = model_inputs(request)
        # Set in place: adding a component would put the offloading back to the library's default.
        self._pipe.guider.guidance_scale = request.guidance
        audio = self._pipe(prompt=style, lyrics=lyrics, audio_duration=request.duration,
                           num_inference_steps=request.steps,
                           generator=torch.Generator(self.device).manual_seed(request.seed), output="audios")[0]
        audio = np.asarray(audio, dtype=np.float32).T          # the model gives channels x samples
        return np.clip(audio, -1.0, 1.0), int(self._pipe.sampling_rate)
