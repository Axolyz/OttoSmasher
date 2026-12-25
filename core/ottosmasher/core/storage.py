"""Manual storage maintenance (DECISIONS §11). No background deletion."""
from __future__ import annotations

import hashlib
import os
import re
import tempfile
from collections import defaultdict
from contextlib import closing
import sqlite3
import time
from pathlib import Path
from typing import Any

from ..store.workspace import Workspace, ensure_output, output_failure
from ..jobs.artifacts import INTERMEDIATE_JOBS, archive_alignment, cache_file, intermediate_files, job_directory, regular_files
from ..store import db, upgrade
from ..store.removal import removal, dispose
from . import storage_review as review
from .json_codec import loads
from .errors import CoreError

RECENT = 15 * 60


def _walk(root: Path) -> list[tuple[Path, int, float]]:
    return list(regular_files(root))


def _inventory(ws: Workspace):
    # Count each regular file once. Derived rows live inside SQLite.
    groups = defaultdict(list)
    total = 0
    for f in regular_files(ws.root):
        p, size, _ = f
        total += size
        parts = p.relative_to(ws.root).parts
        if len(parts) == 2 and parts[0] == "Data" and parts[1] in (
                "library.sqlite3", "library.sqlite3-wal", "library.sqlite3-shm", "library.sqlite3-journal"):
            key = "database"
        elif parts[0] == "Models":
            key = "models"
        elif len(parts) >= 3 and parts[0] == "Data":
            key = {"Cache": "cache", "Staging": "cache", "Jobs": "jobs", "Measurements": "measurements",
                   "Backups": "backups"}.get(parts[1], "other")
        elif len(parts) >= 3 and parts[0] == "Library":
            key = {"Tracks": "tracks", "Independent": "independent", "Exports": "exports",
                   "REAPER": "exports", "DragOut": "dragOut"}.get(parts[1], "other")
        else:
            key = "other"
        groups[key].append(f)
    return total, groups


