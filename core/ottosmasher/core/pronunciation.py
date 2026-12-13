"""Shared pronunciation matching, in asset seconds (DECISIONS §13)."""
from __future__ import annotations

import math
import re

from ..algo import rhythm as rh
from ..domain import tagexpr
from ..domain.mapping import Mapping
from .edits import dumps, loads
from .errors import CoreError
from .search_index import block_people
from .voice_library_phones import PAUSE, VOWELS, normalize
from .voice_library_search import Frames, _block, occurrence
from .voice_library_transitions import evidence

SONORANT = (*VOWELS, "N")


def invalid():
    return CoreError("voice-library-invalid", reason="search-options")


def query(p):
    tokens = p["phones"].split()
    conditions = p.get("conditions", [])
    specs = []
    initial = False
    for token in tokens:
        if token == "-" and not initial:
            initial = True
            continue
        labels = normalize(token)
        if not re.fullmatch("[A-Za-z]+", token) or labels[0] in PAUSE or initial and token not in VOWELS:
            raise invalid()
        rule = conditions[len(specs)] if len(specs) < len(conditions) else {}
        if (any(not math.isfinite(v) or v < 0 for v in rule.values()) or rule.get("targetMidi", 0) > 127
                or rule.get("minMs", 0) > rule.get("maxMs", math.inf)):
            raise invalid()
        specs.append(dict(labels=labels, initial=initial, rule=rule))
        initial = False
    rank = p.get("rank", "duration")
    if not specs or initial or len(conditions) > len(specs) or rank == "pitch" and not any("targetMidi" in c for c in conditions):
        raise invalid()
    return dict(specs=specs, rank=rank, role=bool(p.get("roleId")))


def windows(phones, specs):
    """Normalized clusters may occupy one or more source phones. Never split a measured phone."""
    labels = [normalize(p["label"]) for p in phones]
    expected = tuple(x for spec in specs for x in spec["labels"])
    zero, at = set(), 0
    for spec in specs:
        if spec["initial"]:
            zero.add(at)
        at += len(spec["labels"])
    for i, label in enumerate(labels):
        if label[0] != expected[0]:
            continue
        n = 0
        for j in range(i, len(labels)):
            if n in zero and j and labels[j-1][-1] not in (*SONORANT, *PAUSE):
                break
            piece = labels[j]
            if piece != expected[n:n+len(piece)] or phones[j]["end"] <= phones[j]["start"]:
                break
            n += len(piece)
            if n == len(expected):
                yield i, j+1
                break


def _measure(part, f, blocks, pauses, manual):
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
    return dict(**part, midi=midi, spread=spread, effectiveMs=duration)


def score(sounds, q):
    durations, spreads, distances = [], [], []
    measures = [s for s in sounds for _ in normalize(s["label"])]
    pos = 0
    vowels = any(normalize(s["label"])[-1] in SONORANT for s in sounds)
    for spec in q["specs"]:
        chunk = measures[pos:pos+len(spec["labels"])]
        pos += len(chunk)
        s, rule = chunk[-1], spec["rule"]
        ms, spread = s["effectiveMs"], s["spread"]
        if len(chunk) > 1 and chunk[0] is not s:
            ms = (s["end"] - chunk[0]["start"]) * 1000
        if "minMs" in rule and (ms is None or ms+1e-6 < rule["minMs"]):
            return None
        if "maxMs" in rule and (ms is None or ms-1e-6 > rule["maxMs"]):
            return None
        if "maxSpread" in rule and (spread is None or spread > rule["maxSpread"]):
            return None
        if "targetMidi" in rule:
            distances.append(None if s["midi"] is None else abs(s["midi"]-rule["targetMidi"]))
        if not vowels or spec["labels"][-1] in SONORANT:
            durations.append(ms)
            spreads.append(spread)
    values = {"pitch": distances, "duration": durations, "stable": spreads}[q["rank"]]
    return (sum(v is None for v in values), sum(v for v in values if v is not None) * (-1 if q["rank"] == "duration" else 1))


def _cuts(all_phones, i, j, lo, hi):
    p = all_phones[i:j]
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
        onset = phone["start"] if voice else p[left]["start"]
        add("sound", p[left]["start"], onset, phone["end"], n, key, left)
        if left and normalize(p[left-1]["label"])[0] in VOWELS:
            prev = p[left-1]
            front = normalize(prev["label"])[0]
            add("transition", max(prev["start"], prev["end"]-.08), onset, phone["end"], n,
                f"{front}>{key}" if key else None, left-1)
        left = n+1
    add("context", lo, p[0]["start"], hi, len(p)-1)
    return cuts, spans


