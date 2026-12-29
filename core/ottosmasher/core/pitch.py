"""Shared F0 measurement identity, coverage, planning, adoption and frame access."""

from __future__ import annotations

import sqlite3
from bisect import bisect_left, bisect_right
from collections.abc import Callable, Sequence
from contextlib import ExitStack
from pathlib import Path
from typing import Any

from ..domain.mapping import EPS, FileWindow
from ..models import f0store, fcpe
from ..store.workspace import Workspace
from . import assets as assets_mod
from .clock import new_id
from .errors import CoreError
from .json_codec import dumps, loads


def f0_sha() -> str:
    from ..models import registry

    return next(f.sha256 for f in registry.spec(fcpe.MODEL_ID).files if f.rel_path == fcpe.MODEL_FILE)


def _storage_identity(asset: sqlite3.Row, row: sqlite3.Row, win: FileWindow, sha: str) -> str:
    snap = loads(row["file_snapshot"]) if row["file_snapshot"] else {}
    media = {
        "media_file_id": row["mid"], "snapshot": snap,
        "origin": snap.get("from") if row["kind"] == "materialized_slice" else None,
        "ordinal": asset["stream_ordinal"] if asset["origin"] == "stream" else 0,
    }
    audio = {"asset": asset["id"], "mapping": loads(asset["mapping"]), **assets_mod.measured_as(media, win)}
    return f0store.identity(audio, sha)


def _range_identities(asset: sqlite3.Row, storage: list[sqlite3.Row], ranges: list[tuple[float, float]],
                      sha: str) -> dict[tuple[float, float], str | None]:
    """Assign the first covering file in playback order. Reuse its identity within this lookup only."""
    out: dict[tuple[float, float], str | None] = dict.fromkeys(ranges)
    remaining = len(out)
    # For many independent slices, skip ranges whose start is outside this file's local window.
    ordered = sorted(out) if len(storage) > 1 else list(out)
    starts = [rg[0] for rg in ordered] if len(storage) > 1 else []
    for row in storage:
        if not remaining:
            break
        win = FileWindow(row["range_start"], row["range_end"])
        candidates = ordered
        if starts:
            candidates = ordered[bisect_left(starts, win.local_start - EPS):bisect_right(starts, win.local_end + EPS)]
        ident = None
        for rg in candidates:
            if out[rg] is not None or not win.covers(*rg):
                continue
            if ident is None:
                ident = _storage_identity(asset, row, win, sha)
            out[rg] = ident
            remaining -= 1
    return out


def asset_identities(conn: sqlite3.Connection, ranges: dict[str, list[tuple[float, float]]], sha: str | None = None) -> dict[str, dict[str, Any]]:
    """Resolve each asset-local interval using stored file identities, without probing media."""
    sha = sha or f0_sha()
    out: dict[str, dict[str, Any]] = {}
    ids = list(ranges)
    for offset in range(0, len(ids), 900):
        part = ids[offset:offset + 900]
        rows = conn.execute(
            f"SELECT a.id, a.origin, a.stream_ordinal, a.mapping, a.duration FROM sound_asset a WHERE a.id IN ({','.join('?' * len(part))})", part
        ).fetchall()
        storage: dict[str, list[sqlite3.Row]] = {}
        for r in conn.execute(
            "SELECT st.asset_id, st.range_start, st.range_end, st.kind, m.id AS mid, COALESCE(m.measurement_snapshot, m.file_snapshot) AS file_snapshot FROM asset_storage st"
            f" JOIN media_file m ON m.id = st.media_file_id WHERE st.asset_id IN ({','.join('?' * len(part))}) ORDER BY st.kind = 'primary' DESC",
            part,
        ):
            storage.setdefault(r["asset_id"], []).append(r)
        for a in rows:
            idents = _range_identities(a, storage.get(a["id"], []), ranges[a["id"]], sha)
            out[a["id"]] = {"duration": float(a["duration"]), "identities": idents}
    return out


def sample_identities(conn: sqlite3.Connection, samples: Sequence[tuple[str, str, float, float]]) -> dict[str, dict[str, Any]]:
    ranges: dict[str, list[tuple[float, float]]] = {}
    for _sid, aid, a, b in samples:
        ranges.setdefault(aid, []).append((a, b))
    return asset_identities(conn, ranges)


