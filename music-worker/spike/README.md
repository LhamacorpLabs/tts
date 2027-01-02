# Trying ACE-Step on the GPU server

Phase 0 of [the music plan](../../docs/music-plan.md): find out whether ACE-Step works on the GTX 1070 before writing
the app code. Nothing here is part of the app.

## Before you start

- Stop the speech worker, and anything else using the card, so the memory numbers mean something:
  `docker compose stop` in `gpu-worker/`. Speech jobs wait in the queue until you start it again.
- Free disk space: allow about 30 GB for the image and the model downloads.
- System RAM: at least 16 GB. With CPU offload the weights sit in RAM, and in a CPU-only check the fp32 runs were
  killed for using more than 15 GB. A killed run leaves a report with no songs and no error.
- Hugging Face may rate-limit anonymous downloads, and the fallback mirror is very slow. If that happens, set
  `HF_TOKEN` before running; `run.sh` passes it on.

## Run

    ./run.sh

The first run builds the image and downloads the models. It then tries four configurations.

## What to look at

- `data/out/*.wav`: **listen to them.** The script only catches invalid or near-silent audio.
- `data/out/report-*.json`, for each configuration:

| Field | Meaning |
| --- | --- |
| `songs[].ok` | The audio is valid and not silent |
| `songs[].took_seconds` | Generation time; `cold` is the first song after loading |
| `songs[].peak_gb` | Most memory in use on the card |
| `used_after_unload_gb` | Compare with `system.used_before_gb`: what unloading leaves behind |
| `quantization` | `null` without `--no-int8` means INT8 could not be used |
| `error` | Why a configuration did not run |

The plan goes ahead if a 60 s song takes a few minutes at most and sounds usable.

## Comparing quality

Options after `./run.sh` make one run with those settings. `--tag` keeps files from overwriting each other. Change one
thing at a time and use the same `--seed`, then try a few seeds with the best setting. The app will run on the GTX 1070,
so only models that suit 8 GB are offered, and a result on a bigger card still has to be repeated on it.

    ./run.sh --lengths 60 --tag turbo                              # the baseline
    ./run.sh --lengths 60 --dit acestep-v15-sft                    # 50 steps, slower

By default the songs are instrumental metal. For another style, or to hear vocals, give your own style and lyrics:

    ./run.sh --lengths 60 --tag pop \\
      --style "indie pop, raw natural female vocals, acoustic guitar, drums, live recording" \\
      --lyrics "[verse]\\nMorning light is coming through the blinds\\n[chorus]\\nWe're going somewhere new"

## Clean up

    docker image rm acestep-spike
    sudo rm -rf data
