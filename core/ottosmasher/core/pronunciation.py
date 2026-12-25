"""Shared pronunciation matching, in asset seconds (DECISIONS §13)."""
from __future__ import annotations

import hashlib
import math
import re
import sqlite3
from bisect import bisect_left
from dataclasses import dataclass
from collections.abc import Iterator, Sequence
from typing import Any, NotRequired, TypedDict

import numpy as np

from ..algo import rhythm as rh, speech_search as search
from ..api import types as T
from ..domain import tagexpr
from ..domain.mapping import Mapping
from ..models import fcpe
from .json_codec import dumps, loads
from .errors import CoreError
from .search_index import block_people
from .speech_read import SpeechReader
from .voice_library_filters import candidate_rank, matches_measure, rank_key, rank_metrics
from .voice_library_phones import PAUSE, VOWELS, normalize, split
from .voice_library_transitions import alignment_issues, evidence, possible_pause

SONORANT = (*VOWELS, "N")


class PhoneSpec(TypedDict):
    labels: tuple[str, ...] | list[str]  # JSON snapshots restore tuples as lists
    initial: bool
    rule: T.PronunciationCondition


class SequenceQuery(TypedDict):
    specs: list[PhoneSpec]
    rank: str
    role: bool


class SavedMatch(TypedDict):
    hit: T.PronunciationHit
    spans: list[int]
    transitions: dict[str, T.VoiceLibraryTransition]
    details: NotRequired[dict[str, dict[str, Any]]]
    mapping: list[list[float]]
    raw: dict[str, Any]
    score: NotRequired[float]


@dataclass(frozen=True, kw_only=True)
class ScanQuery:
    patterns: dict[str | None, Any]
    sequence: SequenceQuery | None
    character: str | None
    people: list[set[str]]
    expressions: list[tagexpr.Node | None]

    def accepts(self, names: set[str], tags: set[str]) -> bool:
        if self.character and self.character.removeprefix("character:") not in names:
            return False
        if any(not (facet & names) for facet in self.people):
            return False
        local = tags | {f"{kind}:{name}" for name in names for kind in ("participants", "character")}
        return all(tagexpr.matches(expr, local) for expr in self.expressions)


@dataclass(frozen=True, kw_only=True)
class ScanSample:
    sample: sqlite3.Row
    segments: list[dict[str, Any]]
    blocks: dict[str, list[Any]]
    pauses: list[rh.Pause]
    index_key: str
    tags: set[str]


def occurrence(asset: str, phones: Sequence[T.AlignedPhone]) -> str:
    """Identify the original occurrence independent of query, cut revisions and grouping."""
    return hashlib.sha256(dumps([asset, [[p["label"], round(p["start"] * 100), round(p["end"] * 100)] for p in phones]]).encode()).hexdigest()[:32]


class Frames:
    """Read the existing measurements once per sample. No analysis is launched."""

    def __init__(self, speech: SpeechReader, asset: str, start: float, end: float) -> None:
        try:
            index, self.frames, self.have = speech.f0_frames(asset, start, end)
        except CoreError:
            index, self.frames, self.have = 0, np.zeros((0, 3)), np.zeros(0, dtype=bool)
        self.times = ((index + np.arange(len(self.frames))) + 0.5) * fcpe.HOP / fcpe.SR
        self.energy = self.frames[:, 2]
        self.measured = self.have & np.isfinite(self.energy)
        self.threshold = search.active_threshold(self.energy, self.measured)

    def pitch(self, start: float, end: float) -> tuple[float | None, float | None]:
        mask = (self.times >= start) & (self.times <= end)
        valid = mask & self.have & (self.frames[:, 0] > 0) & (self.frames[:, 1] >= 0.5)
        if valid.sum() < 3 or valid.sum() < mask.sum() * 0.5:
            return None, None
        notes = 69 + 12 * np.log2(self.frames[valid, 0] / 440.0)
        q10, median, q90 = np.percentile(notes, [10, 50, 90])
        return float(median), float((q90 - q10) * 100)

    def voiced_run(self, start: float, end: float) -> T.VoiceVoicedRun | None:
        """Longest continuous voiced interval, in asset seconds (DECISIONS §13)."""
        if self.threshold is None or end <= start:
            return None
        lo, hi = np.searchsorted(self.times, (start, end))
        f0, confidence, energy = self.frames[lo:hi].T
        valid = (self.measured[lo:hi] & (energy > self.threshold) & (confidence >= .5)
                 & np.isfinite(f0) & (f0 > 0))
        indices = np.flatnonzero(valid)
        if len(indices) < 3:
            return None
        # A sustained level change or a valley between syllables can separate
        # two sounds even at constant pitch. Compare complete 50 ms windows.
        width = round(.05 * fcpe.SR / fcpe.HOP)
        breaks = np.diff(indices) != 1
        if len(indices) >= 2 * width:
            windows = np.lib.stride_tricks.sliding_window_view(energy[indices], width)
            level = np.median(windows, axis=1)
            left, right = level[:-width], level[width:]
            contiguous = indices[2 * width - 1:] - indices[:1 - 2 * width] == 2 * width - 1
            breaks[width - 1:len(indices) - width] |= contiguous & (
                np.maximum(left, right) > np.minimum(left, right) * 10 ** (6 / 10))
        edges = np.r_[0, np.flatnonzero(breaks) + 1, len(indices)]
        half = fcpe.HOP / fcpe.SR / 2
        best = None
        for a, b in zip(edges, edges[1:]):
            if b - a < 3:
                continue
            left = max(start, float(self.times[lo + indices[a]]) - half)
            right = min(end, float(self.times[lo + indices[b-1]]) + half)
            if best is None or right - left > best["end"] - best["start"] + 1e-9:
                best = {"start": left, "end": right}
        return best

    def sustain(self, start: float, end: float, pauses: list[rh.Pause], manual: bool) -> float | None:
        return search.sustain_end(rh.Block(start, end, None, (), None), pauses, self.times,
                                  self.energy, self.measured, self.threshold, manual)


