#!/usr/bin/env bash
# Upload cloned voices from a folder of NAME.wav + NAME.txt pairs (the .txt holds the exact words spoken).
#
#   TOKEN=<login token> ./import-voices.sh <folder> <backend-url> --i-have-permission
#
# TOKEN: in the app's browser tab, dev tools > Storage/Application > Local Storage > tts.session > "token".
# Voices already in your library with the same name are skipped, so re-running is safe.
set -u

usage() { echo "Usage: TOKEN=<login token> $0 <folder> <backend-url> --i-have-permission" >&2; exit 2; }

[ $# -ge 3 ] || usage
dir=$1; backend=${2%/}; flag=$3
[ "$flag" = "--i-have-permission" ] || {
  echo "Cloning needs consent. Re-run with --i-have-permission to confirm that each voice is your own, or that" >&2
  echo "its speaker allowed you to clone it. This is recorded against your account, as the checkbox in the app is." >&2
  exit 2
}
[ -n "${TOKEN:-}" ] || { echo "Set TOKEN first (see the comment at the top of this script)." >&2; usage; }
[ -d "$dir" ] || { echo "Not a folder: $dir" >&2; exit 2; }
command -v curl >/dev/null || { echo "curl is required." >&2; exit 2; }

auth="Authorization: Bearer $TOKEN"
existing=$(curl -s -f -H "$auth" "$backend/api/voices") || {
  echo "Could not read $backend/api/voices. Check the backend URL and that TOKEN is current (it expires)." >&2
  exit 1
}

ok=0; skipped=0; failed=0
shopt -s nullglob
for wav in "$dir"/*.wav; do
  name=$(basename "$wav" .wav)
  txt="${wav%.wav}.txt"
  if [ ! -s "$txt" ]; then
    echo "SKIP   $name: no $name.txt next to it (or it is empty)"; skipped=$((skipped + 1)); continue
  fi
  if printf '%s' "$existing" | grep -qF "\"name\":\"$name\""; then
    echo "SKIP   $name: a voice with this name already exists"; skipped=$((skipped + 1)); continue
  fi
  body=$(mktemp)
  code=$(curl -s -o "$body" -w '%{http_code}' -X POST "$backend/api/voices" -H "$auth" \
    -F "name=$name" -F "transcript=<$txt" -F "consent=true" -F "file=@$wav")
  if [ "$code" = "201" ]; then
    echo "OK     $name"; ok=$((ok + 1))
  else
    echo "FAILED $name (HTTP $code): $(head -c 300 "$body")"; failed=$((failed + 1))
  fi
  rm -f "$body"
done

echo
echo "Done: $ok uploaded, $skipped skipped, $failed failed."
[ "$failed" -eq 0 ]
