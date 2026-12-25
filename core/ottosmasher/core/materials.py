"""Read-only lookup of external media references (DECISIONS §10)."""
from __future__ import annotations

import hashlib
import json
import math
import os
import posixpath
import re
import sqlite3
import unicodedata
from collections import defaultdict
from collections.abc import Iterable, Iterator, Sequence
from pathlib import Path
from typing import Any

import msgspec

from ..api import types as T
from ..domain.mapping import Mapping
from ..domain.filename import short_key, parse_ot1
from ..media import otwav
from ..store.workspace import Workspace
from . import assets
from .errors import CoreError

_AUDIO = {".wav", ".wave", ".flac", ".aif", ".aiff", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".w64", ".wv", ".mp4", ".mov", ".mkv"}
_PROJECT = {".hshp", ".rpp"}
_TIME = r"(\d{2,5})-([0-5]\d)-([0-5]\d\.\d{3})"
_SPAN = re.compile(r"([a-f0-9]{8})_" + _TIME + "-" + _TIME + r"__[a-f0-9]{12}", re.I)
_KEY = re.compile(r"(?<![0-9a-f])(?:E)?([0-9a-f]{12})(?![0-9a-f])", re.I)
_FILE = re.compile(r"""^FILE\s+(?:(["'`])(.*?)\1|(\S+))""", re.I)


def normal(value: str) -> str:
    return unicodedata.normalize("NFC", value.replace("\\", "/"))


def number(value: Any) -> float | None:
    try:
        n = float(value)
        return n if math.isfinite(n) else None
    except (TypeError, ValueError, OverflowError):
        return None


def usage(path: Path, *, track: str | int, item: str | int, take: str | int, position: Any,
          duration: Any, offset: Any, rate: Any, reason: str | None = None, limit: float | None = None) -> T.MaterialUse:
    a, speed, duration = map(number, (offset, rate, duration))
    if duration is not None and duration <= 0:
        duration = None
    if a is None or a < 0 or not duration or not speed or speed < 0:
        reason = reason or "geometry"
    b = None if reason else a + duration * speed
    if b is not None and (not math.isfinite(b) or b <= a or (limit is not None and limit > 0 and b > limit + 1e-6)):
        reason = "bounds"
    return dict(project=str(path), track=str(track), item=str(item), take=str(take),
                position=number(position), duration=duration, fileStart=None if reason else a,
                fileEnd=None if reason else b, reason=reason)


def reaper_refs(path, text):
    stack = []
    track = item = 0
    refs = []
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        if line.startswith("<"):
            tag = line[1:].split()[0]
            stack.append(tag)
            if tag == "TRACK":
                track += 1
            if tag == "ITEM":
                item += 1
                common, takes, refs = {}, [{}], []
            continue
        if line == ">" and stack:
            if stack.pop() == "ITEM":
                for name, index, nested in refs:
                    t = takes[index]
                    reason = "section" if nested else "markers" if "SM" in t or "STRETCHMARKER" in t else None
                    yield name, None, usage(
                        path, track=track, item=item, take=index+1, position=common.get("POSITION"),
                        duration=common.get("LENGTH"), offset=t.get("SOFFS", 0), rate=t.get("PLAYRATE", 1), reason=reason,
                    )
            continue
        if "ITEM" not in stack:
            continue
        if stack[-1] == "SOURCE" and (m := _FILE.match(line)):
            refs.append((m[2] or m[3], len(takes)-1, stack.count("SOURCE") > 1))
        elif stack[-1] == "ITEM":
            key, *args = line.split()
            if key == "TAKE":
                takes.append({})
            elif args:
                (common if key in ("POSITION", "LENGTH") else takes[-1])[key] = args[0]


