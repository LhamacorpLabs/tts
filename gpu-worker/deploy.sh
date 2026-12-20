#!/usr/bin/env bash
# Build and (re)deploy the GPU worker on this server.
#
#   ./deploy.sh              pull the latest code, build the app image, restart the worker
#   ./deploy.sh --base       also rebuild the base image (PyTorch etc.); slow, only needed when
#                            Dockerfile.base, requirements.txt or constraints.txt changed
#   ./deploy.sh --no-pull    skip "git pull" (deploy what is checked out)
#
# The base image is built automatically if it does not exist yet (first run).
set -euo pipefail

cd "$(dirname "$0")"

BASE_IMAGE=lhamacorp/tts-gpu-worker:base
REBUILD_BASE=false
PULL=true
for arg in "$@"; do
  case "$arg" in
    --base) REBUILD_BASE=true ;;
    --no-pull) PULL=false ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 1 ;;
  esac
done

[ -f .env ] || { echo "Missing gpu-worker/.env: copy .env.example and set WORKER_TOKEN." >&2; exit 1; }

if [ "$PULL" = true ]; then
  echo "==> Pulling the latest code"
  git pull --ff-only
fi

if [ "$REBUILD_BASE" = true ] || ! docker image inspect "$BASE_IMAGE" >/dev/null 2>&1; then
  echo "==> Building the base image ($BASE_IMAGE)"
  docker build -f Dockerfile.base -t "$BASE_IMAGE" .
fi

echo "==> Building and starting the worker"
docker compose up -d --build

echo "==> Waiting for /health"
for _ in $(seq 1 60); do
  if curl -fsS http://localhost:9000/health >/dev/null 2>&1; then
    echo "Worker is up."
    docker image prune -f >/dev/null
    exit 0
  fi
  sleep 2
done

echo "Worker did not become healthy in 2 minutes. Recent logs:" >&2
docker compose logs --tail 50 >&2
exit 1
