"""One frozen search over existing aligned speech, independent of retained recordings."""

from __future__ import annotations

import sqlite3
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from ..algo import rhythm as rh
from ..domain import tagexpr
from ..store.db import connect
from ..store.workspace import Workspace
from .pronunciation import compile_patterns, scan
from .search_index import read_wires, speech_keys
from .speech import SpeechService

KIND = "voiceLibrary.search"
RESULT_DB = "suggestions.sqlite3"


def run(params: dict[str, Any], ctx: Any) -> dict[str, Any]:
    started = time.monotonic()
    sequence = params["options"].get("sequence")
    groups = params.get("groups", [params])
    scans = params.get("scans", [params["samples"]])
    total = sum(map(len, scans))
    progress = 0
    reports = []
    db = Path(params["db"])
    conn = connect(db, readonly=True)
    speech = SpeechService(conn, Workspace(db.parent.parent), SimpleNamespace(adopters={}), Path(params["supportDir"]))
    result = sqlite3.connect(ctx.job_dir / RESULT_DB)
    try:
        if sequence:
            result.executescript("""
                CREATE TABLE hit(id TEXT PRIMARY KEY, bucket TEXT, rank TEXT, data TEXT);
                CREATE INDEX hit_bucket ON hit(bucket,rank,id);
            """)
        else:
            result.executescript("""
                CREATE TABLE candidate(entry TEXT, id TEXT, rank TEXT, data TEXT, PRIMARY KEY(entry,id));
                CREATE INDEX candidate_page ON candidate(entry,rank,id);
            """)
        batch_size = 128
        for group, samples in zip(groups, scans, strict=True):
            patterns = compile_patterns(group["keys"], sequence)
            coverage = {"included": len(samples), "unavailable": 0, "fallback": 0, "changed": 0}
            reports.append(coverage)
            items = list(samples.items())
            for pos in range(0, len(items), batch_size):
                ctx.progress("search", progress, total)
                batch = dict(items[pos:pos + batch_size])
                conn.execute("BEGIN")
                try:
                    _scan(conn, speech, batch, patterns, params.get("character"), group.get("scope", {}), sequence, coverage, result)
                finally:
                    conn.execute("ROLLBACK")
                progress += len(batch)
        result.commit()
        ctx.progress("search", total, total)
        coverage = {k: sum(g[k] for g in reports) for k in ("included", "unavailable", "fallback", "changed")}
        timing = {"ms": round((time.monotonic()-started)*1000)} if params.get("fixedQuery") else {}
        return {**timing, "coverage": coverage, "groupCoverage": reports, "candidatePool": True, "contextPool": True,
                "voicedPool": True, "searchedCells": len(params["keys"])}
    finally:
        result.close()
        conn.close()


def _scan(conn, speech, batch, patterns, character, scope, sequence, coverage, result):
    filters = scope.get("filters") or {}
    tags = filters.get("tags") or {}
    expressions = [tagexpr.parse(expr) for expr in (filters.get("expr"), tags.get("expr")) if expr]
    people = [set(facet["values"]) for facet in tags.get("facets", ()) if facet["facet"] == "person"]
    current = speech_keys(conn, list(batch), full_range=True)
    cache_keys = speech_keys(conn, list(batch))
    wires = {w["id"]: w for w in read_wires(conn, list(batch))}
    sample_rows = conn.execute(
        f'SELECT s.*,a.source_id,a.mapping,a.duration,a.version AS asset_version FROM sample s JOIN sound_asset a ON s.asset_id=a.id WHERE s.candidate_state<>2 AND s.id IN ({",".join("?" * len(batch))})',
        list(batch),
    )
    sample_rows = list(sample_rows)
    coverage["changed"] += len(batch) - len(sample_rows)
    for s in sample_rows:
        sid, asset = s["id"], s["asset_id"]
        known = current.get(sid)
        if known is None or known[0] != batch[sid]:
            coverage["changed"] += 1
            continue
        w = wires.get(sid)
        fresh = w is not None and w["key"] == f"{sid}:{cache_keys[sid][0]}"
        blocks = w["b"] if fresh else {}
        pauses = [rh.Pause(a, b) for a, b in w.get("pauses", [])] if fresh else []
        segments = speech.for_asset(asset, s["start"], s["end"])
        if not segments:
            coverage["unavailable"] += 1
            continue
        if not fresh:
            coverage["fallback"] += 1
        effective_tags = {row[0] for row in conn.execute("SELECT tag FROM sample_effective_tag WHERE sample_id=?", (sid,))
                          if not row[0].startswith(("character:", "participants:"))} if expressions else set()
        scan(conn, speech, s, segments, blocks, pauses, known[0], patterns, sequence, character,
             people, expressions, effective_tags, result)
