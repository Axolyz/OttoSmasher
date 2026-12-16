"""Shared mono rendering and seam offsets for audition, HiFiShifter and UTAU."""

import math
from dataclasses import dataclass

import numpy as np
from scipy.signal import resample_poly

from ..core.errors import CoreError


@dataclass
class VoiceMix:
    pcm: np.ndarray
    rate: int
    offsets: list[int]
    tracks: list[np.ndarray]

    def seam(self, right: int) -> tuple[int, int]:
        """Actual overlap [start, end) in output frames. right is zero based."""
        if not 1 <= right < len(self.tracks):
            raise CoreError("voice-library-invalid", reason="parts")
        return self.offsets[right], self.offsets[right - 1] + len(self.tracks[right - 1])

    def markers(self, parts, timing=None):
        """Resolve the two unpadded file times from the actual resampled tracks."""
        if timing is None:
            i = len(parts) - 1
            timing = {}
        else:
            i = timing.get("part")
            if (type(i) is not int or not 0 <= i < len(parts)
                    or not timing.get("takeId") or timing["takeId"] != parts[i].get("takeId")):
                raise CoreError("voice-library-invalid", reason="anchor")
        target = parts[i].get("raw", parts[i])
        offset = self.offsets[i] / self.rate
        beat = offset + (target["onset"] - target["start"]) + timing.get("beatMs", 0) / 1000
        fixed = offset + (target["fixed"] - target["start"]) + timing.get("fixedMs", 0) / 1000
        if not 0 <= beat <= fixed < len(self.pcm) / self.rate:
            raise CoreError("voice-library-invalid", reason="markers")
        return beat, fixed

    def waveform(self):
        result = []
        for offset, track in zip(self.offsets, self.tracks, strict=True):
            step = max(1, math.ceil(len(track) / 640))
            peaks = np.maximum.reduceat(np.abs(track), np.arange(0, len(track), step))
            result.append(dict(offset=offset, frames=len(track), peaks=peaks.tolist()))
        return result


def mix_parts(parts, read):
    rate = 44100
    decoded = []
    for p in parts:
        pcm, sr = read(p)
        if not len(pcm):
            raise CoreError("voice-library-invalid", reason="range")
        mono = np.asarray(pcm, dtype=np.float32).mean(axis=1)
        divisor = math.gcd(sr, rate)
        decoded.append(resample_poly(mono, rate // divisor, sr // divisor) * 10 ** (p.get("gainDb", 0) / 20))
    offsets = [0]
    out = decoded[0]
    for pcm, p in zip(decoded[1:], parts[1:]):
        n = min(round(rate * p.get("joinMs", 0) / 1000), len(out), len(pcm))
        offsets.append(len(out) - n)
        if n:
            blend = np.arange(n, dtype=np.float32) / n
            out = np.concatenate((out[:-n], out[-n:] * (1 - blend) + pcm[:n] * blend, pcm[n:]))
        else:
            out = np.concatenate((out, pcm))
    return VoiceMix(np.clip(out, -1, 1)[:, None], rate, offsets, decoded)
