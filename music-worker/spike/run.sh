#!/usr/bin/env bash
# Try ACE-Step on this server's GPU. Results land in ./data/out. See README.md.
#   ./run.sh                          fp16 and fp32, each with and without the planning model
#   ./run.sh --precision fp16         one configuration (any option of try_acestep.py)
set -euo pipefail
cd "$(dirname "$0")"

docker build -t acestep-spike .
mkdir -p data
run() { docker run --rm --gpus all -e HF_TOKEN --shm-size=2g -v "$PWD/data:/data" acestep-spike "$@"; }

if [ "$#" -gt 0 ]; then
  run "$@"
  exit
fi

for config in "--precision fp16" "--precision fp16 --no-lm" "--precision fp32" "--precision fp32 --no-lm"; do
  echo "==> $config"
  # shellcheck disable=SC2086
  run $config || echo "==> $config did not pass; see data/out"
done
echo "==> Done. Reports and songs are in $PWD/data/out"
