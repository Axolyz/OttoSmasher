"""Pitch coverage of search snapshots and explicitly retained recordings."""

from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
from math import ceil, floor

from .voice_library_filters import passes, promising
from .voice_library_phones import VOWELS

# Ordinary Japanese morae. Rare combinations are counted when explicitly requested.
COMMON = frozenset(VOWELS) | {
    f"{head}.{vowel}"
    for head, vowels in (
        ("k", "aiueo"), ("g", "aiueo"), ("s", "aueo"), ("sh", "i"), ("z", "aueo"),
        ("j", "i"), ("t", "aeo"), ("ch", "i"), ("ts", "u"), ("d", "aeo"),
        ("n", "aiueo"), ("h", "aieo"), ("f", "u"), ("b", "aiueo"), ("p", "aiueo"),
        ("m", "aiueo"), ("y", "auo"), ("r", "aiueo"), ("w", "a"),
    )
    for vowel in vowels
}

RESERVE = 2
NEARBY = 4  # Semitones for suggesting further audition, independent of the resampler.


@dataclass(frozen=True)
class Evidence:
    line: tuple
    midi: float
    strength: int
    job_id: str | None
    candidate_id: str
    eligible: bool
    delta: float | None

    @property
    def note(self):
        return min(127, max(0, floor(self.midi + 0.5)))


def evidence(raw, job_id, segments, settings, options, key):
    if raw["midi"] is None:
        return None
    # Multiple sample selections and processed tracks can point at the same subtitle segment.
    segment = raw.get("segmentId") or segments.get(raw["runId"])
    line = (raw["sourceId"], segment or raw["runId"] or raw["sampleId"] or raw["contextStart"])
    return Evidence(line, raw["midi"], 2 if job_id is None else int(promising(raw, settings)), job_id, raw["id"],
                    passes(raw, key, settings, options), (raw.get("transition") or {}).get("deltaSemitones"))


def ranges(cuts, low=0, high=127):
    starts = (low, *(cut for cut in cuts if low < cut <= high))
    return list(zip(starts, (*(cut - 1 for cut in starts[1:]), high)))


def lines(rows):
    strongest = {}
    for row in rows:
        if row.eligible:
            strongest[row.line] = max(strongest.get(row.line, 0), row.strength)
    return strongest.values()


def recommend(rows, keys, cuts, priorities):
    observed = [row.note for key in keys for row in rows.get(key, ())]
    if not observed and cuts is None and not keys:
        return [], [], []
    limits = (min(observed), max(observed)) if observed else (0, 127)

    def section(key, lo, hi):
        return [row for row in rows.get(key, ()) if lo <= row.note <= hi]

    @lru_cache(maxsize=None)
    def coverage(lo, hi):
        histogram = defaultdict(float)
        strong_keys, strong_reserves = 0, 0
        for key in keys:
            items = [item for item in section(key, lo, hi) if item.eligible]
            strengths = lines(items)
            strong_count = sum(s >= 1 for s in strengths)
            strong_keys += strong_count > 0
            strong_reserves += strong_count >= RESERVE
            # Cap the contribution of common or repeatedly sampled vowels.
            weights = defaultdict(dict)
            for row in items:
                weight = (0.3, 1, 1.5)[row.strength]
                weights[row.note][row.line] = max(weights[row.note].get(row.line, 0), weight)
            for note, by_line in weights.items():
                histogram[note] += min(3, sum(by_line.values()))
        mass = sum(histogram.values())
        target = next((note for note in sorted(histogram)
                       if sum(histogram[n] for n in histogram if n <= note) >= mass / 2), (lo + hi) // 2)
        distance = sum(abs(note - target) * weight for note, weight in histogram.items())
        return strong_keys, strong_reserves, mass, target, distance

    if cuts is None:
        cuts = []
        # Keep the reserve requirement tied to the full search, even after repeated splits.
        reserve_floor = max(1, ceil(coverage(*limits)[1] * 0.80))
        while len(cuts) < 3:
            choices = []
            for lo, hi in ranges(cuts, *limits):
                whole = coverage(lo, hi)
                # Derive possible cuts from observed density, leaving room for each group.
                for cut in range(lo + 3, hi - 1):
                    left, right = coverage(lo, cut - 1), coverage(cut, hi)
                    if any(
                        child[0] < ceil(whole[0] * 0.75)
                        or child[1] < reserve_floor
                        for child in (left, right)
                    ):
                        continue
                    benefit = whole[4] - left[4] - right[4]
                    if benefit >= max(1, whole[2] * 0.75):
                        choices.append((min(left[1], right[1]), benefit, cut))
            if not choices:
                break
            cuts = sorted([*cuts, max(choices)[2]])

    bands, gaps = [], []
    for low, high in ranges(cuts):
        band_lo, band_hi = max(low, limits[0]), min(high, limits[1])
        lo, hi = (band_lo, band_hi) if band_lo <= band_hi else (low, high)
        target = coverage(lo, hi)[3]
        vetted = matching = reserves = missing = 0
        for key in keys:
            items = section(key, lo, hi)
            strengths = lines(items)
            vetted += any(row.strength == 2 for row in items)
            matching += 2 in strengths
            reserves += sum(s >= 1 for s in strengths) >= RESERVE
            missing += not strengths
            if sum(s >= 1 for s in strengths) < RESERVE:
                gaps.append(gap(rows.get(key, ()), key, low, target, lo, hi))
        bands.append({"low": low, "high": high, "start": lo, "end": hi, "target": target,
                      "reviewed": vetted, "matching": matching, "reserved": reserves, "missing": missing, "total": len(keys)})
    for priority, items, settings in priorities:
        key, note = priority["key"], priority["midi"]
        low = next(b["low"] for b in bands if b["low"] <= note <= b["high"])
        delta = note - priority["previousMidi"] if "previousMidi" in priority else None
        item = gap(items, key, low, note, max(0, note - NEARBY), min(127, note + NEARBY), True, delta)
        if item["reviewed"] < RESERVE:
            gaps.append(item | ({"filter": settings} if settings else {}))
    gaps.sort(key=lambda row: (
        not row["priority"], row["reviewed"] > 0, row["strong"] >= RESERVE, row["available"] > 0,
        row["key"], row["target"],
    ))
    return cuts, bands, gaps


def gap(items, key, band, target, lo, hi, priority=False, delta=None):
    in_range = [row for row in items if lo <= row.note <= hi]
    strengths = lines(in_range)
    reviewed = {row.line for row in in_range if row.strength == 2}
    pending = [row for row in items if row.job_id and row.eligible and row.line not in reviewed and lo - NEARBY <= row.note <= hi + NEARBY]
    best = min(pending, key=lambda r: (
        -r.strength, not lo <= r.note <= hi,
        (float("inf") if r.delta is None else abs(r.delta - delta)) if delta is not None else 0,
        abs(r.midi - target), r.candidate_id,
    ), default=None)
    candidate = None if best is None else {"jobId": best.job_id, "candidateId": best.candidate_id}
    return {"key": key, "band": band, "target": target, "low": lo, "high": hi, "priority": priority,
            "reviewed": sum(s == 2 for s in strengths), "kept": len(reviewed), "strong": sum(s >= 1 for s in strengths),
            "available": len(strengths), "candidate": candidate,
            "outside": best is not None and not lo <= best.note <= hi}
