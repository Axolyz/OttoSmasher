"""Desktop folder picker operations. The copy runs after the original Core exits."""
from __future__ import annotations

import json
import os
import shutil
import sqlite3
import sys
import tempfile
from contextlib import closing
from pathlib import Path
from zipfile import BadZipFile

from ..core.errors import CoreError
from ..core.sources import path_key
from . import db, backups
from .workspace import Workspace, WorkspaceLock


class InvalidWorkspace(ValueError):
    pass


def check_existing(root: Path) -> None:
    ws = Workspace(root)
    if not ws.db_path.is_file() or ws.data.is_symlink() or ws.db_path.is_symlink():
        raise InvalidWorkspace("invalid")
    try:
        with closing(db.connect(ws.db_path, readonly=True)) as conn:
            tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if not {"schema_migrations", "source", "sample", "sound_asset", "media_file"} <= tables or not db.current_version(conn):
                raise InvalidWorkspace("invalid")
            if db.current_version(conn) > db.bundled_migrations()[-1].version:
                raise InvalidWorkspace("newer")
    except sqlite3.DatabaseError as exc:
        raise InvalidWorkspace("invalid") from exc
    lock = WorkspaceLock(ws)
    lock.acquire()
    lock.release()


def check_empty(src: Path | None, dest: Path) -> None:
    if src is not None and (dest == src or src in dest.parents or dest in src.parents):
        raise InvalidWorkspace("nested")
    if any(Workspace(p).db_path.is_file() for p in dest.parents):
        raise InvalidWorkspace("nested")
    if src is None:
        dest.mkdir(parents=True, exist_ok=True)
    if not dest.is_dir() or any(p.name not in {".DS_Store", "desktop.ini"} or not p.is_file() for p in dest.iterdir()):
        raise InvalidWorkspace("occupied")


def _rewrite(value, src: Path, dest: Path):
    if isinstance(value, dict):
        return {k: _rewrite(v, src, dest) for k, v in value.items()}
    if isinstance(value, list):
        return [_rewrite(v, src, dest) for v in value]
    if isinstance(value, str) and Path(value).is_absolute():
        path = Path(os.path.normpath(value))
        if path.is_relative_to(src):
            return str(dest / path.relative_to(src))
    return value


def _relocate(file: Path, src: Path, dest: Path) -> None:
    # Older migration backups may not have every column. Keep their schema intact.
    columns = {
        "source": ("path", "import_root", "subtitle_path"), "media_file": ("path",),
        "source_root": ("path",), "export_file": ("path",), "user_dictionary": ("compiled_path",),
        "file_hash_cache": ("path",), "job": ("params", "result"), "setting": ("value",),
    }
    with closing(db.connect(file)) as conn, db.transaction(conn):
        if not db.current_version(conn):
            return
        for table, fields in columns.items():
            names = {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}
            for field in fields:
                if field not in names:
                    continue
                is_json = table in ("job", "setting")
                # Job results can be large. Keep rowid stable while streaming this column.
                for row, raw in conn.execute(f"SELECT rowid, {field} FROM {table} NOT INDEXED WHERE {field} IS NOT NULL ORDER BY rowid"):
                    value = json.loads(raw) if is_json else raw
                    updated = _rewrite(value, src, dest)
                    if updated == value:
                        continue
                    if table == "source" and field == "path" and "path_key" in names:
                        conn.execute("UPDATE source SET path_key=? WHERE rowid=?", (path_key(updated), row))
                    conn.execute(f"UPDATE {table} SET {field}=? WHERE rowid=?", (json.dumps(updated, ensure_ascii=False) if is_json else updated, row))
        if conn.execute("PRAGMA quick_check").fetchone()[0] != "ok":
            raise InvalidWorkspace("invalid")


