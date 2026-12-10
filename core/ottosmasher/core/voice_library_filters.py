"""Candidate filters shared by voice-library pagination and recommendations."""

from math import isfinite

from .errors import CoreError
from .voice_library_phones import VOWELS, split


def validate_filter(settings):
    for name in ("minMs", "minConsonantMs", "minTailMs", "maxSpread"):
        if name in settings:
            value = settings[name]
            if not isfinite(value) or not 0 <= value <= 5000:
                raise CoreError("voice-library-invalid", reason="search-options")
    return settings


def passes(raw, key, settings, options):
    """Keep unknown acoustic evidence available unless its measurement is explicitly required."""
    phones, front = split(key)
    transition = raw.get("transition") or {}
    if phones[-1] in (*VOWELS, "N"):
        duration, minimum = raw["effectiveMs"], settings.get("minMs", options.get("minMs", 80))
    elif "minConsonantMs" in settings:
        duration, minimum = (transition.get("consonantMs") if front else raw["effectiveMs"]), settings["minConsonantMs"]
    else:
        duration, minimum = raw["effectiveMs"], options.get("minConsonantMs", 0 if front else 15)
    if minimum and (duration is None or duration + 1e-6 < minimum):
        return False
    tail = settings.get("minTailMs", 0) if front else 0
    measured_tail = transition.get("previousTailMs")
    if tail and (measured_tail is None or measured_tail + 1e-6 < tail):
        return False
    spread = settings.get("maxSpread")
    if spread is not None and (raw["spread"] is None or raw["spread"] > spread):
        return False
    return settings.get("includeIssues", True) or not raw.get("issues")


def promising(raw, settings):
    transition = raw.get("transition") or {}
    if transition.get("kind") == "vc":
        # A release can be brief. Use acoustic evidence rather than the alignment's width.
        duration = transition["consonantMs"]
        long_enough = duration is not None and duration > 0 and duration >= settings.get("minConsonantMs", 0)
    else:
        long_enough = raw["effectiveMs"] + 1e-6 >= settings.get("minMs", 120)
    return long_enough and raw["spread"] is not None and raw["spread"] <= settings.get("maxSpread", 100) and not raw.get("issues")


def needs_rescan(key, settings, options, pool):
    if pool:
        return False
    phones, front = split(key)
    if front and settings.get("minTailMs", 0) > 0:
        return True
    if phones[-1] in (*VOWELS, "N"):
        return "minMs" in settings and settings["minMs"] < options.get("minMs", 80)
    return "minConsonantMs" in settings and (bool(front) or settings["minConsonantMs"] < options.get("minConsonantMs", 15))


def priority_filter(key, priority):
    if "minMs" not in priority:
        return {}
    phones, front = split(key)
    field = "minTailMs" if front and phones[-1] not in (*VOWELS, "N") else "minMs"
    return {field: priority["minMs"]}