def project_references(path: Path):
    if not path.is_file() or path.stat().st_size > 64 * 1024**2:
        raise ValueError("project")
    data = path.read_bytes()
    if path.suffix.lower() == ".rpp":
        text = data.decode("utf-8-sig")
        if not text.lstrip().startswith("<REAPER_PROJECT"):
            raise ValueError("project")
        yield from reaper_refs(path, text)
        return
    doc = json.loads(data) if data.lstrip().startswith(b"{") or data.startswith(b"\xef\xbb\xbf") else msgspec.msgpack.decode(data)
    clips = doc["timeline"]["clips"]
    if not isinstance(clips, list):
        raise ValueError("clips")
    for i, clip in enumerate(clips):
        # Flat fields mirror the active take in some versions.
        for j, take in enumerate(clip.get("takes") or [clip]):
            absolute, relative = take.get("source_path"), take.get("source_path_relative")
            if absolute or relative:
                rate = number(take.get("playback_rate", 1))
                if take is not clip and rate is not None:
                    rate *= number(clip.get("clip_playback_rate", 1)) or 0
                reason = "reverse" if take.get("reversed") else "loop" if clip.get("loop_enabled") or take.get("loop_enabled") else None
                if take.get("stretch_markers") or clip.get("stretch_markers"):
                    reason = "markers"
                yield absolute or relative, relative, usage(
                    path, track=clip.get("track_id", ""), item=clip.get("id", i+1), take=take.get("id", j+1),
                    position=clip.get("start_sec"), duration=clip.get("length_sec"), offset=take.get("source_start_sec", 0),
                    rate=rate, reason=reason, limit=number(take.get("source_end_sec")),
                )


def pasted(text: str) -> Iterator[str]:
    for line in text.splitlines():
        line = line.strip(" \t\"'`")
        if not line:
            continue
        if short_key(line) and line.lower().endswith(tuple(_AUDIO)) and sum(line.lower().count(x) for x in _AUDIO) == 1:
            yield line
            continue
        keys = list(_KEY.finditer(line))
        if len(keys) > 1:
            yield from (m[1] for m in keys)
        else:
            yield line


def seconds(h: str, m: str, s: str) -> float:
    return int(h)*3600 + int(m)*60 + float(s)


Origin = sqlite3.Row | dict[str, Any]