def scan(conn, speech, sample, segments, blocks, pauses, index_key, q, character, people, expressions, tags, db):
    sid, asset = sample["id"], sample["asset_id"]
    lo, hi = sample["start"], sample["end"]
    frames = None
    for segment in segments:
        phones = segment["phones"]
        matches = [(i, j) for i, j in windows(phones, q["specs"])
                   if phones[i]["start"] >= lo-1e-7 and phones[j-1]["end"] <= hi+1e-7]
        if not matches:
            continue
        groups = block_people(conn, sid, [rh.Block(phones[i]["start"], phones[j-1]["end"], None, (), None)
                                         for i, j in matches], [segment["unitId"]]*len(matches))
        for (i, j), found in zip(matches, groups):
            names = {tag.split(":", 1)[1] for tag in found}
            if character and character.removeprefix("character:") not in names or any(not (a & names) for a in people):
                continue
            local = tags | {f"{kind}:{name}" for name in names for kind in ("participants", "character")}
            if any(not tagexpr.matches(e, local) for e in expressions):
                continue
            speaker = next(iter(names)) if len(names) == 1 and len(found) == 1 else None
            parts = phones[i:j]
            if frames is None:
                frames = Frames(speech, asset, lo, hi)
            sounds = [_measure(p, frames, blocks, pauses, segment["manual"]) for p in parts]
            order = score(sounds, q)
            if order is None:
                continue
            issues = [] if speaker else ["speaker-uncertain"]
            if (any(b["start"]-a["end"] > .03000001 for a, b in zip(parts, parts[1:]))
                    or any(p.start < parts[-1]["end"] and p.end > parts[0]["start"] for p in pauses)):
                issues.append("possible-pause")
            cuts, spans = _cuts(phones, i, j, lo, hi)
            if not cuts or cuts[0]["kind"] != "whole":
                continue
            transitions = {}
            for idx, cut in enumerate(cuts):
                if cut["kind"] != "transition":
                    continue
                n, left = cut["index"], spans[idx]
                region = parts[left:n+1]
                voiced = normalize(region[-1]["label"])[-1] in SONORANT
                detail = evidence(region, cut["start"], voiced, pauses, frames)
                issues.extend(detail.issues)
                a, b = sounds[left]["midi"], sounds[n]["midi"] if voiced else None
                kind = ("vv" if len(region) == 2 else "vcv") if voiced else "vc"
                transitions[str(idx)] = dict(kind=kind, previousMidi=a, targetMidi=b,
                    deltaSemitones=b-a if a is not None and b is not None else None,
                    consonantStart=detail.consonant_start, consonantMs=detail.consonant_ms,
                    previousTailMs=detail.previous_tail_ms, leadingQuietMs=detail.leading_quiet_ms,
                    alignedConsonantMs=(cut["onset"]-region[1]["start"] if voiced else cut["end"]-cut["onset"])*1000 if kind!="vv" else None)
            uid = occurrence(asset, parts)
            identity = uid if q["role"] else sid + ":" + uid
            bucket = identity if q["role"] else sid
            hit = dict(id=identity, sampleId=sid, assetId=asset, name=sample["name"], speaker=speaker,
                       issues=list(dict.fromkeys(issues)), sounds=sounds, cuts=cuts)
            data = dict(hit=hit, spans=spans, transitions=transitions, mapping=loads(sample["mapping"]),
                        raw=dict(assetVersion=sample["asset_version"], sampleVersion=sample["version"], sourceId=sample["source_id"],
                                 segmentId=segment["segmentId"], runId=segment["runId"], indexKey=index_key,
                                 contextStart=lo, contextEnd=hi, evidence="indexed" if blocks else "alignment"))
            rank = f"{order[0]:08d}:{order[1]+1e10:024.7f}:{sid}:{parts[0]['start']:020.8f}:{uid}"
            db.execute("""INSERT INTO hit VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                          rank=excluded.rank,data=excluded.data WHERE excluded.rank<hit.rank""", (identity, bucket, rank, dumps(data)))


def resolve(data, index, key=None):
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
    return dict(**data["raw"], id=occurrence(hit["assetId"], phones), name=hit["name"], sampleId=hit["sampleId"],
                assetId=hit["assetId"], speaker=hit["speaker"], issues=hit["issues"], start=a, end=b,
                sourceStart=mapping.to_source(a), sourceEnd=mapping.to_source(b), onset=cut["onset"], fixed=cut["onset"],
                midi=sound["midi"], spread=sound["spread"], transition=data["transitions"].get(str(index)),
                effectiveMs=sound["effectiveMs"] if sound["effectiveMs"] is not None else (b-cut["onset"])*1000)
