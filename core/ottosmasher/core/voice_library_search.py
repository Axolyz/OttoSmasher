"""One frozen search over existing aligned speech, independent of retained recordings."""

from __future__ import annotations

import hashlib
import sqlite3
from bisect import bisect_left
from collections import defaultdict
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np

from ..algo import rhythm as rh
from ..algo import speech_search as search
from ..domain import tagexpr
from ..domain.mapping import Mapping
from ..models import fcpe
from ..store.db import connect
from ..store.workspace import Workspace
from .edits import dumps, loads
from .errors import CoreError
from .search_index import block_people, read_wires, speech_keys
from .speech import SpeechService
from .voice_library_phones import PAUSE, VOWELS, normalize, split
from .voice_library_transitions import alignment_issues, evidence as transition_evidence, possible_pause

KIND = "voiceLibrary.search"
RESULT_DB = "suggestions.sqlite3"
DEFAULTS = {"minMs": 80, "ranking": "duration"}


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
                if alignment_issues(parts, transition=bool(front)) is None:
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
    transition = candidate.get("transition")
    if transition:
        # A longer unmeasured aligned consonant should not win for its length.
        duration = (transition["consonantMs"] or 0) if transition["kind"] == "vc" else duration
        quality = (stability, -duration) if options["ranking"] == "stable" else (-duration, stability)
        review = sum(issue in ("possible-pause", "speaker-uncertain", "weak-vowel-tail", "weak-consonant") for issue in candidate["issues"])
        return (review, quality[0], *preference, quality[1], candidate["sampleId"], candidate["id"])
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
            CREATE TABLE candidate(entry TEXT, id TEXT, rank TEXT, data TEXT, PRIMARY KEY(entry,id));
            CREATE TABLE filtered(entry TEXT PRIMARY KEY, count INTEGER NOT NULL);
            CREATE INDEX candidate_page ON candidate(entry,rank,id);
        """)
        if "sequence" in options:
            result.executescript("""
                CREATE TABLE hit(id TEXT PRIMARY KEY, bucket TEXT, rank TEXT, data TEXT);
                CREATE INDEX hit_bucket ON hit(bucket,rank,id);
            """)
        batch_size = 128
        items = list(params["samples"].items())
        for pos in range(0, len(items), batch_size):
            ctx.progress("search", pos, len(items))
            batch = dict(items[pos:pos + batch_size])
            conn.execute("BEGIN")
            try:
                _scan(conn, speech, batch, queries, params.get("character"), params.get("scope", {}), options, coverage, result)
            finally:
                conn.execute("ROLLBACK")
        result.commit()
        ctx.progress("search", len(items), len(items))
        return {"coverage": coverage, "candidatePool": True}
    finally:
        result.close()
        conn.close()


def _scan(conn, speech, batch, queries, character, scope, options, coverage, result):
    filters = scope.get("filters") or {}
    tags = filters.get("tags") or {}
    expressions = [tagexpr.parse(expr) for expr in (filters.get("expr"), tags.get("expr")) if expr]
    people = [set(facet["values"]) for facet in tags.get("facets", ()) if facet["facet"] == "person"]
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
        effective_tags = {row[0] for row in conn.execute("SELECT tag FROM sample_effective_tag WHERE sample_id=?", (sid,))
                          if not row[0].startswith(("character:", "participants:"))} if expressions else set()
        if "sequence" in options:
            from .pronunciation import scan
            scan(conn, speech, s, segments, blocks, pauses, known[0], options["sequence"], character,
                 people, expressions, effective_tags, result)
            continue
        pitch_cache = {}
        frames = None
        for segment in segments:
            items = list(matches(segment, queries, s["start"], s["end"]))
            if not items:
                continue
            chars = block_people(conn, sid, [
                rh.Block(first, parts[-1]["end"], None, (), None) for _, parts, first, _, _ in items
            ], [segment["unitId"]] * len(items))
            for (key, parts, first, prev, nxt), found in zip(items, chars):
                target, front = split(key)
                names = {tag.split(":", 1)[1] for tag in found}
                who = next(iter(found)) if len(found) == 1 and next(iter(found)).startswith("character:") else None
                if character and character.removeprefix("character:") not in names or any(not allowed & names for allowed in people):
                    continue
                local_tags = effective_tags | {f"{kind}:{name}" for name in names for kind in ("character", "participants")}
                if any(not tagexpr.matches(expr, local_tags) for expr in expressions):
                    continue
                issues = ["speaker-uncertain"] if who is None else []
                voiced_target = target[-1] in (*VOWELS, "N")
                vowel = parts[-1] if voiced_target else parts[0] if front else None
                onset = parts[-1]["start"] if voiced_target else parts[1]["start"] if front else first
                end = parts[-1]["end"]
                ix = _block(blocks, vowel)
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
                duration = 1000 * (end - onset if voiced_target else end - first)
                transition = None
                if not front and possible_pause(parts, pauses, first, parts[-1]["end"]):
                    issues.append("possible-pause")
                if front:
                    detail = transition_evidence(parts, first, voiced_target, pauses, frames)
                    issues.extend(detail.issues)
                    previous_pitch, _ = frames.pitch(first, parts[0]["end"])
                    kind = ("vv" if len(parts) == 2 else "vcv") if voiced_target else "vc"
                    transition = {
                        "kind": kind,
                        "previousMidi": previous_pitch, "targetMidi": None, "deltaSemitones": None,
                        "consonantStart": detail.consonant_start, "consonantMs": detail.consonant_ms,
                        "previousTailMs": detail.previous_tail_ms, "leadingQuietMs": detail.leading_quiet_ms,
                        "alignedConsonantMs": (onset - parts[1]["start"] if voiced_target else end - onset) * 1000
                        if kind != "vv" else None,
                    }
                    if not voiced_target:
                        # Use the consonant length only, excluding the retained vowel.
                        duration = max(0.0, (end - onset) * 1000)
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
                if transition and voiced_target:
                    previous_pitch = transition["previousMidi"]
                    transition.update(targetMidi=midi,
                                      deltaSemitones=midi - previous_pitch if midi is not None and previous_pitch is not None else None)
                lo, hi = options.get("minMidi"), options.get("maxMidi")
                pitch_ok = (lo is None or midi is not None and midi >= lo) and (hi is None or midi is not None and midi <= hi)
                if not pitch_ok or (options.get("previous") and options["previous"] != prev) or (options.get("next") and options["next"] != nxt):
                    result.execute("INSERT INTO filtered VALUES (?,1) ON CONFLICT(entry) DO UPDATE SET count=count+1", (key,))
                    continue
                identity = occurrence(asset, parts)
                candidate = {
                    "id": identity, "speaker": who.removeprefix("character:") if who else None, "transition": transition, "issues": issues, "sampleId": sid, "sampleVersion": s["version"], "name": s["name"],
                    "assetId": asset, "assetVersion": s["asset_version"], "sourceId": s["source_id"],
                    "segmentId": segment["segmentId"], "runId": segment["runId"], "indexKey": known[0], "midi": midi, "spread": spread,
                    "effectiveMs": duration, "evidence": "indexed" if ix is not None else "alignment",
                    "start": first, "end": end, "onset": onset, "fixed": onset,
                    "contextStart": s["start"], "contextEnd": s["end"],
                    "sourceStart": mapping.to_source(first), "sourceEnd": mapping.to_source(end),
                }
                ranking = _rank(candidate, options)
                # Fixed-width lexicographic numeric fields keep pagination on disk.
                sort_key = ":".join(f"{metric + 1e7:018.7f}" for metric in ranking[:-2]) + ":" + ":".join(ranking[-2:])
                result.execute("""INSERT INTO candidate VALUES (?,?,?,?)
                    ON CONFLICT(entry,id) DO UPDATE SET rank=excluded.rank,data=excluded.data
                    WHERE excluded.rank<candidate.rank""", (key, identity, sort_key, dumps(candidate)))