class Lookup:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace) -> None:
        self.conn, self.ws = conn, ws
        self.inputs: dict[str, tuple[str, Path | None]] = {}
        self.uses: dict[str, list[T.MaterialUse]] = defaultdict(list)
        self.projects = set()
        self.errors = []
        self.budget = 256 * 1024**2
        self.legacy: dict[str, set[str]] | None = None

    def origins(self, *, name: str | None = None, key: str | None = None) -> list[sqlite3.Row]:
        if name is not None:
            rows = self.conn.execute("SELECT * FROM export_origin WHERE lower(filename)=lower(?)", (name,)).fetchall()
            if not rows and not name.isascii():
                # SQLite lower is ASCII only. Stream unusual legacy Unicode spellings.
                rows = [r for r in self.conn.execute("SELECT * FROM export_origin WHERE protocol IS NULL")
                        if normal(r["filename"]).casefold() == name.casefold()]
            return rows
        return self.conn.execute(
            "SELECT * FROM export_origin WHERE substr(export_id,1,12)=? OR lower(substr(filename,-16,12))=?",
            (key, key)).fetchall()

    def add(self, ref: str, file: Path | None = None, use: T.MaterialUse | None = None) -> None:
        ref = normal(ref)
        key = posixpath.normpath(ref)
        if os.name == "nt" or re.match("^[a-zA-Z]:/", key):
            key = key.casefold()
        if use:
            self.uses[key].append(use)
        if key not in self.inputs or file is not None:
            self.inputs[key] = ref, file

    def project(self, path: Path) -> None:
        # Project files are untrusted. Do not follow arbitrary external or network
        # paths. Only hash regular media below the project root, or explicit inputs.
        resolved = path.resolve()
        root = resolved.parent
        # Only translate the supplied directory alias, never resolve untrusted media paths.
        alias = path.absolute().parent
        if alias != root and alias.resolve() != root:
            alias = root
        if resolved in self.projects:
            return
        self.projects.add(resolved)
        for raw, relative, use in project_references(path):
            name = normal(raw)
            if not name or Path(name).suffix.lower() not in _AUDIO:
                continue
            if name.startswith("//") or "://" in name:
                self.add(name, use=use)
                continue
            ref = name if name.startswith("/") or re.match("^[a-zA-Z]:/", name) else str(root / name)
            for candidate in (ref, str(root / normal(relative)) if relative else ref):
                local = Path(os.path.normpath(candidate))
                if alias != root and local.is_relative_to(alias):
                    local = root / local.relative_to(alias)
                if not local.is_relative_to(root):
                    continue
                children = (x for x in reversed(local.parents) if x != root and x.is_relative_to(root))
                if any(x.is_symlink() or x.is_junction() for x in children):
                    continue
                if not local.is_symlink() and local.is_file():
                    self.add(str(local), local, use)
                    break
            else:
                self.add(ref, use=use)

    def files(self, value: str) -> None:
        p = Path(value)
        if p.is_dir():
            for base, dirs, files in os.walk(p):
                dirs.sort()
                for name in sorted(files):
                    child = Path(base) / name
                    if child.suffix.lower() in _PROJECT | _AUDIO and not child.is_symlink():
                        self.files(str(child))
            return
        if p.suffix.lower() in _PROJECT:
            try:
                self.project(p)
            except (ValueError, TypeError, IndexError, KeyError, AttributeError, OSError, msgspec.DecodeError, RecursionError):
                self.errors.append(value)
        elif p.suffix.lower() in _AUDIO:
            self.add(str(p.absolute()), p if p.is_file() else None)
        else:
            self.errors.append(value)

    def old_manifests(self) -> dict[str, set[str]]:
        result = defaultdict(set)
        for folder, glob in [(self.ws.data / "Manifests", "*.json"), (self.ws.library / "REAPER", "*/handoff-*.json")]:
            for p in folder.glob(glob):
                try:
                    if p.is_symlink() or p.stat().st_size > 4 * 1024**2:
                        continue
                    doc = json.loads(p.read_bytes())
                    for item in doc.get("items", [doc]):
                        if isinstance(item.get("file"), str) and isinstance(item.get("sample"), str):
                            result[normal(item["file"]).split("/")[-1].casefold()].add(item["sample"])
                except (ValueError, AttributeError, TypeError, OSError, RecursionError):
                    continue
        return result

    def locate(self, sample: str | None, source: str | None = None,
               start: float | None = None, end: float | None = None) -> T.MaterialOrigin | None:
        row = self.conn.execute(
            "SELECT s.name, a.source_id, s.src_start, s.src_end FROM active_sample s JOIN sound_asset a ON s.asset_id=a.id WHERE s.id=?",
            (sample,)).fetchone() if sample else None
        if row and not source:
            source, start, end = row[1:]
        if not row and not source:
            return None
        src = self.conn.execute("SELECT path, media_state FROM source WHERE id=?", (source,)).fetchone()
        online = bool(src and src[1] != "released" and Path(src[0]).is_file())
        return dict(sampleId=sample if row else None, name=row[0] if row else Path(src[0]).name if src else "",
                    sourceId=source, start=start, end=end, online=online, segments=[])

    def segments(self, hit: T.MaterialOrigin, row: Origin | None,
                 uses: Sequence[T.MaterialUse]) -> list[T.MaterialSegment]:
        aid = row["asset_id"] if row else None
        sample = self.conn.execute('SELECT asset_id, start, "end" FROM active_sample WHERE id=?', (hit["sampleId"],)).fetchone()
        local = None
        if sample and sample[0] == aid:
            asset = assets.get(self.conn, aid)
            local = Mapping.of(asset["mapping"])
            frame = 1 / assets.rate_of(self.conn, asset)
        mapping = Mapping.of(json.loads(row["file_mapping"])) if row and row["file_mapping"] else None
        groups = {}
        for use in uses or [None]:
            a, b = hit["start"], hit["end"]
            precision = "export" if row else "sample" if sample else "source"
            if use:
                use = use.copy()
                if not use["reason"]:
                    if not mapping:
                        use["reason"] = "mapping"
                    elif use["fileEnd"] > mapping.duration + 1e-9 or use["fileEnd"] <= use["fileStart"]:
                        use["reason"] = "bounds"
                    else:
                        a, b = mapping.to_source(use["fileStart"]), mapping.to_source(use["fileEnd"])
                        precision = "exact"
            key = (round(a, 9), round(b, 9), precision)
            if key not in groups:
                segment = dict(start=a, end=b, precision=precision, assetId=None, localStart=None, localEnd=None, uses=[])
                if local:
                    try:
                        x, y = local.to_local(a), local.to_local(b)
                        if sample[1]-frame <= x < y <= sample[2]+frame and max(sample[1], x) < min(sample[2], y):
                            segment.update(assetId=aid, localStart=max(sample[1], x), localEnd=min(sample[2], y))
                    except CoreError:
                        pass
                groups[key] = segment
            if use:
                groups[key]["uses"].append(use)
        return list(groups.values())

    def digest(self, file: Path) -> str | None:
        try:
            size = file.stat().st_size
            if size <= self.budget:
                self.budget -= size
                with file.open("rb") as stream:
                    return hashlib.file_digest(stream, "sha256").hexdigest()
        except OSError:
            self.errors.append(str(file))
        return None

    def match(self, ref: str, file: Path | None, uses: Sequence[T.MaterialUse] = ()) -> T.MaterialMatch:
        return _Match(self, ref, uses).resolve(file)

    def run(self, p: T.MaterialQuery) -> T.MaterialReport:
        for item in p.get("paths", []):
            try:
                self.files(item)
            except (OSError, ValueError):
                self.errors.append(item)
        for item in pasted(p.get("text", "")):
            self.add(item)
        return {"rows": [self.match(*args, self.uses[key]) for key, args in self.inputs.items()], "errors": self.errors}


