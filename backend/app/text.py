"""Splits long text into chunks the model handles well, breaking at sentence ends where possible."""
from __future__ import annotations

import re

_SENTENCE_END = re.compile(r"(?<=[.!?…。！？])\s+")
_SOFT_BREAK = re.compile(r"(?<=[,;:，、])\s+")


def split_text(text: str, max_chars: int = 300) -> list[str]:
    paragraphs = [p.strip() for p in re.split(r"\n\s*\n|\n", text) if p.strip()]
    pieces: list[str] = []
    for paragraph in paragraphs:
        pieces.extend(_SENTENCE_END.split(paragraph))

    chunks: list[str] = []
    current = ""
    for piece in pieces:
        for part in _fit(piece.strip(), max_chars):
            if current and len(current) + 1 + len(part) > max_chars:
                chunks.append(current)
                current = part
            else:
                current = f"{current} {part}".strip()
    if current:
        chunks.append(current)
    return chunks


def _fit(piece: str, max_chars: int) -> list[str]:
    """Break one over-long sentence at commas, then at spaces."""
    if len(piece) <= max_chars:
        return [piece] if piece else []
    out: list[str] = []
    for part in _SOFT_BREAK.split(piece):
        if len(part) <= max_chars:
            out.append(part)
            continue
        words, line = part.split(), ""
        for word in words:
            if line and len(line) + 1 + len(word) > max_chars:
                out.append(line)
                line = word
            else:
                line = f"{line} {word}".strip()
        if line:
            out.append(line)
    return out
