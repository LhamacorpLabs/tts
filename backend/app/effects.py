"""CPU audio effects. They run on the stored raw audio of a finished job, so moving a slider never touches the GPU
and the original is never modified."""
from __future__ import annotations

import io

import numpy as np
import soundfile as sf
from pedalboard import (Compressor, HighpassFilter, HighShelfFilter, Limiter, LowpassFilter, LowShelfFilter,
                        Pedalboard, Reverb, time_stretch)
from pydantic import BaseModel, Field


class Effects(BaseModel):
    """Every field defaults to 'off', so an empty object returns the audio unchanged."""
    speed: float = Field(1.0, ge=0.5, le=2.0, description="Playback speed; pitch is kept.")
    pitch: float = Field(0.0, ge=-12, le=12, description="Semitones.")
    bass: float = Field(0.0, ge=-12, le=12, description="Low shelf gain in dB (below 200 Hz).")
    treble: float = Field(0.0, ge=-12, le=12, description="High shelf gain in dB (above 4 kHz).")
    reverb: float = Field(0.0, ge=0, le=1, description="Wet amount; 0 is dry.")
    room_size: float = Field(0.5, ge=0, le=1)
    compress: bool = False
    telephone: bool = False
    volume: float = Field(0.0, ge=-20, le=10, description="Output gain in dB.")


def apply_effects(audio: np.ndarray, rate: int, fx: Effects) -> np.ndarray:
    """audio: mono float32 in [-1, 1]. Returns mono float32, limited so it cannot clip."""
    x = np.asarray(audio, dtype=np.float32).reshape(1, -1)
    if fx.speed != 1.0 or fx.pitch != 0.0:
        x = time_stretch(x, rate, stretch_factor=fx.speed, pitch_shift_in_semitones=fx.pitch)
    chain = []
    if fx.telephone:
        chain += [HighpassFilter(300), LowpassFilter(3400)]
    if fx.bass:
        chain.append(LowShelfFilter(cutoff_frequency_hz=200, gain_db=fx.bass))
    if fx.treble:
        chain.append(HighShelfFilter(cutoff_frequency_hz=4000, gain_db=fx.treble))
    if fx.compress:
        chain.append(Compressor(threshold_db=-20, ratio=3))
    if fx.reverb:
        chain.append(Reverb(room_size=fx.room_size, wet_level=fx.reverb * 0.5, dry_level=1 - fx.reverb * 0.3))
    chain.append(Limiter(threshold_db=-1))
    x = Pedalboard(chain)(x, rate)
    x = x * np.float32(10 ** (fx.volume / 20))
    return np.clip(x[0], -1.0, 1.0)


def render_wav(path: str, fx: Effects) -> bytes:
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    out = apply_effects(audio.mean(axis=1), rate, fx)
    buffer = io.BytesIO()
    sf.write(buffer, out, rate, format="WAV", subtype="PCM_16")
    return buffer.getvalue()


def to_mp3(path: str) -> bytes:
    audio, rate = sf.read(path, dtype="float32", always_2d=True)
    buffer = io.BytesIO()
    sf.write(buffer, audio, rate, format="MP3")          # stereo (music) stays stereo
    return buffer.getvalue()
