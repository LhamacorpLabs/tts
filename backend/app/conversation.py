"""A conversation is one job whose script holds several lines, each with its own voice.

The script is stored as JSON: {"gap": seconds between lines, "lines": [{"kind", "voice", "label", "text", "instruct",
"span"}]}. `span` is added once the audio exists: where the line starts and ends, as fractions of the whole clip, so it
still holds after an effect changes the speed."""
from __future__ import annotations

MAX_GAP_SECONDS = 1.5
MAX_LABEL_NAMES = 3


def label(lines: list[dict]) -> str:
    """Who is in it, e.g. "aiden, ryan" or "aiden, ryan, vivian +2". It also names downloads, so it stays short."""
    names = list(dict.fromkeys(line["label"] for line in lines))
    shown = ", ".join(names[:MAX_LABEL_NAMES])
    return f"{shown} +{len(names) - MAX_LABEL_NAMES}" if len(names) > MAX_LABEL_NAMES else shown


def transcript(lines: list[dict]) -> str:
    """The script as readable "Name: words" lines: what search, copy and share pages show."""
    return "\n".join(f"{line['label']}: {' '.join(line['text'].split())}" for line in lines)
