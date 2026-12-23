"""Material locators survive DragOut cleanup. Only record use on delivery (DECISIONS §10)."""
from __future__ import annotations

import sqlite3
from pathlib import Path

from .clock import now_iso


def used(conn: sqlite3.Connection, ids) -> None:
    stamp = now_iso()
    conn.executemany(
        "INSERT OR REPLACE INTO sample_usage SELECT id, ? FROM active_sample WHERE id=?",
        [(stamp, sid) for sid in dict.fromkeys(ids) if sid],
    )


def remember(conn: sqlite3.Connection, path: str, digest: str, sample: str | None,
             source: str, asset: str, start: float, end: float) -> None:
    # A single rendered file may come from multiple different samples.
    conn.execute(
        "INSERT OR IGNORE INTO export_origin VALUES(?,?,?,?,?,?,?)",
        (Path(path).name, digest, sample or "", source, asset, start, end),
    )