def _block(blocks: dict[str, list[Any]], vowel: T.AlignedPhone) -> int | None:
    if not blocks or not vowel:
        return None
    onsets = blocks["onset"]
    start, end = vowel["start"], vowel["end"]
    nearby = bisect_left(onsets, start - 0.002)
    return next((i for i in range(nearby, bisect_left(onsets, min(start + 0.030, end)))
                 if blocks["vowel"][i] is None and vowel["label"] == "N"
                 or blocks["vowel"][i] == vowel["label"].lower()), None)


def invalid() -> CoreError:
    return CoreError("voice-library-invalid", reason="search-options")


def query(p: T.PronunciationParams) -> SequenceQuery:
    tokens = p["phones"].split()
    conditions = p.get("conditions", [])
    specs: list[PhoneSpec] = []
    initial = False
    for token in tokens:
        if token == "-" and not initial:
            initial = True
            continue
        # Wildcards belong to the query only. Recorded labels and grid keys stay literal.
        labels = (token,) if token in ("V", "C") else normalize(token)
        if not re.fullmatch("[A-Za-z]+", token) or labels[0] in PAUSE or initial and token not in (*VOWELS, "V"):
            raise invalid()
        rule = conditions[len(specs)] if len(specs) < len(conditions) else {}
        if (any(not math.isfinite(v) or v < 0 for v in rule.values()) or rule.get("targetMidi", 0) > 127
                or rule.get("targetMs", 1) <= 0 or rule.get("minMs", 0) > rule.get("maxMs", math.inf)):
            raise invalid()
        specs.append(dict(labels=labels, initial=initial, rule=rule))
        initial = False
    timed = any("targetMs" in c for c in conditions)
    pitched = any("targetMidi" in c for c in conditions)
    rank = p.get("rank", "target" if timed else "duration")
    if (not specs or initial or len(conditions) > len(specs)
            or rank == "pitch" and not pitched or rank == "target" and not (timed or pitched)):
        raise invalid()
    return dict(specs=specs, rank=rank, role=bool(p.get("roleId")))


def compile_patterns(keys: list[str], sequence: SequenceQuery | None) -> dict[str | None, Any]:
    """Share prefixes across a whole grid. Only accept matches at measured phone boundaries."""
    root = {}

    def add(labels, key, front):
        node = root
        for label in labels:
            node = node.setdefault(label, {})
        node.setdefault(None, []).append((key, front))

    if sequence:
        labels = []
        for spec in sequence["specs"]:
            if spec["initial"]:
                labels.append("-")
            labels.extend(spec["labels"])
        add(labels, None, None)
    for key in keys:
        target, front = split(key)
        add((front, *target) if front else target, key, front)
    return root


