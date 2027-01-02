"""Does ACE-Step work on this card? Loads it one way, makes songs of a few lengths and reports what happened.

Run one configuration per process (run.sh runs them all), so each starts with a clean GPU. The songs and a
report-<name>.json are written to --out. Listen to the songs: the numbers only catch broken or silent audio.
"""
import argparse
import gc
import json
import os
import platform
import re
import threading
import time
import traceback
from pathlib import Path

STYLE = ("aggressive industrial metal, instrumental, heavy down-tuned 8-string guitar riffs, palm-muted chugging, "
         "distorted synth bass, pounding double kick drums, dark demonic atmosphere, video game combat soundtrack, "
         "150 bpm, no vocals")
LM_MODEL = "acestep-5Hz-lm-0.6B"
# Only section tags, so there is nothing to sing: they shape the song.
LYRICS = """[intro - dark synth drone, building tension]
[main riff - heavy palm-muted guitars, full drums]
[breakdown - slow, crushing, half-time]
[build - rising synths, snare roll]
[climax - fast double kick, main riff returns]
[outro - feedback fade]
"""
GB = 1024 ** 3


class MemoryPeak:
    """The most memory in use on the whole card while inside the block, sampled a few times a second."""

    def __init__(self, torch):
        self.torch = torch

    def used(self):
        free, total = self.torch.cuda.mem_get_info()
        return (total - free) / GB

    def __enter__(self):
        self.peak = self.used()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._watch, daemon=True)
        self._thread.start()
        return self

    def _watch(self):
        while not self._stop.wait(0.1):
            self.peak = max(self.peak, self.used())

    def __exit__(self, *_):
        self._stop.set()
        self._thread.join()
        self.peak = round(max(self.peak, self.used()), 2)


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--precision", choices=("fp16", "fp32"), default="fp16",
                        help="fp16 is what ACE-Step picks for this card; fp32 is the fallback if it makes noise")
    parser.add_argument("--no-lm", action="store_true", help="leave the planning model out")
    parser.add_argument("--no-int8", action="store_true", help="do not quantize the music model")
    parser.add_argument("--lengths", default="30,60,120", help="song lengths in seconds")
    parser.add_argument("--out", default="/data/out")
    # Only models that suit the 8 GB card the app will run on.
    parser.add_argument("--dit", choices=("acestep-v15-turbo", "acestep-v15-sft"), default="acestep-v15-turbo",
                        help="music model; both are the same size")
    parser.add_argument("--steps", type=int, help="default: 8 for turbo models, 50 for the others")
    parser.add_argument("--shift", type=float, default=3.0, help="timestep shift; ACE-Step recommends 3 for turbo")
    parser.add_argument("--seed", type=int, default=1)
    parser.add_argument("--style", default=STYLE)
    parser.add_argument("--lyrics", default=LYRICS, help="\\n starts a new line")
    parser.add_argument("--tag", help="added to file names, so that runs do not overwrite each other")
    args = parser.parse_args()
    args.lyrics = args.lyrics.replace("\\n", "\n")
    args.instrumental = not re.sub(r"\[[^\]]*\]", "", args.lyrics).strip()     # no words outside the [tags]
    args.steps = args.steps or (8 if "turbo" in args.dit else 50)
    return args


def main():
    args = parse_args()
    lengths = [int(n) for n in args.lengths.split(",")]
    name = "-".join(filter(None, (
        args.precision, args.dit.removeprefix("acestep-v15-"), "nolm" if args.no_lm else None,
        "noint8" if args.no_int8 else None, args.tag)))
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    report = {"name": name, "songs": [], "error": None,
              "settings": {key: getattr(args, key) for key in
                           ("dit", "no_lm", "steps", "shift", "seed", "style", "lyrics", "instrumental")}}

    def save():
        (out / f"report-{name}.json").write_text(json.dumps(report, indent=2))

    try:
        run(args, lengths, name, out, report, save)
    except BaseException as exc:                    # the report must say why, whatever went wrong
        report["error"] = f"{type(exc).__name__}: {exc}"
        traceback.print_exc()
    save()
    print(json.dumps(report, indent=2))
    ok = not report["error"] and report["songs"] and all(s["ok"] for s in report["songs"])
    raise SystemExit(0 if ok else 1)