def pitch_coverage(conn: sqlite3.Connection, f0_root: Path, samples: Sequence[tuple[str, str, float, float]]) -> dict[str, Any]:
    """采样（id, 资产, 起, 止）的覆盖：范围内的 F0 段是否都已测（当前身份）。返回 {"ready": [...], "pending": [...], "plan": {资产: {身份, 时长, 缺的段}}}。"""
    idents = sample_identities(conn, samples)
    present_cache: dict[tuple[str, str], set[int]] = {}
    ready, pending = [], []
    plan: dict[str, dict[str, Any]] = {}
    for sid, aid, a, b in samples:
        info = idents.get(aid)
        ident = info["identities"].get((a, b)) if info else None
        if ident is None:
            pending.append(sid)
            continue
        key = (aid, ident)
        if key not in present_cache:
            present_cache[key] = f0store.present(f0_root, aid, ident)
        need = set(f0store.chunks_for(a, b, info["duration"])) - present_cache[key]
        if need:
            pending.append(sid)
            p = plan.setdefault(f"{aid}|{ident}", {"asset": aid, "identity": ident, "duration": info["duration"], "chunks": set()})
            p["chunks"] |= need
        else:
            ready.append(sid)
    return {"ready": ready, "pending": pending, "plan": plan, "identities": idents}


