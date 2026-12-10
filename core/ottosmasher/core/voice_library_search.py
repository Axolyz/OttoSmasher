"""One frozen search over existing aligned speech, independent of retained recordings."""

from __future__ import annotations

import hashlib
import math
import sqlite3
from bisect import bisect_left
from collections import defaultdict
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np

from ..algo import rhythm as rh
from ..algo import speech_search as search
from ..domain.mapping import Mapping
from ..models import fcpe
from ..store.db import connect
from ..store.workspace import Workspace
from .edits import dumps, loads
from .errors import CoreError
from .search_index import block_characters, read_wires, speech_keys
from .speech import SpeechService
from .voice_library_phones import PAUSE, VOWELS, normalize, split

KIND = "voiceLibrary.search"
RESULT_DB = "suggestions.sqlite3"
DEFAULTS = {"minMs": 80, "ranking": "duration", "octaveSize": 12}


def occurrence(asset: str, phones: list[dict]) -> str:
    """Identify the original occurrence independent of query, cut revisions and grouping."""
    return hashlib.sha256(dumps([asset, [[p["label"], round(p["start"] * 100), round(p["end"] * 100)] for p in phones]]).encode()).hexdigest()[:32]


class Frames:
    """Read the existing measurements once per sample. No analysis is launched."""

    def __init__(self, speech, asset, start, end):
        try:
            index, self.frames, self.have = speech.f0_frames(asset, start, end)
        except CoreError:
            index, self.frames, self.have = 0, np.zeros((0, 3)), np.zeros(0, dtype=bool)
        self.times = ((index + np.arange(len(self.frames))) + 0.5) * fcpe.HOP / fcpe.SR
        self.energy = self.frames[:, 2]
        self.measured = self.have & np.isfinite(self.energy)
        self.threshold = search.active_threshold(self.energy, self.measured)

    def pitch(self, start, end):
        mask = (self.times >= start) & (self.times <= end)
        valid = mask & self.have & (self.frames[:, 0] > 0) & (self.frames[:, 1] >= 0.5)
        if valid.sum() < 3 or valid.sum() < mask.sum() * 0.5:
            return None, None
        notes = 69 + 12 * np.log2(self.frames[valid, 0] / 440.0)
        q10, median, q90 = np.percentile(notes, [10, 50, 90])
        return float(median), float((q90 - q10) * 100)

    def sustain(self, start, end, pauses, manual):
        return search.sustain_end(rh.Block(start, end, None, (), None), pauses, self.times,
                                  self.energy, self.measured, self.threshold, manual)


def _block(blocks, vowel):
    if not blocks or not vowel:
        return None
    onsets = blocks["onset"]
    start, end = vowel["start"], vowel["end"]
    nearby = bisect_left(onsets, start - 0.002)
    return next((i for i in range(nearby, bisect_left(onsets, min(start + 0.030, end)))
                 if blocks["vowel"][i] is None and vowel["label"] == "N"
                 or blocks["vowel"][i] == vowel["label"].lower()), None)


def _contiguous(phones: list[dict]) -> bool:
    return all(-1e-8 <= b["start"] - a["end"] <= 0.03000001 for a, b in zip(phones, phones[1:]))


def matches(segment: dict, queries: dict, start: float, end: float):
    """Match entire aligned phones, including a transition's actual preceding vowel."""
    phones = segment["phones"]
    labels = [normalize(p["label"]) for p in phones]
    for i, label in enumerate(labels):
        if not label or label[0] in PAUSE:
            continue
        prefix: tuple[str, ...] = ()
        for j in range(i, min(i + 4, len(phones))):
            prefix += labels[j]
            if prefix not in queries:
                break
            for key, front in queries[prefix]:
                if front and (i == 0 or labels[i - 1] != (front,)):
                    continue
                left = i - int(front is not None)
                parts = phones[left:j + 1]
                if not _contiguous(parts) or any(p["end"] <= p["start"] for p in parts):
                    continue
                # A standalone vowel can also be taken from the vowel of a CV.
                first = max(parts[0]["start"], parts[0]["end"] - 0.080) if front else parts[0]["start"]
                if first < start - 1e-7 or parts[-1]["end"] > end + 1e-7:
                    continue
                prev = labels[left - 1][-1] if left else ""
                nxt = labels[j + 1][0] if j + 1 < len(labels) else ""
                yield key, parts, first, prev, nxt


