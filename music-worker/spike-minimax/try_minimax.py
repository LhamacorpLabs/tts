"""Try MiniMax-Music3 on a 12 GB card (RTX 4070) before deciding whether the music worker should use it.

Two ways to fit it, as the full model needs about 22 GB:
  nf4   the 8B language model compressed to 4 bits and kept on the GPU. Faster.
  full  the language model uncompressed, streamed through the GPU layer by layer. Much slower; the reference quality.
The other models are moved between system RAM and the GPU as needed.

Writes one WAV per song and report-<mode>.json with times and GPU memory use.
"""
from __future__ import annotations

import argparse
import json
import re
import threading
import time
from pathlib import Path

REPO = "MiniMaxAI/MiniMax-Music3"
FOLDERS = ("language_model", "rvq_depth_decoder", "condition_encoder", "transformer", "vocoder", "tokenizer", "scheduler")
GB = 1024**3

SONGS = {
    "metal": (
        "Genre: industrial metal, video game combat soundtrack. BPM: 150. Key: D minor. Dark, aggressive, relentless. "
        "Instrumental, no vocals. "
        "Arrangement: down-tuned 8-string guitars with palm-muted chugging riffs, distorted synth bass, pounding double "
        "kick drums; a dark synth intro, a slow crushing breakdown, and a fast climax.",
        "[intro]\n[instrumental]\n[solo]\n[outro]",
    ),
    "vocals": (
        "Genre: alternative rock. BPM: 120. Key: E minor. Restrained verse, big open chorus. "
        "Vocals: warm female lead, natural and close, slightly husky, light harmonies in the chorus. "
        "Arrangement: clean electric guitar in the verse, overdriven guitars, bass and live drums in the chorus.",
        "[verse]\nThe streetlights hum above the empty road\nI keep your letter folded in my coat\n"
        "[chorus]\nAnd if the morning finds me far from here\nI'll keep on driving till the sky is clear",
    ),
}


class PeakMemory:
    """The most memory in use on the card while the block ran, other programs included (as nvidia-smi shows it)."""

    def __init__(self, torch):
        self.torch, self.peak, self._stop = torch, 0.0, threading.Event()

    def used(self) -> float:
        if not self.torch.cuda.is_available():
            return 0.0
        free, total = self.torch.cuda.mem_get_info()
        return (total - free) / GB

    def _watch(self):
        while not self._stop.wait(0.2):
            self.peak = max(self.peak, self.used())

    def __enter__(self):
        self.peak = self.used()
        self._thread = threading.Thread(target=self._watch, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, *exc):
        self._stop.set()
        self._thread.join()


def download() -> Path:
    from huggingface_hub import snapshot_download

    return Path(snapshot_download(REPO, allow_patterns=[f"{f}/*" for f in FOLDERS]))


