"""Read-only lookup of external media references (DECISIONS §10)."""
from __future__ import annotations

import hashlib
import json
import os
import posixpath
import re
import unicodedata
from collections import defaultdict
from pathlib import Path

import msgspec

_AUDIO = {".wav", ".wave", ".flac", ".aif", ".aiff", ".mp3", ".m4a", ".ogg", ".opus", ".aac", ".w64", ".wv", ".mp4", ".mov", ".mkv"}
_PROJECT = {".hshp", ".rpp"}
_TIME = r"(\d{2,5})-([0-5]\d)-([0-5]\d\.\d{3})"
_SPAN = re.compile(r"([a-f0-9]{8})_" + _TIME + "-" + _TIME + r"__[a-f0-9]{12}", re.I)
_KEY = re.compile(r"(?<![0-9a-f])[0-9a-f]{12}(?![0-9a-f])", re.I)
_FILE = re.compile(r"""^FILE\s+(?:(["'`])(.*?)\1|(\S+))""", re.I)


def normal(value):
    return unicodedata.normalize("NFC", value.replace("\\", "/"))


def project_references(path: Path):
    if not path.is_file() or path.stat().st_size > 64 * 1024**2:
        raise ValueError("project")
    data = path.read_bytes()
    if path.suffix.lower() == ".rpp":
        stack = []
        text = data.decode("utf-8-sig")
        if not text.lstrip().startswith("<REAPER_PROJECT"):
            raise ValueError("project")
        for line in text.splitlines():
            line = line.strip()
            if line.startswith("<"):
                stack.append(line[1:].split(" ", 1)[0])
            elif line == ">" and stack:
                stack.pop()
            elif stack and stack[-1] == "SOURCE" and (m := _FILE.match(line)):
                yield m[2] or m[3], None
        return
    doc = json.loads(data) if data.lstrip().startswith(b"{") or data.startswith(b"\xef\xbb\xbf") else msgspec.msgpack.decode(data)
    clips = doc["timeline"]["clips"]
    if not isinstance(clips, list):
        raise ValueError("clips")
    for clip in clips:
        # Flat fields mirror the active take in some versions.
        for take in clip.get("takes") or [clip]:
            absolute, relative = take.get("source_path"), take.get("source_path_relative")
            if absolute or relative:
                yield absolute or relative, relative


def pasted(text):
    for line in text.splitlines():
        line = line.strip(" \t\"'`")
        if not line:
            continue
        keys = list(_KEY.finditer(line))
        if len(keys) > 1:
            yield from (m[0] for m in keys)
        else:
            yield line


def seconds(h, m, s):
    return int(h)*3600 + int(m)*60 + float(s)