def _rank(candidate, options):
    duration = candidate["effectiveMs"]
    spread = candidate["spread"]
    midi = candidate["midi"]
    target = options.get("targetMidi")
    proximity = abs(midi - target) if midi is not None and target is not None else 1e6
    stability = spread if spread is not None else 1e6
    quality = (stability, -duration) if options["ranking"] == "stable" else (-duration, stability)
    preference = (proximity,) if target is not None else ()
    return (quality[0], *preference, quality[1], candidate["sampleId"], candidate["id"])


def run(params: dict[str, Any], ctx: Any) -> dict[str, Any]:
    options = DEFAULTS | params["options"]
    queries = defaultdict(list)
    for key in params["keys"]:
        target, front = split(key)
        for n in range(1, len(target)):
            queries[target[:n]]
        queries[target].append((key, front))
    coverage = {"included": len(params["samples"]), "unavailable": 0, "fallback": 0, "changed": 0}
    db = Path(params["db"])
    conn = connect(db, readonly=True)
    speech = SpeechService(conn, Workspace(db.parent.parent), SimpleNamespace(adopters={}), Path(params["supportDir"]))
    result = sqlite3.connect(ctx.job_dir / RESULT_DB)
    try:
        result.executescript("""
            CREATE TABLE candidate(entry TEXT, group_id TEXT, id TEXT, rank TEXT, data TEXT, PRIMARY KEY(entry,id));
            CREATE TABLE filtered(entry TEXT PRIMARY KEY, count INTEGER NOT NULL);
            CREATE INDEX candidate_page ON candidate(entry,group_id,rank);
        """)
        batch_size = 128
        items = list(params["samples"].items())
        for pos in range(0, len(items), batch_size):
            ctx.progress("search", pos, len(items))
            batch = dict(items[pos:pos + batch_size])
            conn.execute("BEGIN")
            try:
                _scan(conn, speech, batch, queries, params["character"], options, coverage, result)
            finally:
                conn.execute("ROLLBACK")
        result.commit()
        ctx.progress("search", len(items), len(items))
        return {"coverage": coverage}
    finally:
        result.close()
        conn.close()


