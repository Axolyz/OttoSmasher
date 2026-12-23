"""Verified, single-file migration archives. Do not treat arbitrary ZIPs as backups."""
from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import sqlite3
import tempfile
from contextlib import closing
from datetime import datetime
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

NAME = re.compile(r"library-v([1-9][0-9]*)-([0-9]{8}T[0-9]{9}Z)\.sqlite3(\.zip)?")
MEMBER = "library.sqlite3"


def sha(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def identity(path: Path) -> tuple[int, str]:
    m = NAME.fullmatch(path.name)
    if not m:
        raise ValueError("unknown backup name")
    datetime.strptime(m[2], "%Y%m%dT%H%M%S%fZ")
    return int(m[1]), m[2]


def verify_db(path: Path, version: int) -> None:
    from .db import bundled_migrations
    migrations = bundled_migrations()
    if version > len(migrations):
        raise ValueError("unsupported schema")
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro&immutable=1", uri=True)) as c:
        c.execute("PRAGMA trusted_schema=OFF")
        tables = {r[0] for r in c.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"schema_migrations", "source", "sample", "media_file", "sound_asset", "job", "edit_change"} <= tables:
            raise ValueError("incomplete database")
        actual = c.execute("SELECT version,name FROM schema_migrations ORDER BY version").fetchall()
        if actual != [(m.version, m.name) for m in migrations[:version]]:
            raise ValueError("migration history mismatch")
        if c.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("invalid backup")


def read_archive(path: Path, dest: Path | None = None) -> dict:
    version, stamp = identity(path)
    with ZipFile(path) as z:
        meta = json.loads(z.comment)
        if (not isinstance(meta, dict) or meta.get("format") != "otto-backup-1"
                or (meta.get("schema"), meta.get("utc")) != (version, stamp)
                or z.namelist() != [MEMBER] or z.getinfo(MEMBER).file_size != meta.get("size")):
            raise ValueError("invalid migration archive")
        with z.open(MEMBER) as stream:
            if dest is None:
                digest = hashlib.file_digest(stream, "sha256").hexdigest()
            else:
                if z.getinfo(MEMBER).file_size + 16 * 1024**2 > shutil.disk_usage(dest.parent).free:
                    raise OSError("not enough space to verify archive")
                with dest.open("xb") as out:
                    shutil.copyfileobj(stream, out)
                digest = sha(dest)
        if digest != meta.get("sha256"):
            raise ValueError("backup digest mismatch")
    return meta


def archive(db: Path, path: Path, *, replacing_copy: bool = False) -> None:
    version, stamp = identity(path)
    verify_db(db, version)
    digest = sha(db)
    with tempfile.TemporaryDirectory(dir=path.parent, prefix=".archive-") as d:
        tmp = Path(d) / path.name
        with ZipFile(tmp, "x", compression=ZIP_DEFLATED, compresslevel=1) as z:
            z.write(db, MEMBER)
            z.comment = json.dumps({"format": "otto-backup-1", "schema": version, "utc": stamp,
                                    "size": db.stat().st_size, "sha256": digest}).encode()
        if read_archive(tmp)["sha256"] != digest:
            raise ValueError("archive verification failed")
        # Windows requires a writable handle for fsync. Never truncate the verified ZIP.
        with tmp.open("r+b") as f:
            os.fsync(f.fileno())
        if replacing_copy:
            os.replace(tmp, path)
        elif os.name == "nt":
            # Windows rename refuses existing targets and works on exFAT without hard links.
            os.rename(tmp, path)
        else:
            # Do not overwrite even a same-millisecond snapshot or a broken link.
            os.link(tmp, path)