def windows(phones: Sequence[T.AlignedPhone], labels: list[tuple[str, ...]], patterns: dict[str | None, Any],
            lo: float, hi: float) -> Iterator[tuple[int, int, str | None, str | None, float]]:
    for i in range(len(phones)):
        node = patterns
        for j in range(i, len(phones)):
            if labels[j][0] in PAUSE or phones[j]["end"] <= phones[j]["start"]:
                break
            if "-" in node:
                if j and labels[j-1][-1] not in (*SONORANT, *PAUSE):
                    break
                node = node["-"]
            # A sequence is a single path. Consume a whole measured phone for
            # each wildcard, even when a literal like ky expands to k + y.
            if "V" in node:
                node = node["V"] if labels[j][0] in VOWELS else None
            elif "C" in node:
                node = node["C"] if labels[j][0] not in rh.CONSONANT_STOP else None
            else:
                for token in labels[j]:
                    node = node.get(token)
                    if not node:
                        break
            if not node:
                break
            for key, front in node.get(None, ()):
                start = _tail(phones[i]) if front else phones[i]["start"]
                if start < lo - 1e-7 or phones[j]["end"] > hi + 1e-7:
                    continue
                yield i, j+1, key, front, start


def _tail(phone: T.AlignedPhone) -> float:
    return max(phone["start"], phone["end"] - 0.080)


def _measure(part: T.AlignedPhone, f: Frames, blocks: dict[str, list[Any]], pauses: list[rh.Pause], manual: bool) -> T.PronunciationMeasure:
    a, b = part["start"], part["end"]
    voiced = normalize(part["label"])[-1] in SONORANT
    ix = _block(blocks, part) if voiced else None
    stop = blocks["sustain"][ix] if ix is not None else None
    if stop is None:
        stop = f.sustain(a, b, pauses, manual) if voiced else b
    midi, spread = f.pitch(a, b if stop is None else min(b, stop))
    if midi is None and ix is not None and (blocks["coverage"][ix] or 0) >= .5:
        midi, spread = blocks["midi"][ix], blocks["spread"][ix]
    duration = None if stop is None else max(0., min(stop, b)-a)*1000
    result = dict(**part, midi=midi, spread=spread, effectiveMs=duration)
    if voiced:
        result["voicedRun"] = f.voiced_run(a, min(stop, b) if stop is not None else b)
    return result


def score(sounds: list[T.PronunciationMeasure], q: SequenceQuery) -> tuple[int, float] | None:
    metrics = []
    measures = [s for s in sounds for _ in normalize(s["label"])]
    pos = 0
    vowels = any(normalize(s["label"])[-1] in SONORANT for s in sounds)
    for spec in q["specs"]:
        width = len(normalize(measures[pos]["label"])) if spec["labels"][0] == "C" else len(spec["labels"])
        chunk = measures[pos:pos+width]
        pos += len(chunk)
        s, rule = chunk[-1], spec["rule"]
        ms = s["effectiveMs"]
        if len(chunk) > 1 and chunk[0] is not s:
            ms = (s["end"] - chunk[0]["start"]) * 1000
        if not matches_measure(ms, s["midi"], s["spread"], rule):
            return None
        voiced = normalize(s["label"])[-1] in SONORANT
        if not vowels or voiced or q["rank"] in ("pitch", "target"):
            metrics.append((ms, s, rule, voiced))
    return rank_metrics(q["rank"], metrics)


def _target_cut(parts: list[T.PronunciationMeasure], left: int, n: int, key: str,
                front: str | None) -> T.PronunciationCut | None:
    if alignment_issues(parts[left:n+1], transition=bool(front)) is None:
        return None
    first, last = parts[left], parts[n]
    voiced = normalize(last["label"])[-1] in SONORANT
    start = _tail(first) if front else first["start"]
    onset = last["start"] if voiced else parts[left + int(bool(front))]["start"]
    end = last["end"]
    if voiced and last["effectiveMs"] is not None:
        end = min(end, onset + last["effectiveMs"] / 1000)
    if not start <= onset < end:
        return None
    return dict(kind="transition" if front else "sound", start=start, onset=onset, end=end, index=n, key=key)