def run(args, lengths, name, out, report, save):
    import numpy as np
    import soundfile as sf
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("No GPU in the container. Check the NVIDIA Container Toolkit.")
    memory = MemoryPeak(torch)
    card = torch.cuda.get_device_properties(0)
    report["system"] = {"gpu": card.name, "vram_gb": round(card.total_memory / GB, 2),
                        "capability": f"{card.major}.{card.minor}", "torch": torch.__version__,
                        "kernels": torch.cuda.get_arch_list(), "python": platform.python_version(),
                        "ram_gb": round(os.sysconf("SC_PAGE_SIZE") * os.sysconf("SC_PHYS_PAGES") / GB, 1)}
    report["system"]["used_before_gb"] = round(memory.used(), 2)
    torch.zeros(8, device="cuda").add_(1)          # fails early if this build has no kernels for the card

    from acestep.handler import AceStepHandler
    from acestep.inference import GenerationConfig, GenerationParams, generate_music
    from acestep.llm_inference import LLMHandler
    from acestep.model_downloader import ensure_lm_model, ensure_main_model, get_checkpoints_dir

    checkpoints = get_checkpoints_dir()
    started = time.time()
    for success, message in (ensure_main_model(checkpoints),
                             *([] if args.no_lm else [ensure_lm_model(LM_MODEL, checkpoints)])):
        if not success:
            raise RuntimeError(f"Download failed: {message}")
    report["download_seconds"] = round(time.time() - started, 1)

    music, lm = AceStepHandler(), LLMHandler()
    if args.precision == "fp32":
        # ACE-Step has no setting for this: it chooses fp16 itself on pre-Ampere cards.
        load = music._load_main_model_from_checkpoint

        def load_fp32(**kwargs):
            music.dtype = torch.float32
            return load(**kwargs)

        music._load_main_model_from_checkpoint = load_fp32
        music._get_vae_dtype = lambda device=None: torch.float32

    with memory:
        started = time.time()
        message, success = music.initialize_service(
            project_root=str(checkpoints.parent), config_path=args.dit, device="cuda",
            offload_to_cpu=True, offload_dit_to_cpu=True,
            quantization=None if args.no_int8 else "int8_weight_only")
        if not success:
            raise RuntimeError(message)
        print(message)
        report["quantization"] = music.quantization     # None here without --no-int8 means it was turned off
        if not args.no_lm:
            message, success = lm.initialize(checkpoint_dir=str(checkpoints), lm_model_path=LM_MODEL, backend="pt",
                                             device="cuda", offload_to_cpu=True,
                                             # Never fp16: it fails with inf/nan while sampling. Cards
                                             # without bfloat16 (before Ampere) need fp32.
                                             dtype=torch.bfloat16 if card.major >= 8 else torch.float32)
            if not success:
                raise RuntimeError(message)
            print(message)
        report["load_seconds"] = round(time.time() - started, 1)
    report["load_peak_gb"] = memory.peak
    save()

    # The first length is made twice: the first time includes whatever only happens once.
    for label, seconds in [("cold", lengths[0]), *(("warm", n) for n in lengths)]:
        song = {"run": label, "seconds": seconds, "ok": False}
        report["songs"].append(song)
        params = GenerationParams(caption=args.style, lyrics=args.lyrics, instrumental=args.instrumental,
                                  vocal_language="en", duration=seconds, inference_steps=args.steps,
                                  shift=args.shift, seed=args.seed, thinking=not args.no_lm,
                                  use_cot_metas=not args.no_lm, use_cot_caption=not args.no_lm,
                                  use_cot_language=False)
        torch.cuda.reset_peak_memory_stats()
        with memory:
            started = time.time()
            try:
                result = generate_music(music, lm, params, GenerationConfig(batch_size=1, use_random_seed=False,
                                                                            seeds=[args.seed]))
                if not result.success:
                    song["error"] = result.error or result.status_message
            except Exception as exc:
                traceback.print_exc()
                song["error"] = f"{type(exc).__name__}: {exc}"
            song["took_seconds"] = round(time.time() - started, 1)
        song["peak_gb"] = memory.peak
        song["torch_peak_gb"] = round(torch.cuda.max_memory_reserved() / GB, 2)
        if "error" not in song:
            audio = result.audios[0]["tensor"].float().numpy()          # channels x samples
            rate = result.audios[0]["sample_rate"]
            finite = bool(np.isfinite(audio).all())
            rms = float(np.sqrt(np.mean(np.square(audio)))) if finite else 0.0
            song.update(rate=rate, channels=audio.shape[0], made_seconds=round(audio.shape[1] / rate, 1),
                        finite=finite, rms=round(rms, 4), ok=finite and rms > 0.005)
            if finite:
                path = out / f"{name}-{label}-{seconds}s.wav"
                sf.write(path, np.clip(audio.T, -1, 1), rate, subtype="PCM_16")
                song["file"] = path.name
        save()

    # What stays on the card after unloading inside the same process (decides whether the worker needs a child process).
    del music, lm
    result = None
    gc.collect()
    torch.cuda.empty_cache()
    report["used_after_unload_gb"] = round(memory.used(), 2)


if __name__ == "__main__":
    main()
