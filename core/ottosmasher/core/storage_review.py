"""Read-only storage inventories. Execution rebuilds the inventory from the current workspace."""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
import tempfile
import unicodedata
from dataclasses import dataclass
from datetime import datetime, UTC
from pathlib import Path
from typing import Any

from ..jobs.artifacts import job_directory, job_file, regular_files
from ..store import backups
from ..store.removal import identity
from ..store.workspace import Workspace
from .errors import CoreError

File = tuple[Path, int, float]


@dataclass
class Entry:
    row: dict[str, Any]
    paths: dict[Path, tuple[int, ...]]


def entry(path: Path, files: list[File], kind: str, reason: str, **fields) -> Entry:
    key = hashlib.sha256(os.fsencode(path))
    key.update(repr((kind, fields)).encode())
    paths = {p.absolute(): identity(p) for p, _, _ in sorted(files)}
    for p, stamp in paths.items():
        key.update(repr((str(p), stamp)).encode())
    return Entry({"id": key.hexdigest(), "name": path.name, "path": str(path), "kind": kind,
                  "reason": reason, "bytes": sum(f[1] for f in files), "files": len(files), **fields},
                 paths)


def file_key(path: Path) -> str:
    return unicodedata.normalize("NFC", os.path.abspath(path)).casefold()


def registered(conn, ws, *, include_drag=True):
    paths = set()
    for query in ("SELECT path FROM source", "SELECT subtitle_path FROM source",
                  "SELECT path FROM media_file", "SELECT compiled_path FROM user_dictionary",
                  "SELECT path FROM export_file" + ("" if include_drag else " WHERE kind NOT IN ('drag-wav','drag-video')")):
        for path, in conn.execute(query):
            if path:
                paths.add(file_key(ws.root / path))
    return paths


def selection(entries: list[Entry], ids: list[str], *, intermediate=False) -> list[Entry]:
    requested = set(ids)
    result = [e for e in entries if e.row["id"] in requested]
    if (not result or len(result) != len(requested)
            or any(not e.row.get("intermediateFiles") if intermediate else e.row["reason"] != "eligible"
                   for e in result)):
        raise CoreError("storage-selection")
    return result


def backup_entries(ws: Workspace) -> list[Entry]:
    root = ws.backups
    if root.is_symlink() or root.is_junction():
        return []
    rows = []
    interrupted = any(ws.data.glob(".upgrade-*")) or any(root.glob(".archive-*"))
    for path in root.iterdir():
        if path.is_symlink() or path.is_junction() or not path.is_file():
            rows.append(entry(path, list(regular_files(path)) if path.is_dir() else [], "other", "unknown"))
            continue
        st = path.stat()
        files = [(path, st.st_size, st.st_mtime)]
        try:
            version, stamp = backups.identity(path)
        except ValueError:
            rows.append(entry(path, files, "other", "unknown"))
            continue
        reason = "unknown"
        if version >= 18:
            try:
                if st.st_nlink != 1 or any(os.path.lexists(str(path) + ext) for ext in ("-shm", "-wal", "-journal")):
                    raise ValueError("linked or open")
                if path.suffix == ".zip":
                    with tempfile.TemporaryDirectory(dir=ws.data) as tmp:
                        plain = Path(tmp) / backups.MEMBER
                        backups.read_archive(path, plain)
                        backups.verify_db(plain, version)
                else:
                    backups.verify_db(path, version)
                if identity(path) != (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns):
                    raise ValueError("backup changed during verification")
                reason = "eligible"
            except Exception:
                reason = "unverified"
        date = datetime.strptime(stamp, "%Y%m%dT%H%M%S%fZ").replace(tzinfo=UTC).isoformat()
        rows.append(entry(path, files, "archive" if path.suffix == ".zip" else "legacy",
                          reason, date=date, version=version))
    rows.sort(key=lambda e: e.row.get("date", ""), reverse=True)
    valid = [e for e in rows if e.row["reason"] == "eligible"]
    if valid:
        latest = valid[0].row["date"]
        ambiguous = sum(e.row.get("date") == latest for e in rows) > 1 or any(
            e.row["reason"] == "unverified" and e.row["date"] >= latest for e in rows)
        for item in valid:
            if ambiguous or interrupted:
                item.row["reason"] = "uncertain"
            elif item.row["date"] == latest:
                item.row["reason"] = "latest"
    return rows