def _cuts(all_phones: Sequence[T.AlignedPhone], p: list[T.PronunciationMeasure], i: int, j: int,
          lo: float, hi: float) -> tuple[list[T.PronunciationCut], list[int]]:
    cuts, spans = [], []
    def add(kind, start, onset, end, index, key=None, left=0):
        if lo-1e-7 <= start <= onset < end <= hi+1e-7:
            cuts.append(dict(kind=kind, start=start, onset=onset, end=end, index=index, key=key))
            spans.append(left)
    add("whole", p[0]["start"], p[0]["start"], p[-1]["end"], len(p)-1)
    first, last = i, j
    while first and normalize(all_phones[first-1]["label"])[-1] not in (*SONORANT, *PAUSE, "cl"):
        first -= 1
    while last < len(all_phones) and normalize(all_phones[last-1]["label"])[-1] not in SONORANT:
        if normalize(all_phones[last]["label"])[0] in (*PAUSE, "cl"):
            break
        last += 1
    if first != i or last != j:
        add("block", all_phones[first]["start"], p[0]["start"], all_phones[last-1]["end"], len(p)-1)
    left = 0
    for n, phone in enumerate(p):
        voice = normalize(phone["label"])[-1] in SONORANT
        if not voice and n != len(p)-1:
            continue
        labels = [x for part in p[left:n+1] for x in normalize(part["label"])]
        key = ".".join(labels) if len(labels) <= 4 else None
        targets = [(left, key, None)]
        if left and normalize(p[left-1]["label"])[0] in VOWELS:
            front = normalize(p[left-1]["label"])[0]
            targets.append((left-1, f"{front}>{key}" if key else None, front))
        for start, name, prefix in targets:
            cut = _target_cut(p, start, n, name, prefix)
            if cut:
                add(**cut, left=start)
        left = n+1
    add("context", lo, p[0]["start"], hi, len(p)-1)
    return cuts, spans


def _transition(region: list[T.PronunciationMeasure], cut: T.PronunciationCut, pauses: list[rh.Pause],
                frames: Frames) -> tuple[T.VoiceLibraryTransition, float | None, tuple[str, ...]]:
    voiced = normalize(region[-1]["label"])[-1] in SONORANT
    detail = evidence(region, cut["start"], voiced, pauses, frames)
    previous, spread = frames.pitch(cut["start"], region[0]["end"])
    target = region[-1]["midi"] if voiced else None
    kind = ("vv" if len(region) == 2 else "vcv") if voiced else "vc"
    aligned = (cut["onset"] - region[1]["start"] if voiced else cut["end"] - cut["onset"]) * 1000
    return dict(kind=kind, previousMidi=previous, targetMidi=target,
                deltaSemitones=target-previous if previous is not None and target is not None else None,
                consonantStart=detail.consonant_start, consonantMs=detail.consonant_ms,
                previousTailMs=detail.previous_tail_ms, leadingQuietMs=detail.leading_quiet_ms,
                alignedConsonantMs=aligned if kind != "vv" else None), spread, detail.issues


