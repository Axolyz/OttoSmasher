"""Candidate filters shared by voice-library pagination and the overview."""

from math import isfinite, log2

from .errors import CoreError
from .voice_library_phones import VOWELS, split


def validate_filter(settings):
    for name in ("minMs", "minConsonantMs", "minTailMs", "maxSpread", "minMidi", "maxMidi", "targetMidi"):
        if name in settings:
            value = settings[name]
            if not isfinite(value) or not 0 <= value <= (127 if name.endswith("Midi") else 5000):
                raise CoreError("voice-library-invalid", reason="search-options")
    if (settings.get("minMidi", 0) > settings.get("maxMidi", 127)
            or "targetMs" in settings and not (isfinite(settings["targetMs"]) and settings["targetMs"] > 0)
            or settings.get("ranking") == "target" and not ("targetMs" in settings or "targetMidi" in settings)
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


def ranking_for(settings):
    default = "target" if "targetMs" in settings else "pitch" if "targetMidi" in settings else "duration"
    return settings.get("ranking", default)


def rank_metrics(ranking, measures):
    """Compare missing measurements first, then sum costs over requested phones (DECISIONS §13)."""
    missing = 0
    total = 0.0
    for duration, sound, rule, voiced in measures:
        if voiced and (ranking == "voiced" or ranking == "target" and "targetMs" in rule):
            run = sound.get("voicedRun")
            duration = (run["end"] - run["start"]) * 1000 if run else None
        if ranking in ("pitch", "target"):
            if "targetMidi" in rule:
                if sound["midi"] is None:
                    missing += 1
                else:
                    total += abs(sound["midi"] - rule["targetMidi"])
            if ranking == "target" and "targetMs" in rule:
                if duration is None or duration <= 0:
                    missing += 1
                else:
                    # A vowel can be trimmed. For consonants both stretching and compression matter.
                    ratio = log2(rule["targetMs"]) - log2(duration)
                    total += 6 * (max(0, ratio) if voiced else abs(ratio))
        elif ranking == "stable":
            if sound["spread"] is None:
                missing += 1
            else:
                total += sound["spread"]
        elif duration is None:
            missing += 1
        else:
            total -= duration
    return missing, total


def rank_key(order, sid, start, identity):
    return f"{order[0]:08d}:{order[1]+1e10:024.7f}:{sid}:{start:020.8f}:{identity}"


def candidate_rank(raw, settings, *, voiced=False):
    transition = raw.get("transition") or {}
    duration = transition.get("consonantMs") if transition.get("kind") == "vc" else raw["effectiveMs"]
    order = rank_metrics(ranking_for(settings), [(duration, raw, settings, voiced)])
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
    ranking = ranking_for(settings)
    needs_run = ranking == "voiced" or ranking == "target" and "targetMs" in settings
    if needs_run and split(key)[0][-1] in (*VOWELS, "N") and not result.get("voicedPool"):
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
