"""Material locators survive DragOut cleanup. Only record use on delivery (DECISIONS §10)."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from .clock import now_iso


def used(conn: sqlite3.Connection, ids) -> None:
    stamp = now_iso()
    conn.executemany(
        "INSERT OR REPLACE INTO sample_usage SELECT id, ? FROM active_sample WHERE id=?",
        [(stamp, sid) for sid in dict.fromkeys(ids) if sid],
    )


def context(conn, sample, asset):
    """Capture original-source seconds before a transient candidate disappears."""
    if sample:
        row = conn.execute(
            "SELECT name, json_extract(origin, '$.segment'), src_start, src_end "
            "FROM sample WHERE id=? AND asset_id=?", (sample, asset)).fetchone()
        if row:
            return dict(name=row[0], segmentId=row[1], sampleRange=[row[2], row[3]])
    return {}


def remember(conn: sqlite3.Connection, path: str, digest: str, *, sample: str | None,
             source: str, asset: str, start: float, end: float, points=None,
             version=None, snapshot=None) -> None:
    ctx = context(conn, sample, asset) if snapshot is None else snapshot
    conn.execute(
        """INSERT INTO export_origin(filename, sha256, sample_id, source_id, asset_id,
           src_start, src_end, file_mapping, protocol, export_id, sample_name, segment_id, sample_start, sample_end)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET
           file_mapping=COALESCE(excluded.file_mapping,file_mapping)""",
        (Path(path).name, digest, sample or "", source, asset, start, end, json.dumps(points) if points else None,
         1 if version else None, version, ctx.get("name"), ctx.get("segmentId"), *ctx.get("sampleRange", (None, None))),
    )
