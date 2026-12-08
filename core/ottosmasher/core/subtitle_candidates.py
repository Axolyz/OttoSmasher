"""Materialize the current transcript as samples (DECISIONS §5)."""

from __future__ import annotations

import sqlite3
from collections import defaultdict
from typing import Any

from . import settings
from .edits import ChangeSet, loads
from .errors import CoreError
from .sample_plan import SamplePlanner
from .samples import SampleService


def configuration(conn: sqlite3.Connection, source_id: str) -> dict[str, Any]:
    row = conn.execute(
        "SELECT d.asset_id FROM default_track d JOIN source s ON s.id=d.source_id"
        " WHERE d.source_id=? AND d.role='vocal' AND s.media_state='available'",
        (source_id,),
    ).fetchone()
    if row is None:
        raise CoreError("default-track-missing", role="vocal")
    values = settings.values(conn)
    return {"assetId": row[0], "pads": [values["subtitle.pad_before"], values["subtitle.pad_after"]]}


def _task_samples(conn: sqlite3.Connection) -> set[str]:
    return {
        sid for (affects,) in conn.execute("SELECT affects FROM job WHERE status IN ('queued','running')")
        for sid in (loads(affects) or {}).get("sample", [])
    }


def collect(conn: sqlite3.Connection) -> None:
    """Remove retired rows once their last active task is finished."""
    rows = list(conn.execute("SELECT id FROM sample WHERE candidate_state=2"))
    if rows:
        active = _task_samples(conn)
        conn.executemany("DELETE FROM sample WHERE id=?", (r for r in rows if r[0] not in active))


def _key(segment: str, track: str, *bounds: float) -> tuple:
    return segment, track, *(round(v, 6) for v in bounds)


def refresh(conn: sqlite3.Connection, source_ids: set[str]) -> ChangeSet:
    changes = ChangeSet()
    samples = SampleService(conn)
    planner = SamplePlanner(conn, samples)
    for source_id in source_ids:
        src = conn.execute("SELECT subtitle_candidates, media_state FROM source WHERE id=?", (source_id,)).fetchone()
        config = loads(src[0]) if src and src[1] == "available" else None
        saved = set()
        current = defaultdict(list)
        for row in conn.execute(
            'SELECT s.id, s.asset_id, s.start, s."end", s.tag_judge_start, s.tag_judge_end, s.origin, s.text_snapshot, s.candidate_state'
            " FROM sound_asset a JOIN sample s ON s.asset_id=a.id WHERE a.source_id=? AND s.candidate_state<>2"
            " AND json_extract(s.origin, '$.subtitleCandidate') = 1",
            (source_id,),
        ):
            key = _key(loads(row["origin"])["segment"], row["asset_id"], *tuple(row)[2:6])
            if row["candidate_state"] == 0:
                saved.add(key)
            else:
                current[key].append(row)
        track = config["assetId"] if config else None
        if track and conn.execute(
            "SELECT 1 FROM sound_asset a JOIN asset_role r ON r.asset_id=a.id"
            " WHERE a.id=? AND a.source_id=? AND r.role='vocal' AND r.state='on'",
            (track, source_id),
        ).fetchone():
            for item in planner._ranges("segments", {"sourceId": source_id, "track": "current", "assetId": track},
                                        pads=tuple(config["pads"]))["items"]:
                if item["status"] != "pending":
                    continue
                judge = item["judgeStart"], item["judgeEnd"]
                key = _key(item["key"], track, item["start"], item["end"], *judge)
                if key in saved:
                    continue
                rows = current[key]
                existing = next((r for r in rows if loads(r["text_snapshot"]) == item["snapshot"]), None)
                if existing:
                    rows.remove(existing)
                    continue
                sid = samples.insert_checked(
                    track, item["start"], item["end"], name=item["name"][:500], nature="speech", created_via="segment",
                    origin=item["origin"] | {"subtitleCandidate": True}, snapshot=item["snapshot"], judge=judge, candidate_state=1,
                )
                changes.add("sample", sid)
                changes.add("subtitle_candidates", source_id)
        retired = [(row["id"],) for rows in current.values() for row in rows]
        if retired:
            active = _task_samples(conn)
            for sid, in retired:
                if sid in active:
                    conn.execute("UPDATE sample SET candidate_state=2 WHERE id=?", (sid,))
                    conn.execute("DELETE FROM sample_effective_tag WHERE sample_id=?", (sid,))
                else:
                    conn.execute("DELETE FROM sample WHERE id=?", (sid,))
                changes.add("sample", sid)
                changes.add("subtitle_candidate_retired", sid)
            changes.add("subtitle_candidates", source_id)
    return changes


def affected(conn: sqlite3.Connection, plan: list[dict[str, Any]]) -> set[str]:
    out = set()
    for p in plan:
        entity, entity_id, diffs = p["entity"], p["id"], p["diffs"]
        if entity == "source" and "subtitle_candidates" in diffs:
            out.add(entity_id)
        elif entity in ("segment", "oped", "asset", "sample"):
            if entity == "sample" and not ({"judge", "candidate_state"} & diffs.keys()):
                continue
            if entity == "asset" and "roles" not in diffs:
                continue
            sql = {
                "segment": "SELECT source_id FROM text_segment WHERE id=?",
                "oped": "SELECT source_id FROM oped WHERE id=?",
                "asset": "SELECT source_id FROM sound_asset WHERE id=?",
                "sample": "SELECT a.source_id FROM sample s JOIN sound_asset a ON a.id=s.asset_id"
                          " WHERE s.id=? AND json_extract(s.origin, '$.subtitleCandidate')=1",
            }
            r = conn.execute(sql[entity], (entity_id,)).fetchone()
            if r:
                out.add(r[0])
    return out
