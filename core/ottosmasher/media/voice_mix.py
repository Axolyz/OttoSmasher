"""Shared mono rendering and seam offsets for audition, HiFiShifter and UTAU."""

import math

import numpy as np
from scipy.signal import resample_poly


def mix_parts(parts, read):
    rate = 44100
    decoded = []
    for p in parts:
        pcm, sr = read(p)
        mono = np.asarray(pcm, dtype=np.float32).mean(axis=1)
        divisor = math.gcd(sr, rate)
        decoded.append(resample_poly(mono, rate // divisor, sr // divisor) * 10 ** (p.get("gainDb", 0) / 20))
    offsets = [0]
    out, first_join = decoded[0], len(decoded[0])
    for pcm, p in zip(decoded[1:], parts[1:]):
        n = min(round(rate * p.get("joinMs", 0) / 1000), len(out), len(pcm))
        offsets.append(len(out) - n)
        if n:
            blend = np.arange(n, dtype=np.float32) / n
            out = np.concatenate((out[:-n], out[-n:] * (1 - blend) + pcm[:n] * blend, pcm[n:]))
        else:
            out = np.concatenate((out, pcm))
    return np.clip(out, -1, 1)[:, None], rate, first_join, offsets