class _Match:
    """Evidence and candidates for one reference. A conflict ends the search."""

    def __init__(self, lookup: Lookup, ref: str, uses: Sequence[T.MaterialUse]) -> None:
        self.lookup = lookup
        self.conn = lookup.conn
        self.ref = ref
        self.uses = uses
        self.filename = ref.split("/")[-1]
        self.name = self.filename.casefold()
        self.key = short_key(self.name) or (m[1] if (m := _KEY.search(self.name)) else None)
        self.ot = parse_ot1(self.name)
        self.hits: dict[tuple[Any, ...], T.MaterialOrigin] = {}

    def resolve(self, file: Path | None) -> T.MaterialMatch:
        digest = self.lookup.digest(file) if file else None
        if digest and file:
            verified = self.by_content(file, digest)
            if verified is not None:
                return verified
        named = self.by_name(digest)
        if named is not None:
            return named
        if self.ot:
            return self.ot_interval(self.ot)
        if digest and self.legacy_digest(digest):
            return self.result("legacy")
        if self.manifest():
            return self.result("manifest")
        if (span := _SPAN.search(self.name)) and self.legacy_interval(span):
            return self.result("interval")
        if not file and self.name and not self.key:
            return self.partial()
        return self.result("unknown")

    def result(self, method: str) -> T.MaterialMatch:
        return dict(input=self.ref, uses=list(self.uses), evidence=method, candidates=list(self.hits.values()))

    def put(self, sample: str | None, source: str | None = None, start: float | None = None,
            end: float | None = None, *, origin: Origin | None = None) -> None:
        hit = self.lookup.locate(sample, source, start, end)
        if hit is None:
            return
        if origin:
            hit.update(originalSampleId=origin["sample_id"] or None, originalAssetId=origin["asset_id"],
                       originalName=origin["sample_name"], segmentId=origin["segment_id"],
                       sampleRange=[origin["sample_start"], origin["sample_end"]] if origin["sample_start"] is not None else None,
                       exportId=origin["export_id"])
            if not hit["sampleId"] and hit["originalName"]:
                hit["name"] = hit["originalName"]
        hit["segments"] = self.lookup.segments(hit, origin, self.uses)
        self.hits[(hit["sampleId"], hit["sourceId"], hit["start"], hit["end"], hit.get("originalSampleId"),
                   hit.get("originalAssetId"), hit.get("exportId"))] = hit

    def collect(self, rows: Iterable[Origin]) -> None:
        for r in rows:
            self.put(r["sample_id"], r["source_id"], r["src_start"], r["src_end"], origin=r)

    def consistent(self, row: Origin) -> bool:
        ot = self.ot
        if not ot:
            return True
        if not row["source_id"].startswith(ot["source"]) or not (row["export_id"] or "").startswith(ot["version"]):
            return False
        if ot["sample"] and not row["sample_id"].startswith(ot["sample"]):
            return False
        return ot["local"] or (round(row["src_start"] * 1000) == round(ot["start"] * 1000)
                               and round(row["src_end"] * 1000) == round(ot["end"] * 1000))

    def by_content(self, file: Path, digest: str) -> T.MaterialMatch | None:
        known = self.conn.execute("SELECT * FROM export_origin WHERE sha256=?", (digest,)).fetchall()
        if known:
            named = [r for r in known if normal(r["filename"]).casefold() == self.name]
            self.collect(named or known)
            return self.result("digest" if any(map(self.consistent, known)) else "conflict")
        if file.suffix.lower() not in (".wav", ".wave"):
            return None
        try:
            if self.ot:
                with file.open("rb") as stream:
                    if stream.read(4) != b"RIFF":
                        return self.result("conflict")
            embedded = otwav.read(file)
        except (OSError, ValueError, TypeError, IndexError, KeyError, OverflowError, RecursionError, CoreError):
            return self.result("conflict")
        return self.embedded(embedded) if embedded else None

    def embedded(self, embedded: dict[str, Any]) -> T.MaterialMatch:
        points = embedded["mapping"]
        sample_range = embedded.get("sampleRange") or [None, None]
        origin = dict(sample_id=embedded.get("sampleId") or "", source_id=embedded["sourceId"],
                      asset_id=embedded["assetId"], segment_id=embedded.get("segmentId"),
                      src_start=points[0][1], src_end=points[-1][1], file_mapping=json.dumps(points),
                      sample_name=None, sample_start=sample_range[0], sample_end=sample_range[1],
                      export_id=embedded["exportId"])
        if origin["sample_id"]:
            identity = self.conn.execute("SELECT s.asset_id,a.source_id FROM active_sample s "
                                         "JOIN sound_asset a ON a.id=s.asset_id WHERE s.id=?",
                                         (origin["sample_id"],)).fetchone()
            if identity and tuple(identity) != (origin["asset_id"], origin["source_id"]):
                return self.result("conflict")
        self.collect([origin])
        return self.result("embedded" if self.consistent(origin) else "conflict")

    def by_name(self, digest: str | None) -> T.MaterialMatch | None:
        exact = self.lookup.origins(name=self.filename)
        rows = exact or (self.lookup.origins(key=self.key) if self.key else [])
        if not rows:
            return None
        valid = [r for r in rows if self.consistent(r)]
        if not valid or (digest and not self.ot):
            return self.result("conflict")
        if digest:
            # Metadata stripped or transcoded. Never apply a historical map to an unverified file.
            for r in valid:
                self.put(r["sample_id"], r["source_id"], r["src_start"], r["src_end"])
            return self.result("interval")
        self.collect(valid)
        return self.result("filename" if exact else "key")

    def ot_interval(self, ot: dict[str, Any]) -> T.MaterialMatch:
        if not ot["local"]:
            for src in self.conn.execute("SELECT id,duration FROM source WHERE id LIKE ?", (ot["source"]+"%",)):
                if ot["end"] <= src[1]+.001:
                    ids = self.conn.execute("SELECT s.id FROM active_sample s JOIN sound_asset a ON s.asset_id=a.id "
                                            "WHERE a.source_id=? AND s.id LIKE ?", (src[0], ot["sample"]+"%")).fetchall() if ot["sample"] else []
                    for sid in ids or [(None,)]:
                        self.put(sid[0], src[0], ot["start"], ot["end"])
        return self.result("interval" if self.hits else "unknown")

    def legacy_digest(self, digest: str) -> bool:
        # Before 0032 the reusable file table already stored digests and full names.
        rows = self.conn.execute("SELECT path FROM export_file WHERE sha256=?", (digest,))
        for path, in rows:
            old_name = normal(path).split("/")[-1]
            if old_name.casefold() == self.name:
                continue
            for hit in self.lookup.match(old_name, None, self.uses)["candidates"]:
                self.hits[(hit["sampleId"], hit["sourceId"], hit["start"], hit["end"])] = hit
        return bool(self.hits)

    def manifest(self) -> bool:
        name, key = self.name, self.key
        if self.lookup.legacy is None:
            self.lookup.legacy = self.lookup.old_manifests()
        for sid in sorted(self.lookup.legacy.get(name, ())):
            self.put(sid)
        if not self.hits and key:
            for filename, ids in self.lookup.legacy.items():
                if key in filename:
                    for sid in sorted(ids):
                        self.put(sid)
        return bool(self.hits)

    def legacy_interval(self, span: re.Match[str]) -> bool:
        start, end = seconds(*span.groups()[1:4]), seconds(*span.groups()[4:])
        for src in self.conn.execute("SELECT id, duration FROM source WHERE id LIKE ?", (span[1]+"%",)):
            if not start < end <= src[1]+0.001:
                continue
            ids = self.conn.execute(
                "SELECT s.id FROM active_sample s JOIN sound_asset a ON s.asset_id=a.id WHERE a.source_id=? "
                "AND abs(s.src_start-?)<=0.001 AND abs(s.src_end-?)<=0.001", (src[0], start, end)).fetchall()
            for sid in ids or [(None,)]:
                self.put(sid[0], src[0], start, end)
        return bool(self.hits)

    def partial(self) -> T.MaterialMatch:
        name = self.name
        self.collect(self.conn.execute("SELECT * FROM export_origin WHERE instr(lower(filename),?)>0 LIMIT 51", (name,)))
        if not self.hits:
            for sid, in self.conn.execute("SELECT id FROM active_sample WHERE instr(lower(name),?)>0 LIMIT 51", (name,)):
                self.put(sid)
        if len(self.hits) > 50:
            return dict(input=self.ref, uses=list(self.uses), evidence="broad", candidates=[])
        return self.result("partial" if self.hits else "unknown")
