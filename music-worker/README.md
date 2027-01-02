# TTS music worker

A thin HTTP service that makes songs with [ACE-Step 1.5](https://github.com/ACE-Step/ACE-Step-1.5) on the GPU server.
It is separate from the [speech worker](../gpu-worker/README.md): its own image, dependencies and port (9001).

## Requirements

- An NVIDIA GPU (the target is a GTX 1070, 8 GB) with the NVIDIA Container Toolkit, as for the speech worker.
- 16 GB of system RAM or more: the models wait there between jobs.
- About 30 GB of disk for the image and the models, which download on the first song.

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
