"""Waveform peaks, so the frontend can draw a clip's real shape without downloading the audio."""
from __future__ import annotations

import json

import numpy as np
import soundfile as sf

POINTS = 64  # the frontend resamples this to however many bars it draws


def compute_peaks(audio: np.ndarray, points: int = POINTS) -> list[int]:
    """The loudest sample in each of `points` equal slices, scaled so the loudest slice is 100."""
    samples = np.abs(np.asarray(audio, dtype=np.float32).reshape(-1))
    if samples.size == 0:
        return [0] * points
    peaks = np.array([s.max() if s.size else 0.0 for s in np.array_split(samples, points)])
    top = peaks.max()
    return [int(round(p)) for p in (peaks / top * 100 if top > 0 else peaks)]


def peaks_for_file(path: str, points: int = POINTS) -> list[int] | None:
    try:
        audio, _rate = sf.read(path, dtype="float32", always_2d=True)
    except Exception:
        return None
    return compute_peaks(audio.mean(axis=1), points)


def dumps(peaks: list[int] | None) -> str | None:
    return json.dumps(peaks, separators=(",", ":")) if peaks is not None else None


def loads(raw: str | None) -> list[int] | None:
    return json.loads(raw) if raw else None
