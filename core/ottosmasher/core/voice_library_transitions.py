"""Acoustic hints shared by pronunciation search and voice library candidates."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np


@dataclass(frozen=True)
class TransitionEvidence:
    issues: tuple[str, ...]
    consonant_start: float | None
    consonant_ms: float | None
    previous_tail_ms: float | None = None
    leading_quiet_ms: float | None = None


def possible_pause(phones, pauses, start, end):
    """A gap in alignment or energy can be a stop closure. Explicit pauses break matching upstream."""
    return (any(b["start"] - a["end"] > 0.03000001 for a, b in zip(phones, phones[1:]))
            or any(p.start < end and p.end > start for p in pauses))


def alignment_issues(phones: list[dict], *, transition: bool) -> tuple[str, ...] | None:
    """Reject inverted boundaries and retain short transition overlaps for review."""
    gaps = [b["start"] - a["end"] for a, b in zip(phones, phones[1:])]
    overlap = 0.010 if transition else 1e-8
    if any(p["end"] <= p["start"] for p in phones) or any(g < -overlap - 1e-8 for g in gaps):
        return None
    return ("boundary-overlap",) if min(gaps, default=0) < -1e-7 else ()


def _runs(mask: np.ndarray) -> list[tuple[int, int]]:
    edges = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    return list(zip(edges[::2], edges[1::2]))


def evidence(phones: list[dict], first: float, target_vowel: bool, pauses, frames) -> TransitionEvidence:
    """Surface acoustic uncertainty without treating a stop closure as a rest."""
    front = phones[0]
    tail = phones[-1]
    has_consonant = len(phones) > (2 if target_vowel else 1)
    c_start = phones[1]["start"]
    c_stop = tail["start"] if target_vowel else tail["end"]
    issues = list(alignment_issues(phones, transition=True) or ())
    # The main index's pauses are hints here: a /k/ closure may also appear as a pause.
    if possible_pause(phones, pauses, first, tail["end"]):
        issues.append("possible-pause")
    if not frames.measured.any():
        return TransitionEvidence(tuple([*issues, "missing-acoustic-evidence"]), None, None)

    time = frames.times
    front_mask = frames.measured & (time >= first) & (time < front["end"])
    reference = frames.energy[front_mask]
    step = float(time[1] - time[0]) if len(time) > 1 else 0
    if step <= 0 or len(reference) < 3 or not np.any(reference > 0):
        return TransitionEvidence(tuple([*issues, "weak-vowel-tail"]), None, None)
    threshold = max(1e-10, float(np.percentile(reference, 70)) * 0.01)
    previous_tail_ms = float(np.count_nonzero(reference > threshold) * step * 1000)
    if previous_tail_ms < 25:
        issues.append("weak-vowel-tail")

    quiet = frames.measured & (frames.energy <= threshold)
    seam = (time >= max(first, front["end"] - 0.025)) & (time < min(tail["end"], c_stop + 0.025))
    if any((end - start) * step >= 0.055 for start, end in _runs(quiet & seam)):
        if "possible-pause" not in issues:
            issues.append("possible-pause")
    if not has_consonant:
        return TransitionEvidence(tuple(issues), None, None, previous_tail_ms)

    inner = (time >= c_start) & (time < c_stop) & frames.measured
    if np.count_nonzero(inner) < max(2, np.count_nonzero((time >= c_start) & (time < c_stop)) * 0.65):
        return TransitionEvidence(tuple([*issues, "missing-acoustic-evidence"]), None, None, previous_tail_ms)
    audible = np.flatnonzero(inner & (frames.energy > threshold))
    if not len(audible):
        return TransitionEvidence(tuple([*issues, "weak-consonant"]), None, 0.0, previous_tail_ms)

    # Look back from the right edge for a sound near the aligned consonant.
    # Keep the complete aligned interval and expose this estimate for review.
    last = audible[-1]
    if c_stop - time[last] > 0.035:
        issues.append("weak-consonant")
        return TransitionEvidence(tuple(issues), None, float(len(audible) * step * 1000), previous_tail_ms)
    first_active = last
    for i in reversed(audible[:-1]):
        if (first_active - i) * step > 0.025:
            break
        first_active = i
    suggested = max(c_start, float(time[first_active] - step / 2))
    if suggested - c_start >= 0.025:
        issues.append("uncertain-consonant-start")
    return TransitionEvidence(tuple(issues), suggested, float(len(audible) * step * 1000),
                              previous_tail_ms, (suggested - c_start) * 1000)
