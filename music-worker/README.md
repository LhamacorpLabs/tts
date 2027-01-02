# TTS music worker

A thin HTTP service that makes songs with [MiniMax-Music3](https://huggingface.co/MiniMaxAI/MiniMax-Music3) on the GPU
server. It is separate from the [speech worker](../gpu-worker/README.md): its own image, dependencies and port (9001).

## Requirements

- An NVIDIA GPU with 12 GB (an RTX 4070) with the NVIDIA Container Toolkit. It will not fit an 8 GB card.
- About 32 GB of system RAM: models that are not on the GPU wait there.
- About 45 GB of disk for the image and the models. The models (about 30 GB) download when the worker first starts;
  until then `/health` answers 503 and songs wait in the queue.

The full model needs about 22 GB of GPU memory, so each song picks one of two ways to fit it:

- `nf4`: the 8B language model compressed to 4 bits. Faster.
- `full`: uncompressed, streamed through the GPU layer by layer. Much slower, the reference quality.

The license lets anyone use the model, but a commercial product must show "MiniMax-Music3" in its interface, and needs
MiniMax's permission above 20 million USD of yearly revenue.

## Run

1. `cp .env.example .env` and set `WORKER_TOKEN` to the speech worker's token.
2. `docker compose up -d --build`
3. `curl localhost:9001/health`
4. In the app, open **GPUs**, edit the worker on the same card and set its **Music address** to `http://HOST:9001`.
   The backend needs `MUSIC_ENABLED=true`.

The speech worker on that card must be up to date too: before a song, the backend asks it to free the GPU
(`POST /v1/unload`).

## Try it without the backend

    curl -H "Authorization: Bearer $TOKEN" localhost:9001/v1/generate -H "Content-Type: application/json" \
      -d '{"style": "industrial metal, heavy riffs", "instrumental": true, "duration": 30}' -o song.wav

## Test

    pip install -r requirements-test.txt
    pytest
