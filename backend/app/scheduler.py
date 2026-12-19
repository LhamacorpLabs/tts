"""Decides which queue the consumer reads next, so the GPU swaps models as rarely as possible."""
from __future__ import annotations


def pick_kind(counts: dict[str, int], current: str | None, streak: int, max_streak: int) -> str | None:
    """Stay on the loaded model while it has work, up to max_streak jobs in a row, then move to the queue
    with the biggest backlog. Returns None when every queue is empty."""
    waiting = {kind: n for kind, n in counts.items() if n > 0}
    if not waiting:
        return None
    if current in waiting and (streak < max_streak or len(waiting) == 1):
        return current
    others = {kind: n for kind, n in waiting.items() if kind != current}
    if others:
        return max(others, key=others.get)  # type: ignore[arg-type]
    return current if current in waiting else None
