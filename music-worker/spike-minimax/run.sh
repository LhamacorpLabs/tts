#!/usr/bin/env bash
# Build the test image and run it. Arguments go to try_minimax.py; see README.md.
set -euo pipefail
cd "$(dirname "$0")"
docker build -t minimax-spike .
mkdir -p data
docker run --rm --gpus all -e HF_TOKEN --shm-size=2g -v "$PWD/data:/data" minimax-spike "$@"