def scan(conn: sqlite3.Connection, speech: SpeechReader, source: ScanSample, request: ScanQuery,
         db: sqlite3.Connection) -> None:
    sample, blocks, pauses = source.sample, source.blocks, source.pauses
    sequence = request.sequence
    sid, asset = sample["id"], sample["asset_id"]
    lo, hi = sample["start"], sample["end"]
    frames = None
    mapping = loads(sample["mapping"])
    for segment in source.segments:
        phones = segment["phones"]
        labels = [normalize(p["label"]) for p in phones]
        matches = list(windows(phones, labels, request.patterns, lo, hi))
        if not matches:
            continue
        groups = block_people(conn, sid, [rh.Block(start, phones[j-1]["end"], None, (), None)
                                         for _, j, _, _, start in matches], [segment["unitId"]]*len(matches))
        measured: dict[int, T.PronunciationMeasure] = {}
        for (i, j, key, front, start), found in zip(matches, groups):
            names = {tag.split(":", 1)[1] for tag in found}
            if not request.accepts(names, source.tags):
                continue
            speaker = next(iter(names)) if len(found) == 1 and next(iter(found)).startswith("character:") else None
            if frames is None:
                frames = Frames(speech, asset, lo, hi)
            # Presearch may hit a, ka and i>ka on the same vowel. Measure it only once.
            for k in range(i, j):
                if k not in measured:
                    measured[k] = _measure(phones[k], frames, blocks, pauses, segment["manual"])
            sounds = [measured[k] for k in range(i, j)]
            if key:
                cut = _target_cut(sounds, 0, len(sounds)-1, key, front)
                if not cut:
                    continue
                cuts, spans = [cut], [0]
            else:
                assert sequence is not None
                order = score(sounds, sequence)
                if order is None:
                    continue
                cuts, spans = _cuts(phones, sounds, i, j, lo, hi)
                if not cuts or cuts[0]["kind"] != "whole":
                    continue
            issues = [] if speaker else ["speaker-uncertain"]
            if possible_pause(sounds, pauses, start, sounds[-1]["end"]):
                issues.append("possible-pause")
            transitions, details = {}, {}
            for idx, cut in enumerate(cuts):
                if cut["kind"] not in ("sound", "transition"):
                    continue
                left, n = spans[idx], cut["index"]
                region = sounds[left:n+1]
                hints = [] if speaker else ["speaker-uncertain"]
                info = dict(previous=labels[i+left-1][-1] if i+left else "",
                            next=labels[i+n+1][0] if i+n+1 < len(labels) else "", issues=hints,
                            evidence="indexed" if _block(blocks, region[-1]) is not None else "alignment")
                if cut["kind"] == "transition":
                    transition, spread, warnings = _transition(region, cut, pauses, frames)
                    transitions[str(idx)] = transition
                    hints.extend(warnings)
                    if transition["kind"] == "vc":
                        info.update(midi=transition["previousMidi"], spread=spread)
                elif possible_pause(region, pauses, cut["start"], region[-1]["end"]):
                    hints.append("possible-pause")
                issues.extend(hints)
                details[str(idx)] = info
            uid = occurrence(asset, sounds)
            identity = uid if key or sequence["role"] else sid + ":" + uid
            hit: T.PronunciationHit = dict(id=identity, sampleId=sid, assetId=asset, name=sample["name"], speaker=speaker,
                       issues=list(dict.fromkeys(issues)), sounds=sounds, cuts=cuts)
            data: SavedMatch = dict(hit=hit, spans=spans, transitions=transitions, details=details, mapping=mapping,
                        raw=dict(assetVersion=sample["asset_version"], sampleVersion=sample["version"], sourceId=sample["source_id"],
                                 segmentId=segment["segmentId"], runId=segment["runId"], indexKey=source.index_key,
                                 contextStart=lo, contextEnd=hi, evidence="indexed" if _block(blocks, sounds[-1]) is not None else "alignment"))
            if key:
                raw = resolve(data, 0)
                db.execute("""INSERT INTO candidate VALUES (?,?,?,?) ON CONFLICT(entry,id) DO UPDATE SET
                              rank=excluded.rank,data=excluded.data WHERE excluded.rank<candidate.rank""",
                           (key, uid, candidate_rank(raw, {}), dumps(raw)))
            else:
                bucket = identity if sequence["role"] else sid
                data["score"] = order[1]
                rank = rank_key(order, sid, start, uid)
                db.execute("""INSERT INTO hit VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                              rank=excluded.rank,data=excluded.data WHERE excluded.rank<hit.rank""",
                           (identity, bucket, rank, dumps(data)))


def default_fixed(onset: float, end: float) -> float:
    """Initial fixed-region end in asset seconds (DECISIONS §13)."""
    return onset + min(0.025, (end - onset) / 2)


def resolve(data: SavedMatch, index: int, key: str | None = None) -> T.VoiceLibraryRaw:
    hit = data["hit"]
    if not 0 <= index < len(hit["cuts"]):
        raise invalid()
    cut = hit["cuts"][index]
    if key is not None and (cut["key"] != key or cut["kind"] not in ("sound", "transition")):
        raise invalid()
    mapping = Mapping.of(data["mapping"])
    a, b, n = cut["start"], cut["end"], cut["index"]
    sound = hit["sounds"][n]
    phones = hit["sounds"][data["spans"][index]:n+1]
    raw = dict(**data["raw"], id=occurrence(hit["assetId"], phones), name=hit["name"], sampleId=hit["sampleId"],
                assetId=hit["assetId"], speaker=hit["speaker"], issues=hit["issues"], start=a, end=b,
                sourceStart=mapping.to_source(a), sourceEnd=mapping.to_source(b), onset=cut["onset"], fixed=default_fixed(cut["onset"], b),
                midi=sound["midi"], spread=sound["spread"], transition=data["transitions"].get(str(index)),
                effectiveMs=sound["effectiveMs"] if sound["effectiveMs"] is not None else (b-cut["onset"])*1000)
    raw.update(data.get("details", {}).get(str(index), {}))
    if cut["kind"] in ("sound", "transition") and "voicedRun" in sound:
        raw["voicedRun"] = sound["voicedRun"]
    if cut["kind"] in ("sound", "transition") and normalize(sound["label"])[-1] not in SONORANT:
        raw["effectiveMs"] = (b-cut["onset"])*1000
    return raw
