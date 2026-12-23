"""Upgrade a private copy under WorkspaceLock. Only publish after all checks pass."""
from __future__ import annotations

import hashlib
import os
import shutil
import sqlite3
import tempfile
from contextlib import closing
from pathlib import Path

import msgspec

from ..core.errors import CoreError
from . import backups, db
from .workspace import Workspace


def logical_digest(conn: sqlite3.Connection) -> bytes:
    # Include implicit rowids: ties in several UI lists rely on them.
    digest = hashlib.sha256()
    for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"):
        digest.update(msgspec.msgpack.encode(name))
        quoted = name.replace('"', '""')
        for row in conn.execute(f'SELECT rowid,* FROM "{quoted}" ORDER BY rowid'):
            digest.update(msgspec.msgpack.encode(tuple(row)))
    return digest.digest()


def compact(conn: sqlite3.Connection) -> None:
    before = logical_digest(conn)
    conn.execute("VACUUM")
    if (conn.execute("PRAGMA integrity_check").fetchone()[0] != "ok"
            or conn.execute("PRAGMA foreign_key_check").fetchone() or logical_digest(conn) != before):
        raise ValueError("compaction verification failed")


def open_library(ws: Workspace, progress=None):
    conn = db.connect(ws.db_path)
    start = db.current_version(conn)
    migrations = db.bundled_migrations()
    if not start or start >= migrations[-1].version:
        try:
            return conn, db.migrate(conn, ws.backups, migrations)
        except BaseException:
            conn.close()
            raise

    def notify(step):
        if progress:
            progress(step)

    saved = None
    try:
        notify(1)
        size = conn.execute("PRAGMA page_size").fetchone()[0] * conn.execute("PRAGMA page_count").fetchone()[0]
        need = size * 4 + 16 * 1024 * 1024
        if shutil.disk_usage(ws.data).free < need:
            raise CoreError("upgrade-space", mib=(need + 1048575) // 1048576)
        if ws.backups.is_symlink() or ws.backups.is_junction():
            raise ValueError("linked backup directory")
        with tempfile.TemporaryDirectory(dir=ws.data, prefix=".upgrade-") as temp:
            stage = Path(temp) / "library.sqlite3"
            db.backup_to(conn, stage)
            notify(2)
            saved = db.archive_path(ws.backups, start)
            backups.archive(stage, saved)
            notify(3)
            with closing(db.connect(stage)) as work:
                report = db.migrate(work, ws.backups, migrations, saved=saved)
                notify(4)
                compact(work)
                if work.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                    raise ValueError("staging database busy")
            notify(5)
            # Never replace a database with an outstanding WAL or a live reader.
            if conn.execute("PRAGMA journal_mode=DELETE").fetchone()[0] != "delete":
                raise ValueError("database busy")
            conn.close()
            if any(os.path.lexists(str(ws.db_path) + ext) for ext in ("-wal", "-shm", "-journal")):
                raise ValueError("pending database journal")
            os.replace(stage, ws.db_path)
        return db.connect(ws.db_path), report
    except CoreError:
        conn.close()
        raise
    except Exception as exc:
        conn.close()
        raise CoreError("schema-migration-failed", migration=start, backup=str(saved or ""), reason=str(exc)) from exc