def _scan(conn, speech, batch, queries, character, options, coverage, result):
    current = speech_keys(conn, list(batch), full_range=True)
    cache_keys = speech_keys(conn, list(batch))
    wires = {w["id"]: w for w in read_wires(conn, list(batch))}
    sample_rows = conn.execute(
        f'SELECT s.*,a.source_id,a.mapping,a.duration,a.version AS asset_version FROM sample s JOIN sound_asset a ON s.asset_id=a.id WHERE s.candidate_state<>2 AND s.id IN ({",".join("?" * len(batch))})',
        list(batch),
    )
    sample_rows = list(sample_rows)
    coverage["changed"] += len(batch) - len(sample_rows)
    for s in sample_rows:
        sid, asset = s["id"], s["asset_id"]
        known = current.get(sid)
        if known is None or known[0] != batch[sid]:
            coverage["changed"] += 1
            continue
        w = wires.get(sid)
        fresh = w is not None and w["key"] == f"{sid}:{cache_keys[sid][0]}"
        blocks = w["b"] if fresh else {}
        pauses = [rh.Pause(a, b) for a, b in w.get("pauses", [])] if fresh else []
        segments = speech.for_asset(asset, s["start"], s["end"])
        if not segments:
            coverage["unavailable"] += 1
            continue
        if not fresh:
            coverage["fallback"] += 1
        mapping = Mapping.of(loads(s["mapping"]))
        pitch_cache = {}
        frames = None
        for segment in segments:
            items = list(matches(segment, queries, s["start"], s["end"]))
            if not items:
                continue
            chars = block_characters(conn, sid, [
                rh.Block(first, parts[-1]["end"], None, (), None) for _, parts, first, _, _ in items
            ], [segment["unitId"]] * len(items))
            for (key, parts, first, prev, nxt), who in zip(items, chars):
                if who != character:
                    continue
                target, front = split(key)
                vowel = parts[-1] if target[-1] in (*VOWELS, "N") else parts[0] if front else None
                onset = parts[-1]["start"] if target[-1] in (*VOWELS, "N") else parts[1]["start"] if front else first
                end = parts[-1]["end"]
                ix = _block(blocks, vowel)
                if front and any(p.start < parts[-1]["start"] and p.end > first for p in pauses):
                    continue
                if vowel and frames is None:
                    frames = Frames(speech, asset, s["start"], s["end"])
                if vowel is parts[-1]:
                    stop = blocks["sustain"][ix] if ix is not None else None
                    if stop is None:
                        stop = frames.sustain(onset, end, pauses, segment["manual"])
                    if stop is not None:
                        end = min(end, stop)
                if end <= onset:
                    continue
                fixed = min(end, onset + 0.025)
                duration = 1000 * (end - onset if target[-1] in (*VOWELS, "N") else end - first)
                midi, spread = None, None
                if vowel:
                    window = (max(first, vowel["start"]), min(end, vowel["end"]))
                    pitch_key = (*window, ix)
                    if window[0] < window[1] and pitch_key not in pitch_cache:
                        # VC references only the retained tail of its preceding vowel.
                        pitch = frames.pitch(*window)
                        if pitch[0] is None and ix is not None and vowel is parts[-1] and (blocks["coverage"][ix] or 0) >= 0.5:
                            pitch = blocks["midi"][ix], blocks["spread"][ix]
                        pitch_cache[pitch_key] = pitch
                    midi, spread = pitch_cache.get(pitch_key, (None, None))
                minimum = options["minMs"] if target[-1] in (*VOWELS, "N") else options.get("minConsonantMs", 15)
                lo, hi = options.get("minMidi"), options.get("maxMidi")
                pitch_ok = (lo is None or midi is not None and midi >= lo) and (hi is None or midi is not None and midi <= hi)
                if duration + 1e-6 < minimum or not pitch_ok or (options.get("previous") and options["previous"] != prev) or (options.get("next") and options["next"] != nxt):
                    result.execute("INSERT INTO filtered VALUES (?,1) ON CONFLICT(entry) DO UPDATE SET count=count+1", (key,))
                    continue
                identity = occurrence(asset, parts)
                candidate = {
                    "id": identity, "sampleId": sid, "sampleVersion": s["version"], "name": s["name"],
                    "assetId": asset, "assetVersion": s["asset_version"], "sourceId": s["source_id"],
                    "runId": segment["runId"], "indexKey": known[0], "midi": midi, "spread": spread,
                    "effectiveMs": duration, "evidence": "indexed" if ix is not None else "alignment",
                    "start": first, "end": end, "onset": onset, "fixed": fixed,
                    "contextStart": s["start"], "contextEnd": s["end"],
                    "sourceStart": mapping.to_source(first), "sourceEnd": mapping.to_source(end),
                }
                ranking = _rank(candidate, options)
                # Fixed-width lexicographic numeric fields keep pagination on disk.
                sort_key = ":".join(f"{metric + 1e7:018.7f}" for metric in ranking[:-2]) + ":" + ":".join(ranking[-2:])
                size = options["octaveSize"]
                group = str(math.floor((midi + 1e-8) / size) * size) if midi is not None else "unknown"
                result.execute("""INSERT INTO candidate VALUES (?,?,?,?,?)
                    ON CONFLICT(entry,id) DO UPDATE SET group_id=excluded.group_id,rank=excluded.rank,data=excluded.data
                    WHERE excluded.rank<candidate.rank""", (key, group, identity, sort_key, dumps(candidate)))