def build(model_dir: Path, mode: str, device: str):
    import torch
    from diffusers import (ComponentsManager, FlowMatchEulerDiscreteScheduler, MiniMaxMusic3ConditionEncoder,
                           MiniMaxMusic3RVQDepthDecoder, MiniMaxMusic3Transformer1DModel, MiniMaxMusic3Vocoder)
    from diffusers.hooks import apply_group_offloading
    from diffusers.modular_pipelines import MiniMaxMusic3Blocks
    from transformers import BitsAndBytesConfig, Qwen2Tokenizer, Qwen3ForCausalLM

    def load(cls, folder, **kwargs):
        print(f"  loading {folder}", flush=True)
        return cls.from_pretrained(model_dir, subfolder=folder, **kwargs)

    options = {"dtype": torch.bfloat16}
    if mode == "nf4":
        options["quantization_config"] = BitsAndBytesConfig(
            load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16)
        options["device_map"] = {"": 0}
    components = {
        "language_model": load(Qwen3ForCausalLM, "language_model", **options),
        "rvq_depth_decoder": load(MiniMaxMusic3RVQDepthDecoder, "rvq_depth_decoder", torch_dtype=torch.bfloat16),
        "condition_encoder": load(MiniMaxMusic3ConditionEncoder, "condition_encoder", torch_dtype=torch.bfloat16),
        "transformer": load(MiniMaxMusic3Transformer1DModel, "transformer", torch_dtype=torch.bfloat16),
        "vocoder": load(MiniMaxMusic3Vocoder, "vocoder", torch_dtype=torch.bfloat16),
        "tokenizer": load(Qwen2Tokenizer, "tokenizer"),
        "scheduler": load(FlowMatchEulerDiscreteScheduler, "scheduler"),
    }
    manager = ComponentsManager()
    pipe = MiniMaxMusic3Blocks().init_pipeline(components_manager=manager)
    pipe.update_components(**components)
    if device == "cuda":
        # The margin is small on purpose: the depth decoder has to sit on the card next to the language model.
        manager.enable_auto_cpu_offload(device="cuda", memory_reserve_margin="1GB")
        if mode == "full":
            apply_group_offloading(components["language_model"], onload_device=torch.device("cuda"),
                                   offload_type="leaf_level", use_stream=True, low_cpu_mem_usage=True)
    return pipe


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--mode", choices=("nf4", "full"), default="nf4")
    parser.add_argument("--songs", nargs="+", choices=tuple(SONGS), default=list(SONGS), help="the built-in songs to make")
    parser.add_argument("--style", help="describe your own song instead of the built-in ones")
    parser.add_argument("--lyrics", help="its lyrics, with \\n between lines; only [tags] means instrumental")
    parser.add_argument("--seconds", type=float, default=30, help="longest length; the model may end sooner")
    parser.add_argument("--seed", type=int, default=7)
    parser.add_argument("--steps", type=int, default=30, help="flow matching steps")
    parser.add_argument("--out", default="/data/out")
    parser.add_argument("--model-dir", type=Path, help="use a local copy of the model instead of downloading it")
    parser.add_argument("--device", choices=("cuda", "cpu"), default="cuda", help="cpu is only for checking the script")
    args = parser.parse_args()
    if args.lyrics and not args.style:
        parser.error("--lyrics needs --style")

    import numpy as np
    import soundfile as sf
    import torch

    if args.device == "cuda" and not torch.cuda.is_available():
        print("No NVIDIA GPU is visible. Start the container with --gpus all.")
        return 1
    if args.style:
        lyrics = (args.lyrics or "[intro]\n[instrumental]\n[outro]").replace("\\n", "\n")
        songs = {"custom": (args.style, lyrics)}
    else:
        songs = {name: SONGS[name] for name in args.songs}

    memory = PeakMemory(torch)
    report = {"mode": args.mode, "card": torch.cuda.get_device_name() if args.device == "cuda" else "cpu",
              "used_before_gb": round(memory.used(), 2), "seed": args.seed, "steps": args.steps, "songs": {}}
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    report_file = out / f"report-{args.mode}.json"

    print("Getting the model (about 30 GB the first time)", flush=True)
    model_dir = args.model_dir or download()
    started = time.monotonic()
    pipe = build(model_dir, args.mode, args.device)
    report["load_seconds"] = round(time.monotonic() - started, 1)

    for name, (style, lyrics) in songs.items():
        print(f"Making '{name}' (up to {args.seconds:g} s)", flush=True)
        entry = {"style": style, "lyrics": lyrics}
        started = time.monotonic()
        try:
            with memory:
                audio = pipe(prompt=style, lyrics=lyrics, audio_duration=args.seconds, num_inference_steps=args.steps,
                             generator=torch.Generator(args.device).manual_seed(args.seed), output="audios")[0]
            audio = np.asarray(audio, dtype=np.float32).T          # the model gives channels x samples
            rate = pipe.sampling_rate
            file = out / f"{name}-{args.mode}-seed{args.seed}.wav"
            sf.write(file, audio, rate, subtype="PCM_16")
            entry.update(ok=True, file=file.name, audio_seconds=round(len(audio) / rate, 1))
        except Exception as exc:                                      # keep going, and put the reason in the report
            entry.update(ok=False, error=f"{type(exc).__name__}: {exc}"[:500])
        entry.update(took_seconds=round(time.monotonic() - started, 1), peak_gpu_gb=round(memory.peak, 2))
        report["songs"][name] = entry
        report_file.write_text(json.dumps(report, indent=2))
        print(json.dumps(entry, indent=2), flush=True)

    print(f"Report: {report_file}")
    return 0 if all(s["ok"] for s in report["songs"].values()) else 1


if __name__ == "__main__":
    raise SystemExit(main())
