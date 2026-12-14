"""Candidate filters shared by voice-library pagination and the overview."""

from math import isfinite

from .errors import CoreError
from .voice_library_phones import VOWELS, split


def validate_filter(settings):
    for name in ("minMs", "minConsonantMs", "minTailMs", "maxSpread", "minMidi", "maxMidi", "targetMidi"):
        if name in settings:
            value = settings[name]
            if not isfinite(value) or not 0 <= value <= (127 if name.endswith("Midi") else 5000):
                raise CoreError("voice-library-invalid", reason="search-options")
    if (settings.get("minMidi", 0) > settings.get("maxMidi", 127)
            or settings.get("ranking") == "pitch" and "targetMidi" not in settings):
        raise CoreError("voice-library-invalid", reason="search-options")
    return settings


def matches_measure(ms, midi, spread, rule):
    """Only a requested bound requires a known measurement."""
    return not (
        "minMs" in rule and (ms is None or ms + 1e-6 < rule["minMs"])
        or "maxMs" in rule and (ms is None or ms - 1e-6 > rule["maxMs"])
    ) and pitch_matches(midi, spread, rule)


def pitch_matches(midi, spread, rule):
    return not (
        "minMidi" in rule and (midi is None or midi < rule["minMidi"])
        or "maxMidi" in rule and (midi is None or midi > rule["maxMidi"])
        or "maxSpread" in rule and (spread is None or spread > rule["maxSpread"])
    )


def rank_metrics(ranking, measures):
    """Aggregate the requested metric over (duration, spread, pitch, target) tuples."""
    missing = 0
    total = 0.0
    for duration, spread, midi, target in measures:
        if ranking == "pitch":
            if target is None:
                continue
            value = abs(midi - target) if midi is not None else None
        elif ranking == "stable":
            value = spread
        else:
            value = -duration if duration is not None else None
        if value is None:
            missing += 1
        else:
            total += value
    return missing, total


def rank_key(order, sid, start, identity):
    return f"{order[0]:08d}:{order[1]+1e10:024.7f}:{sid}:{start:020.8f}:{identity}"


def candidate_rank(raw, settings):
    transition = raw.get("transition") or {}
    duration = transition.get("consonantMs") if transition.get("kind") == "vc" else raw["effectiveMs"]
    if settings.get("ranking") == "voiced":
        run = raw.get("voicedRun")
        # Consonants keep their duration order even when a whole view uses voiced ranking.
        duration = run["end"] - run["start"] if run else None if "voicedRun" in raw else duration
    order = rank_metrics(settings.get("ranking", "pitch" if "targetMidi" in settings else "duration"),
                         [(duration, raw["spread"], raw["midi"], settings.get("targetMidi"))])
    return rank_key(order, raw["sampleId"], raw["start"], raw["id"])


def passes(raw, key, settings, *, retained=False):
    """Each cell has one complete filter. Kept takes have no implicit duration threshold."""
    phones, front = split(key)
    transition = raw.get("transition") or {}
    if phones[-1] in (*VOWELS, "N"):
        duration, minimum = raw["effectiveMs"], settings.get("minMs", 0 if retained else 80)
    else:
        duration = transition.get("consonantMs") if front else raw["effectiveMs"]
        minimum = settings.get("minConsonantMs", 0 if front or retained else 15)
    if minimum and (duration is None or duration + 1e-6 < minimum):
        return False
    tail = settings.get("minTailMs", 0) if front else 0
    measured_tail = transition.get("previousTailMs")
    if tail and (measured_tail is None or measured_tail + 1e-6 < tail):
        return False
    if not pitch_matches(raw.get("midi"), raw["spread"], settings):
        return False
    for name in ("previous", "next"):
        if settings.get(name) and raw.get(name) != settings[name]:
            return False
    return settings.get("includeIssues", True) or not raw.get("issues")


def needs_rescan(key, settings, options, result):
    if settings.get("ranking") == "voiced" and split(key)[0][-1] in (*VOWELS, "N") and not result.get("voicedPool"):
        return True
    if not result.get("contextPool"):
        if any(settings.get(k) or options.get(k) for k in ("previous", "next")):
            return True
        if settings.get("minMidi", 0) < options.get("minMidi", 0) or settings.get("maxMidi", 127) > options.get("maxMidi", 127):
            return True
    pool = result.get("candidatePool")
    if pool:
        return False
    phones, front = split(key)
    if front and settings.get("minTailMs", 0) > 0:
        return True
    if phones[-1] in (*VOWELS, "N"):
        return "minMs" in settings and settings["minMs"] < options.get("minMs", 80)
    return "minConsonantMs" in settings and (bool(front) or settings["minConsonantMs"] < options.get("minConsonantMs", 15))
