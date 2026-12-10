"""Rank CV candidates from one pass over the indexed sample ranges."""

from __future__ import annotations

from collections import defaultdict
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from ..domain.mapping import Mapping
from ..store.db import connect
from ..store.workspace import Workspace
from .edits import dumps, loads
from .search_index import SpeechIndex, read_wires
from .speech import SpeechService

JOB_KIND = "voicebank.search"
CANDIDATE_LIMIT = 5
MIN_VOWEL_MS = 45
SHORT_VOWEL_MS = 80
DEFAULT_SEARCH_OPTIONS = {"minVowelMs": SHORT_VOWEL_MS, "priority": "duration", "preferTargetPitch": False}
_RANKED_WINDOW = 15


def source_interval_key(source_id: str, start: float, end: float) -> tuple[str, int, int]:
    """Group matching cuts in original-source seconds at 10 ms resolution."""
    return source_id, round(start * 100), round(end * 100)


def _phone_key(labels: list[str]) -> tuple[str, ...]:
    return tuple(x if x == "N" else x.lower() for x in labels)


def vowel_duration_ms(candidate: dict[str, Any]) -> float:
    return round(1000 * (candidate["end"] - candidate["onset"]), 6)


def aligned_vowel_end(segments: list[dict[str, Any]], onset: float, label: str) -> float | None:
    return min((phone["end"] for segment in segments for phone in segment["phones"]
                if phone["label"].casefold() == label.casefold() and phone["start"] <= onset + 0.001 < phone["end"]),
               default=None)


def match(index: dict[str, Any], accept_nasal: bool):
    """Read just the block evidence needed here; rhythm plans are revised separately."""
    b = index["b"]
    for i, onset in enumerate(b["onset"]):
        vowel = b["vowel"][i]
        if vowel is None:
            # A voiced syllabic N is recognized as such by the speech index.
            if not accept_nasal:
                continue
            phones = ("N",)
        else:
            phones = _phone_key([*b["cons"][i], vowel])
        start = max(index["window"][0], onset if vowel is None else b["lead"][i])
        stop = b["sustain"][i]
        end = min(index["window"][1], b["end"][i] if stop is None else stop)
        if not start <= onset < end:
            continue
        spread, coverage = b["spread"][i], b["coverage"][i]
        issues = []
        if stop is None:
            issues.append("unknown-sustain")
        if coverage is None or coverage < 0.65:
            issues.append("low-pitch-coverage")
        if spread is not None and spread > 100:
            issues.append("unstable-pitch")
        candidate = {
            "sampleId": index["id"], "indexKey": index["key"], "start": start,
            "end": end, "onset": onset, "midi": b["midi"][i], "spread": spread,
            "coverage": coverage, "speaker": b["char"][i] or "", "issues": issues,
        }
        if b.get("members") and len(b["members"][i]) > 1:
            # Rhythm blocks may contain adjoining vowels or a final nasal; a CV take ends at its first vowel.
            candidate["trimLabel"] = vowel or "N"
        yield phones, candidate
        if vowel is not None and len(phones) > 1:
            # The same spoken CV also contains a vowel-only take after its consonant.
            yield (phones[-1],), {**candidate, "start": onset}


def _rank(candidate: dict[str, Any], band: dict[str, Any], options: dict[str, Any]) -> tuple[float, float, float]:
    midi, spread, coverage = (candidate[k] for k in ("midi", "spread", "coverage"))
    length = -round(vowel_duration_ms(candidate))
    stability = round((spread if spread is not None else 200) / 100
                      + 2 * (1 - (coverage or 0)) + 0.30 * ("unknown-sustain" in candidate["issues"]), 2)
    pitch = abs(midi - band["captureMidi"]) if options["preferTargetPitch"] else 0
    return (stability, pitch, length) if options["priority"] == "stability" else (length, pitch, stability)


def run(params: dict[str, Any], ctx: Any) -> dict[str, Any]:
    db = Path(params["db"])
    conn = connect(db, readonly=True)
    try:
        speech = SpeechService(conn, Workspace(db.parent.parent), SimpleNamespace(adopters={}),
                               Path(params.get("supportDir", ".")))
        return _run(conn, speech, params, ctx)
    finally:
        conn.close()


def _run(conn: Any, speech: SpeechService, params: dict[str, Any], ctx: Any) -> dict[str, Any]:
    options = params.get("searchOptions", DEFAULT_SEARCH_OPTIONS)
    aliases = defaultdict(list)
    for entry in params["aliases"]:
        aliases[_phone_key(entry["phones"])].append(entry["alias"])
    status = SpeechIndex(conn).status(params["samples"])
    ids = status["ready"]
    coverage = {"total": len(params["samples"]), "searched": len(ids), "stale": len(status["stale"]),
                "missing": len(status["missing"]) + len(status["none"])}
    candidates: dict[str, dict[str, dict]] = {
        band["id"]: {a["alias"]: {} for a in params["aliases"]} for band in params["registers"]
    }
    serial = 0
    for i in range(0, len(ids), 500):
        ctx.progress("search", i, len(ids))
        batch = ids[i:i + 500]
        tracks = {}
        source_of = {}
        for sample_id, asset_id, source_id, raw_mapping in conn.execute(
            "SELECT s.id, a.id, a.source_id, a.mapping FROM sample s JOIN sound_asset a ON a.id=s.asset_id"
            f" WHERE s.id IN ({','.join('?' * len(batch))})", batch,
        ):
            if asset_id not in tracks:
                tracks[asset_id] = (source_id, Mapping.of(loads(raw_mapping)))
            source_of[sample_id] = asset_id, *tracks[asset_id]
        for wire in read_wires(conn, batch):
            track = source_of.get(wire["id"])
            if track is None:
                continue
            asset_id, source_id, mapping = track
            segments = None
            for phones, item in match(wire, ("N",) in aliases):
                midi = item["midi"]
                if phones not in aliases or midi is None or vowel_duration_ms(item) < options["minVowelMs"]:
                    continue
                bands = [band for band in params["registers"] if band["captureMinMidi"] <= midi <= band["captureMaxMidi"]]
                if not bands:
                    continue
                if "trimLabel" in item:
                    if segments is None:
                        segments = speech.for_asset(asset_id, *wire["window"])
                    limit = aligned_vowel_end(segments, item["onset"], item["trimLabel"])
                    if limit is None:
                        continue
                    item = {**item, "end": min(item["end"], limit)}
                duration = vowel_duration_ms(item)
                if duration < options["minVowelMs"]:
                    continue
                if duration < SHORT_VOWEL_MS:
                    item = {**item, "issues": [*item["issues"], "short-vowel"]}
                fingerprint = source_interval_key(source_id, mapping.to_source(item["start"]), mapping.to_source(item["end"]))
                for band in bands:
                    rank = _rank(item, band, options)
                    for alias in aliases[phones]:
                        group = candidates[band["id"]][alias]
                        member = (rank, serial, item)
                        if fingerprint not in group or member[:2] < group[fingerprint][:2]:
                            group[fingerprint] = member
                        if len(group) > _RANKED_WINDOW:
                            del group[max(group, key=lambda key: group[key][:2])]
                serial += 1
    ctx.progress("search", len(ids), len(ids))
    winners = {band: {alias: [row[2] for row in sorted(values.values())] for alias, values in slots.items()}
               for band, slots in candidates.items()}
    (ctx.job_dir / "candidates.json").write_text(dumps(winners), encoding="utf-8")
    return {"file": "candidates.json", "coverage": coverage}