class Lookup:
    def __init__(self, conn, ws):
        self.conn, self.ws = conn, ws
        self.inputs = {}
        self.errors = []
        self.budget = 256 * 1024**2
        self.legacy = None
        self.by_name = defaultdict(list)
        self.by_key = defaultdict(list)
        for row in conn.execute("SELECT * FROM export_origin"):
            filename = normal(row["filename"]).casefold()
            self.by_name[filename].append(row)
            if key := _KEY.search(filename):
                self.by_key[key[0]].append(row)

    def add(self, ref, file=None):
        ref = normal(ref)
        key = posixpath.normpath(ref)
        if os.name == "nt" or re.match("^[a-zA-Z]:/", key):
            key = key.casefold()
        if key not in self.inputs or file is not None:
            self.inputs[key] = ref, file

    def project(self, path):
        # Project files are untrusted. Do not follow arbitrary external or network
        # paths. Only hash regular media below the project root, or explicit inputs.
        root = path.resolve().parent
        for raw, relative in project_references(path):
            name = normal(raw)
            if not name or Path(name).suffix.lower() not in _AUDIO:
                continue
            if name.startswith("//") or "://" in name:
                self.add(name)
                continue
            ref = name if name.startswith("/") or re.match("^[a-zA-Z]:/", name) else str(root / name)
            for candidate in (ref, str(root / normal(relative)) if relative else ref):
                local = Path(os.path.normpath(candidate))
                if local.is_relative_to(root) and not any(x.is_symlink() for x in (local, *local.parents) if x != root and x.is_relative_to(root)) and local.is_file():
                    self.add(str(local), local)
                    break
            else:
                self.add(ref)

    def files(self, value):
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
            except (ValueError, TypeError, KeyError, AttributeError, OSError, msgspec.DecodeError, RecursionError):
                self.errors.append(value)
        elif p.suffix.lower() in _AUDIO:
            self.add(str(p.absolute()), p if p.is_file() else None)
        else:
            self.errors.append(value)

    def old_manifests(self):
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

    def locate(self, sample, source=None, start=None, end=None):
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
                    sourceId=source, start=start, end=end, online=online)

    def match(self, ref, file):
        name = ref.split("/")[-1].casefold()
        key = _KEY.search(name)
        digest = None
        if file:
            try:
                size = file.stat().st_size
                if size <= self.budget:
                    self.budget -= size
                    with file.open("rb") as stream:
                        digest = hashlib.file_digest(stream, "sha256").hexdigest()
            except OSError:
                self.errors.append(str(file))
        hits = {}

        def put(*args):
            if hit := self.locate(*args):
                hits[(hit["sampleId"], hit["sourceId"], hit["start"], hit["end"])] = hit

        def collect(rows):
            for r in rows:
                put(r["sample_id"], r["source_id"], r["src_start"], r["src_end"])

        def result(method):
            return dict(input=ref, evidence=method, candidates=list(hits.values()))

        if digest:
            collect(self.conn.execute("SELECT * FROM export_origin WHERE sha256=?", (digest,)))
            if hits:
                return result("digest")
        exact = self.by_name.get(name)
        if exact:
            if digest:
                return result("conflict")
            collect(exact)
            return result("filename")
        if key:
            rows = self.by_key.get(key[0])
            if rows:
                if digest:
                    return result("conflict")
                collect(rows)
                return result("key")
        # Before 0032 the reusable file table already stored digests and full names.
        if digest:
            old = self.conn.execute("SELECT path FROM export_file WHERE sha256=?", (digest,)).fetchall()
            if old:
                for path, in old:
                    old_name = normal(path).split("/")[-1]
                    if old_name.casefold() == name:
                        continue
                    for hit in self.match(old_name, None)["candidates"]:
                        hits[(hit["sampleId"], hit["sourceId"], hit["start"], hit["end"])] = hit
                if hits:
                    return result("legacy")
        if self.legacy is None:
            self.legacy = self.old_manifests()
        for sid in sorted(self.legacy.get(name, ())):
            put(sid)
        if not hits and key:
            for filename, ids in self.legacy.items():
                if key[0] in filename:
                    for sid in sorted(ids):
                        put(sid)
        if hits:
            return result("manifest")
        if span := _SPAN.search(name):
            start, end = seconds(*span.groups()[1:4]), seconds(*span.groups()[4:])
            for src in self.conn.execute("SELECT id, duration FROM source WHERE id LIKE ?", (span[1]+"%",)):
                if not start < end <= src[1]+0.001:
                    continue
                ids = self.conn.execute(
                    "SELECT s.id FROM active_sample s JOIN sound_asset a ON s.asset_id=a.id WHERE a.source_id=? "
                    "AND abs(s.src_start-?)<=0.001 AND abs(s.src_end-?)<=0.001", (src[0], start, end)).fetchall()
                for sid in ids or [(None,)]:
                    put(sid[0], src[0], start, end)
            if hits:
                return result("interval")
        if not file and name and not key:
            collect(self.conn.execute("SELECT * FROM export_origin WHERE instr(lower(filename),?)>0 LIMIT 51", (name,)))
            if not hits:
                for sid, in self.conn.execute("SELECT id FROM active_sample WHERE instr(lower(name),?)>0 LIMIT 51", (name,)):
                    put(sid)
            if len(hits) > 50:
                return dict(input=ref, evidence="broad", candidates=[])
        return result("partial" if hits else "unknown")

    def run(self, p):
        for item in p.get("paths", []):
            try:
                self.files(item)
            except (OSError, ValueError):
                self.errors.append(item)
        for item in pasted(p.get("text", "")):
            self.add(item)
        return {"rows": [self.match(*args) for args in self.inputs.values()], "errors": self.errors}