class PitchMeasurements:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace) -> None:
        self.conn = conn
        self.ws = ws
        self.on_f0: Callable[[str, set[str]], None] | None = None

    def plan(self, missing: dict[str, Any]) -> list[dict[str, Any]]:
        """覆盖缺口 → F0 测量计划（与语音分析里测 F0 同一格式：资产、身份、时长、文件、存储窗口、段号）。"""
        out = []
        for p in missing.values():
            asset = assets_mod.get(self.conn, p["asset"])
            chunks = sorted(p["chunks"])
            # 用第一段所在的存储定位文件（身份已按同一存储算出）
            cp = f0store.chunk_plan(chunks[0], p["duration"])
            t0 = min(max(0.0, cp["decode"][0]), float(asset["duration"]))
            t1 = min(float(asset["duration"]), max(t0 + 1e-3, cp["decode"][1]))
            try:
                ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, t0, t1)
                assets_mod.check_media(media)
            except CoreError:
                continue  # 文件缺失或被改动：不测（覆盖里仍是“未就绪”）
            out.append({
                "asset": p["asset"], "identity": p["identity"], "duration": p["duration"], "chunks": chunks,
                "file": {"path": ref.path, "ordinal": ref.ordinal, "sample_rate": ref.sample_rate, "channels": ref.channels, "codec": ref.codec, "format": ref.format_name},
                "storage": [win.local_start, win.local_end, win.file_start],
            })
        return out

    def plan_alignment(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        by_asset: dict[tuple[str, str], dict[str, Any]] = {}
        for it in items:
            ident = f0store.identity(it["audio"], f0_sha())
            key = (it["asset"], ident)
            a = by_asset.get(key)
            if a is None:
                dur = float(self.conn.execute("SELECT duration FROM sound_asset WHERE id=?", (it["asset"],)).fetchone()[0])
                a = by_asset[key] = {
                    "asset": it["asset"], "identity": ident, "duration": dur, "file": it["file"], "storage": it["audio"]["storage"],
                    "have": f0store.present(self.ws.f0, it["asset"], ident), "chunks": set(),
                }
            a["chunks"] |= set(f0store.chunks_for(it["target"][0], it["target"][1], a["duration"])) - a["have"]
        return [
            {k: v for k, v in a.items() if k != "have"} | {"chunks": sorted(a["chunks"])} for a in by_asset.values() if a["chunks"]
        ]

    def adopt(self, job_id: str, entries: list[dict[str, Any]], ts: str, *, published: ExitStack) -> None:
        # Write each manifest once, even if the worker returned several batches for one track.
        groups: dict[tuple[str, str], dict[int, Path]] = {}
        for entry in entries:
            asset_id = entry["asset"]
            src = self.ws.jobs / job_id / "f0" / asset_id
            chunks = groups.setdefault((asset_id, entry["identity"]), {})
            chunks.update((int(k), src / f"{int(k)}.npy") for k in entry["chunks"])
        for (asset_id, identity), chunks in groups.items():
            self.record(asset_id, identity, chunks, job_id, ts, published=published)
        if groups and self.on_f0:
            self.on_f0(job_id, {aid for aid, _ in groups})

    def record(self, asset_id: str, identity: str, chunks: dict[int, Path], job_id: str, ts: str, *, published: ExitStack) -> None:
        """登记测量文件和记录。调用方必须让 published 的作用域覆盖数据库提交。"""
        asset = self.conn.execute("SELECT duration FROM sound_asset WHERE id=?", (asset_id,)).fetchone()
        if asset is None:
            return
        meta = {"model": f0_sha(), "frontend": fcpe.FRONTEND_VERSION}
        published.enter_context(f0store.publishing(
            self.ws.f0, asset_id, identity, chunks, meta,
            duration=float(asset[0]),
        ))
        have = sorted(f0store.present(self.ws.f0, asset_id, identity))
        rid = new_id()
        self.conn.execute(
            "INSERT INTO measure_run(id, kind, owner_type, owner_id, asset_id, inputs, status, manual, result, created_at)"
            " VALUES (?, 'f0', 'asset', ?, ?, ?, 'ok', 0, ?, ?)",
            (rid, asset_id, asset_id, dumps({"identity": identity, **meta, "job": job_id}),
             dumps({"identity": identity, "chunks": have}), ts),
        )
        head = self.conn.execute("SELECT 1 FROM measure_head WHERE owner_type='asset' AND owner_id=? AND kind='f0'", (asset_id,)).fetchone()
        if head is None:
            self.conn.execute("INSERT INTO measure_head(owner_type, owner_id, kind, run_id, version) VALUES ('asset', ?, 'f0', ?, 1)", (asset_id, rid))
        else:
            self.conn.execute("UPDATE measure_head SET run_id=?, version=version+1 WHERE owner_type='asset' AND owner_id=? AND kind='f0'", (rid, asset_id))

    def identity(self, asset_id: str, start: float, end: float) -> tuple[dict[str, Any], str]:
        """存放 [start, end) 的那段声音的 F0 测量身份（f0store.identity）；读取与登记（拉平成品）共用。"""
        asset = assets_mod.get(self.conn, asset_id)
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        who = assets_mod.measured_as(media, win)  # 独立化切片 = 原存储的同一段声音：F0 测量照常可读（L32）
        audio = {
            "asset": asset["id"], "mapping": asset["mapping"], "media": who["media"],
            "snapshot": who["snapshot"], "ordinal": who["ordinal"] if who["ordinal"] is not None else ref.ordinal,
            "storage": who["storage"],
        }
        return asset, f0store.identity(audio, f0_sha())

    def frames(self, asset_id: str, start: float, end: float) -> tuple[int, Any, Any]:
        """资产区间的 F0 帧（第一帧序号、[n, 3]、是否已测）；读取没有副作用。"""
        asset = assets_mod.get(self.conn, asset_id)
        dur = float(asset["duration"])
        if not (0 <= start < end <= dur + 1e-6):
            raise CoreError("range-invalid", reason="out-of-bounds", start=start, end=end, duration=dur)
        _, ident = self.identity(asset_id, start, min(end, dur))
        return f0store.read(self.ws.f0, asset_id, ident, start, min(end, dur), dur)

    def view(self, asset_id: str, start: float, end: float) -> dict[str, Any]:
        """资产区间的 F0 帧（读取没有副作用）；没测的帧标 missing。时间：资产局部秒，第一帧的中心为 ``t0``。"""
        i0, frames, have = self.frames(asset_id, start, end)
        return {
            "t0": (i0 * fcpe.HOP + fcpe.HOP / 2) / fcpe.SR, "step": fcpe.HOP / fcpe.SR, "count": len(frames),
            "f0": frames[:, 0].astype("<f4").tobytes(), "confidence": frames[:, 1].astype("<f4").tobytes(), "energy": frames[:, 2].astype("<f4").tobytes(),
            "measured": int(have.sum()),
        }