class StorageService:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, jobs: Any) -> None:
        self.conn = conn
        self.ws = ws
        self.jobs = jobs
        self.retained_render: Path | None = None

    def output_folder(self, area: str) -> str:
        name = {"exports": "Exports", "reaper": "REAPER"}[area]
        return str(ensure_output(self.ws.library / name))

    def retain_render(self, path: Path | None) -> bool:
        self.retained_render = path
        return True

    def _cache_files(self, files):
        protected = review.registered(self.conn, self.ws)
        cache = self.ws.data / "Cache"
        for f in files:
            p = f[0]
            if p == self.retained_render or review.file_key(p) in protected:
                continue
            if p.is_relative_to(cache) and cache_file(p.relative_to(cache)):
                yield f
            elif p.parent == self.ws.staging and re.fullmatch(r"[a-f0-9]{32}\.(wav|mp4|mkv|mov)", p.name):
                yield f

    def _drag_files(self, media="audio", *, verify: bool = False):
        root = self.ws.library / "DragOut"
        video = media == "video"
        allowed = [root / "Video"] if video else [root, root / "Audio"]
        protected = review.registered(self.conn, self.ws, include_drag=False)
        for key, name, size, modified, digest in self.conn.execute(
            "SELECT stable_key, path, size, mtime_ns, sha256 FROM export_file WHERE kind=?", ("drag-video" if video else "drag-wav",)
        ).fetchall():
            path = Path(name)
            if (path.parent not in allowed or path.suffix not in ((".mp4", ".mov") if video else (".wav",))
                    or root.is_symlink() or root.is_junction() or path.parent.is_symlink() or path.parent.is_junction() or path.is_symlink()):
                continue
            try:
                stat = path.stat()
            except FileNotFoundError:
                yield key, path, 0, True
                continue
            except OSError as exc:
                raise output_failure(root) from exc
            unchanged = review.file_key(path) not in protected and (stat.st_size, stat.st_mtime_ns) == (size, modified)
            if verify and unchanged:
                try:
                    with path.open("rb") as f:
                        unchanged = hashlib.file_digest(f, "sha256").hexdigest() == digest
                except OSError:
                    unchanged = False
            yield key, path, stat.st_size, unchanged

    def clean_drag_out(self, permanent=False, media="audio") -> dict[str, int]:
        """Explicit only. Never follow links, delete unregistered files or touch another workspace."""
        self._require_idle()
        files = freed = skipped = 0
        with removal(self.conn, self.ws.root, permanent) as remove:
            paths = []
            for key, path, size, unchanged in self._drag_files(media, verify=True):
                if not unchanged:
                    skipped += 1
                    continue
                if size:
                    paths.append(path)
                    files += 1
                    freed += size
                self.conn.execute("DELETE FROM export_file WHERE stable_key=? AND kind IN ('drag-wav','drag-video')", (key,))
            remove(paths)
        return {"files": files, "bytes": freed, "skipped": skipped}

    # ------------------------------------------------------------ 统计

    def _cleanable(self) -> list[tuple[Path, int, float, Path | None]]:
        cache = _walk(self.ws.data / "Cache") + _walk(self.ws.staging)
        return [(*f, None) for f in self._cache_files(cache)] + self._job_cleanable()

    def _job_cleanable(self) -> list[tuple[Path, int, float, Path | None]]:
        files = []
        for jid, kind in self.conn.execute("SELECT id, kind FROM job WHERE status='succeeded'"):
            if kind not in INTERMEDIATE_JOBS:
                continue
            job = job_directory(self.ws.jobs, jid)
            if job is None:
                continue
            plan = ()
            if kind in ("f0.measure", "speech.analyze", "acoustic.measure") and (job / "f0").is_dir():
                params, result = self.conn.execute("SELECT params, result FROM job WHERE id=?", (jid,)).fetchone()
                params = loads(params)
                plan = params.get("plan") or params.get("f0") or (loads(result) or {}).get("f0") or ()
            files.extend(intermediate_files(job, kind, self.ws.f0, plan))
        protected = review.registered(self.conn, self.ws)
        return [f for f in files if review.file_key(f[0]) not in protected]

    def _parts(self):
        parts = defaultdict(list)
        now = time.time()
        for p, size, m, other in self._job_cleanable():
            if now - m >= RECENT and (other is None or p.read_bytes() == other.read_bytes()):
                parts[p.relative_to(self.ws.jobs).parts[0]].append((p, size, m))
        for jid, in self.conn.execute("SELECT id FROM job WHERE kind='separate' AND status IN ('failed','interrupted','cancelled')"):
            folder = job_directory(self.ws.jobs, jid)
            if folder:
                parts[jid].extend((p, size, m) for p, size, m in _walk(folder / "input")
                                  if p.parent == folder / "input" and re.fullmatch(r"input-[0-9]+[.]wav", p.name))
        protected = review.registered(self.conn, self.ws)
        for jid in parts:
            parts[jid] = [f for f in parts[jid] if review.file_key(f[0]) not in protected]
        return parts

    def _entries(self, area, parts=None):
        if area == "backups":
            return review.backup_entries(self.ws)
        if area == "jobs":
            return review.job_entries(self.conn, self.ws, self._parts() if parts is None else parts)
        if area == "residuals":
            return review.residual_entries(self.conn, self.ws)
        raise CoreError("storage-selection")

    def review(self, area):
        return [e.row for e in self._entries(area)]

    def compact(self):
        self._require_idle()
        # Validate the compact copy before SQLite's atomic online backup into the live DB.
        with tempfile.TemporaryDirectory(dir=self.ws.data) as temp:
            target = db.backup_to(self.conn, Path(temp) / "compact")
            with closing(db.connect(target)) as c:
                upgrade.compact(c)
                c.backup(self.conn)
        self.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        return self.report()

    def report(self) -> dict[str, Any]:
        now = time.time()
        total, groups = _inventory(self.ws)
        cache = groups["cache"]
        cleanable_cache = list(self._cache_files(cache))
        job_files = self._job_cleanable()
        job_contents = groups["jobs"]
        lib = self.ws.library

        def usage(key):
            files = groups[key]
            return {"key": key, "bytes": sum(s for _, s, _ in files), "cleanable": 0, "files": len(files), "recent": 0}

        speech_index = self.conn.execute("SELECT COALESCE(SUM(length(data)), 0), COUNT(*) FROM speech_index").fetchone()
        metrics = self.conn.execute("SELECT COALESCE(SUM(length(metrics)), 0), COUNT(*) FROM acoustic_metric").fetchone()
        drag = [f for f in self._drag_files() if f[2]]
        videos = [f for f in self._drag_files("video") if f[2]]
        cats = [
            {"key": "dragVideo", "bytes": sum(f[2] for f in videos), "cleanable": sum(f[2] for f in videos if f[3]),
             "files": len(videos), "recent": 0},
            {"key": "dragOut", "bytes": sum(f[2] for f in drag), "cleanable": sum(f[2] for f in drag if f[3]),
             "files": len(drag), "recent": 0},
            {"key": "cache", "bytes": sum(s for _p, s, _m in cache), "cleanable": sum(s for _p, s, m in cleanable_cache if now - m >= RECENT),
             "files": len(cache), "recent": sum(1 for _p, _s, m in cache if now - m < RECENT)},
            {"key": "searchIndex", "bytes": int(speech_index[0]) + int(metrics[0]), "cleanable": int(speech_index[0]) + int(metrics[0]),
             "files": int(speech_index[1]) + int(metrics[1]), "recent": 0},
            usage("measurements"), usage("tracks"), usage("independent"), usage("exports"),
            {"key": "jobs", "bytes": sum(s for _p, s, _m in job_contents), "cleanable": sum(s for _p, s, m, _formal in job_files if now - m >= RECENT and (_formal is None or _p.read_bytes() == _formal.read_bytes())),
             "files": len(job_contents), "recent": sum(1 for _p, _s, m, _formal in job_files if now - m < RECENT)},
            usage("database"), usage("backups"), usage("models"),
        ]
        # 按原片：库内持久音轨（分离、拉平、回导）与独立化切片的占用（引用来自数据库，不靠路径字符串）
        per: dict[str, dict[str, Any]] = {}
        for sid, work, episode, path, rel in self.conn.execute(
            "SELECT DISTINCT a.source_id, s.work, s.episode, s.path, m.path FROM sound_asset a JOIN source s ON s.id = a.source_id"
            " JOIN asset_storage st ON st.asset_id = a.id JOIN media_file m ON m.id = st.media_file_id WHERE m.location = 'library'"
        ):
            p = self.ws.root / rel
            try:
                size = p.stat().st_size
            except OSError:
                continue
            row = per.setdefault(sid, {"sourceId": sid, "name": " ".join(x for x in (work, episode) if x) or Path(path).stem, "bytes": 0, "files": 0})
            row["bytes"] += size
            row["files"] += 1
        registered_drag = {p for _, p, _, _ in drag + videos}
        groups["other"].extend(f for f in groups["dragOut"] if f[0] not in registered_drag)
        cats.append(usage("other"))
        free = self.conn.execute("SELECT page_size*freelist_count FROM pragma_page_size,pragma_freelist_count").fetchone()[0]
        return {"categories": cats, "sources": sorted(per.values(), key=lambda r: -r["bytes"]),
                "total": total, "reusable": free, "originCount": self.conn.execute("SELECT COUNT(*) FROM export_origin").fetchone()[0],
                "folders": {"dragOut": str(lib / "DragOut"), "exports": str(lib / "Exports"),
                            "reaper": str(lib / "REAPER"), "models": str(self.ws.models), "other": str(self.ws.root),
                            "measurements": str(self.ws.data / "Measurements"), "tracks": str(lib / "Tracks"),
                            "jobs": str(self.ws.jobs), "database": str(self.ws.db_path), "backups": str(self.ws.backups),
                            "independent": str(lib / "Independent"), "cache": str(self.ws.data / "Cache")}}

    def clean_backups(self, ids=(), permanent=False):
        if not ids:
            raise CoreError("storage-selection")
        return self.clean_entries("backups", ids, permanent)

    def clean_entries(self, area, ids, permanent=False, intermediate=False):
        self._require_idle()
        parts = self._parts() if area == "jobs" else {}
        chosen = review.selection(self._entries(area, parts), ids, intermediate=intermediate)
        expected = {p: stamp for e in chosen for p, stamp in e.paths.items()}
        paths = list(expected)
        jobs = {e.row["name"] for e in chosen} if area == "jobs" else set()
        if intermediate:
            paths = [p.absolute() for jid in jobs for p, _, _ in parts[jid]]
            jobs.clear()
        if jobs and any(parent in jobs and jid not in jobs for jid, parent in self.conn.execute(
                "SELECT id,retry_of FROM job WHERE retry_of IS NOT NULL")):
            raise CoreError("storage-dependency")
        if area == "backups" and any(os.path.lexists(str(p) + ext) for p in paths
                                     for ext in ("-wal", "-shm", "-journal")):
            raise CoreError("storage-selection")
        size = sum(expected[p][2] for p in paths)
        with removal(self.conn, self.ws.root, permanent) as remove:
            if jobs:
                self.conn.executemany("UPDATE job SET retry_of=NULL WHERE id=?", ((j,) for j in jobs))
                self.conn.executemany("DELETE FROM job WHERE id=?", ((j,) for j in jobs))
            remove(paths, expected=expected)
        for d in sorted({p.parent for p in paths}, reverse=True):
            roots = (self.ws.jobs.absolute(), self.ws.f0.absolute())
            while d.parent != d and any(d != root and d.is_relative_to(root) for root in roots):
                try:
                    d.rmdir()
                except OSError:
                    break
                d = d.parent
        return {"files": len(paths), "bytes": size, "rows": len(jobs)}

    def _busy(self) -> list[str]:
        return [r[0] for r in self.conn.execute("SELECT id FROM job WHERE status IN ('queued', 'running')")]

    def _require_idle(self) -> None:
        if busy := self._busy():
            raise CoreError("storage-busy", jobs=",".join(busy))

    def clean(self, *, derived=False, permanent=False):
        self._require_idle()
        now = time.time()
        count = freed = rows = 0
        for p, size, m, other in self._cleanable():
            if now - m < RECENT or (other is not None and p.read_bytes() != other.read_bytes()):
                continue
            dispose(self.ws.root, p, permanent)
            count += 1
            freed += size
        for jid, in self.conn.execute("SELECT id FROM job WHERE kind IN ('speech.align','speech.analyze') AND status='succeeded'"):
            if (job := job_directory(self.ws.jobs, jid)) is not None:
                n, size = archive_alignment(job, before=now - RECENT)
                count += n
                freed += size
        if derived:
            with db.transaction(self.conn):
                rows += self.conn.execute("DELETE FROM speech_index").rowcount
                rows += self.conn.execute("DELETE FROM acoustic_metric").rowcount
        return {"files": count, "bytes": freed, "rows": rows}