def _copy(src: Path, stage: Path, dest: Path) -> None:
    ws = Workspace(src)
    lock = WorkspaceLock(ws)
    lock.acquire()
    try:
        def ignore(folder, entries):
            path = Path(folder)
            skip = {".DS_Store", "desktop.ini"} if path == src else set()
            if path == ws.data:
                skip |= {"core.lock", "agent-endpoint.json", "agent-endpoint.tmp", "Cache", "Staging",
                         "library.sqlite3", "library.sqlite3-wal", "library.sqlite3-shm", "library.sqlite3-journal"}
            for name in set(entries) - skip:
                item = path / name
                if item.is_symlink() or item.is_junction():
                    raise InvalidWorkspace("link")
            return skip

        # Copy only into private staging. External sources remain external by design.
        shutil.copytree(src, stage, ignore=ignore, dirs_exist_ok=True)
        with closing(db.connect(ws.db_path, readonly=True)) as conn:
            if (db.current_version(conn) >= 31
                    and conn.execute("SELECT 1 FROM removal_guard LIMIT 1").fetchone()):
                raise InvalidWorkspace("invalid")
            db.backup_to(conn, Workspace(stage).db_path)
    finally:
        lock.release()
    target = Workspace(stage)
    _relocate(target.db_path, src, dest)
    for file in target.backups.glob("*.sqlite3"):
        if not file.is_file() or any(Path(str(file) + ext).exists() for ext in ("-wal", "-shm", "-journal")):
            continue
        try:
            with closing(sqlite3.connect(file.resolve().as_uri() + "?immutable=1", uri=True)) as c:
                version = db.current_version(c)
            if not version:
                continue
            backups.verify_db(file, version)
        except (sqlite3.DatabaseError, ValueError):
            continue
        _relocate(file, src, dest)
    for file in target.backups.glob("library-v*.sqlite3.zip"):
        if not backups.NAME.fullmatch(file.name):
            continue
        with tempfile.TemporaryDirectory(dir=stage) as td:
            plain = Path(td) / backups.MEMBER
            try:
                backups.read_archive(file, plain)
                backups.verify_db(plain, backups.identity(file)[0])
            except (ValueError, sqlite3.DatabaseError, BadZipFile):
                continue
            _relocate(plain, src, dest)
            backups.archive(plain, file, replacing_copy=True)
    for file in target.jobs.glob("*/input.json"):
        value = json.loads(file.read_text(encoding="utf-8"))
        updated = _rewrite(value, src, dest)
        if value != updated:
            file.write_text(json.dumps(updated, ensure_ascii=False), encoding="utf-8")


def create(src: Path, dest: Path, *, copy: bool) -> None:
    check_empty(src, dest)
    with tempfile.TemporaryDirectory(prefix=".otto-", dir=dest) as tmp:
        stage = Path(tmp)
        if copy:
            _copy(src, stage, dest)
        ws = Workspace(stage)
        ws.ensure()
        if not copy:
            with closing(db.connect(ws.db_path)) as conn:
                db.migrate(conn, ws.backups)
        # Publish Data last. Never merge with an existing workspace.
        items = sorted(stage.iterdir(), key=lambda p: p.name == "Data")
        if any(os.path.lexists(dest / item.name) for item in items):
            raise InvalidWorkspace("occupied")
        moved = []
        try:
            for item in items:
                item.rename(dest / item.name)
                moved.append(item)
        except OSError:
            for item in reversed(moved):
                (dest / item.name).rename(item)
            raise


def main(action: str, current: str, selected: str, source: str | None = None) -> None:
    if action == "first":
        # No active workspace yet. Core initializes the empty folder on startup.
        target = Path(selected).resolve()
        if source:
            root = Path(source).resolve()
            if not root.is_dir():
                raise InvalidWorkspace("missingSource")
            if root.is_relative_to(target) or target.is_relative_to(root):
                raise InvalidWorkspace("sourceOverlap")
        check_empty(None, target)
        return
    src, dest = Path(current).resolve(), Path(selected).resolve(strict=True)
    if action == "open":
        check_existing(dest)
    elif action == "empty":
        check_empty(src, dest)
    elif action in ("new", "copy"):
        create(src, dest, copy=action == "copy")
    else:
        raise ValueError(action)


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except InvalidWorkspace as error:
        print(json.dumps({"error": str(error)}))
    except CoreError as error:
        print(json.dumps({"error": error.code}))
    except (OSError, sqlite3.Error, ValueError) as error:
        print(json.dumps({"error": "io", "detail": str(error)}))
    else:
        print("{}")