def job_entries(conn, ws, intermediates) -> list[Entry]:
    rows = []
    protected = registered(conn, ws)
    for jid, kind, status, date, retry in conn.execute(
        "SELECT id,kind,status,coalesce(finished_at,created_at),retry_of FROM job ORDER BY 4 DESC"
    ):
        d = job_directory(ws.jobs, jid)
        if d is None:
            continue
        files = list(regular_files(d))
        reason = "busy" if status in ("queued", "running") else "eligible"
        if reason == "eligible":
            if any(file_key(p) in protected for p, _, _ in files):
                reason = "referenced"
            elif any(not job_file(p.relative_to(d)) for p, _, _ in files):
                reason = "unknown"
        parts = intermediates.get(jid, [])
        rows.append(entry(d, files, kind, reason, date=date, status=status, retryOf=retry,
                          intermediate=sum(s for _, s, _ in parts), intermediateFiles=len(parts)))
    return rows


def _recognized_chunk(folder: Path, files: list[File]) -> bool:
    # Check the format written by models.f0store, including the exact manifest/chunk set.
    import numpy as np
    if not re.fullmatch("[a-f0-9]{16}", folder.name) or not files:
        return False
    try:
        paths = {p for p, _, _ in files}
        manifest = folder / "manifest.json"
        if manifest not in paths:
            return False
        meta = json.loads(manifest.read_bytes())
        if meta["identity"] != folder.name or not meta["chunks"]:
            return False
        expected = {manifest}
        for number, chunk in meta["chunks"].items():
            if not re.fullmatch("[0-9]+", number):
                return False
            p = folder / (number + ".npy")
            if p not in paths:
                return False
            with p.open("rb") as f:
                if np.lib.format.read_magic(f) != (1, 0):
                    return False
                shape, _, dtype = np.lib.format.read_array_header_1_0(f)
                if (shape != (chunk["frames"], 3) or dtype != np.float32
                        or p.stat().st_size != f.tell() + shape[0] * 12):
                    return False
            expected.add(p)
        return expected == paths
    except (ValueError, TypeError, KeyError, OSError, AttributeError, EOFError):
        return False


def residual_entries(conn: sqlite3.Connection, ws: Workspace) -> list[Entry]:
    out = []
    # Abandoned migration folders and jobs without a database row have no reliable owner.
    leftovers = [*ws.data.glob(".upgrade-*"), *ws.data.glob(".remove-*")]
    if ws.jobs.is_dir() and not ws.jobs.is_symlink() and not ws.jobs.is_junction():
        known = {r[0] for r in conn.execute("SELECT id FROM job")}
        leftovers.extend(d for d in ws.jobs.iterdir() if d.name not in known and d.is_dir())
    for folder in leftovers:
        files = list(regular_files(folder))
        if files:
            out.append(entry(folder, files, "other", "unknown"))
    root = ws.f0
    if not root.is_dir() or any(p.is_symlink() or p.is_junction() for p in (root, root.parent)):
        return out
    live = {r[0] for r in conn.execute(
        "SELECT id FROM sound_asset UNION SELECT asset_id FROM asset_storage UNION SELECT asset_id FROM sample"
        " UNION SELECT asset_id FROM measure_run UNION SELECT owner_id FROM measure_head WHERE owner_type='asset'")}
    # Retryable jobs and undoable changes can still hold references outside foreign keys.
    ids = re.compile(r'[0-9a-f]{32}')
    for query in ("SELECT params,affects FROM job WHERE status IN ('interrupted','failed','cancelled','queued','running')",
                  "SELECT c.before,c.after FROM edit_change c JOIN edit e ON e.id=c.edit_id"
                  " WHERE e.undo_of IS NULL AND e.undone_by IS NULL"):
        for pair in conn.execute(query):
            for field in pair:
                if field:
                    live.update(ids.findall(field))
    protected = registered(conn, ws)
    for asset in root.iterdir():
        if not asset.is_dir() or asset.is_symlink() or asset.is_junction():
            continue
        files = list(regular_files(asset))
        if not files:
            continue
        reason = "referenced" if asset.name in live or any(file_key(p) in protected for p, _, _ in files) else "unknown"
        if reason == "unknown" and ids.fullmatch(asset.name):
            groups = {f[0].parent for f in files}
            if all(d.parent == asset and _recognized_chunk(d, [f for f in files if f[0].parent == d]) for d in groups):
                reason = "eligible"
        out.append(entry(asset, files, "f0", reason))
    return sorted(out, key=lambda e: (e.row["reason"] != "eligible", -e.row["bytes"]))
