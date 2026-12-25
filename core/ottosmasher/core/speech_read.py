"""Read adopted phonemes on the requested asset clock, including in read-only workers."""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from typing import Any

from .. import lang
from ..domain.mapping import Mapping
from ..store.workspace import Workspace
from . import assets as assets_mod, units
from .edits import SEGMENT_MAX
from .errors import CoreError
from .json_codec import loads
from .pitch import PitchMeasurements

KIND = "alignment"
OWNER = units.OWNER


class SpeechReader:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace) -> None:
        self.conn = conn
        self.ws = ws
        self.pitch = PitchMeasurements(conn, ws)

    def f0_frames(self, asset_id: str, start: float, end: float) -> tuple[int, Any, Any]:
        return self.pitch.frames(asset_id, start, end)

    _SEG_COLS = 'id, source_id, start, "end", text, speakers, deleted'

    def _asset(self, asset_id: str, memo: dict[str, Any] | None) -> dict[str, Any]:
        key = ("asset", asset_id)
        if memo is not None and key in memo:
            return memo[key]
        a = assets_mod.get(self.conn, asset_id)
        if memo is not None:
            memo[key] = a
        return a

    def _segment(self, segment_id: str) -> sqlite3.Row | None:
        return self.conn.execute(f"SELECT {self._SEG_COLS} FROM text_segment WHERE id=?", (segment_id,)).fetchone()

    def judge_of(self, s: Any, memo: dict[str, Any] | None = None) -> tuple[float, float] | None:
        """采样的判定区间（原片秒）；没有记录的 = 选区经映射换算。"""
        if s["tag_judge_start"] is not None and s["tag_judge_end"] is not None:
            return float(s["tag_judge_start"]), float(s["tag_judge_end"])
        try:
            m = Mapping.of(self._asset(s["asset_id"], memo)["mapping"])
            return m.to_source(float(s["start"])), m.to_source(float(s["end"]))
        except CoreError:
            return None

    def read_segments(self, source_id: str, a: float, b: float) -> list[sqlite3.Row]:
        """与 [a, b)（原片秒）正长度交叠的存活段，按 (start, end, id)。"""
        return self.conn.execute(
            f'SELECT {self._SEG_COLS} FROM text_segment WHERE source_id=? AND deleted=0 AND start < ? AND "end" > ? AND start > ? ORDER BY start, "end", id',
            (source_id, b, a, a - SEGMENT_MAX - 1e-6),
        ).fetchall()

    def ordinals(self, source_id: str, ids: Iterable[str]) -> dict[str, int]:
        """段在文本层里的序号（读取时按存活段的 (start, end, id) 排出来，不存）。"""
        want = set(ids)
        out: dict[str, int] = {}
        if not want:
            return out
        for i, (sid,) in enumerate(self.conn.execute('SELECT id FROM text_segment WHERE source_id=? AND deleted=0 ORDER BY start, "end", id', (source_id,)), start=1):
            if sid in want:
                out[sid] = i
        return out

    _SAMPLE_COLS = 'id, asset_id, start, "end", src_start, src_end, name, nature, origin, text_snapshot, tag_judge_start, tag_judge_end'

    def _head_row(self, owner: str) -> sqlite3.Row | None:
        return self.conn.execute(
            "SELECT h.run_id, h.version, g.enabled, r.status, r.manual, r.inputs, r.seg_start, r.seg_end, r.seg_text, r.span_start, r.span_end"
            " FROM measure_head h JOIN measure_run r ON r.id=h.run_id JOIN phoneme_group g ON g.id=h.owner_id"
            " WHERE h.owner_type=? AND h.owner_id=? AND h.kind=?",
            (OWNER, owner, KIND),
        ).fetchone()

    # ------------------------------------------------------------ 读取（无副作用）

    @staticmethod
    def _local_result(res: dict[str, Any], m: Mapping) -> dict[str, Any]:
        """存的结果（原素材秒）→ 读取方这条轨的局部秒：越出覆盖范围的音素去掉，被裁掉一部分的标 clipped；窗口裁到覆盖范围。"""
        out = dict(res) | {"phones": units.to_reader(res.get("phones") or [], m)}
        w = res.get("window")
        if w is not None:
            a, b = max(float(w[0]), m.source_start), min(float(w[1]), m.source_end)
            out["window"] = [round(m.to_local(a), 6), round(m.to_local(b), 6)] if b > a else None
            if out["window"] is None:
                out.pop("window")
        return out

    def _run_wire(self, r: sqlite3.Row, version: int, res: dict[str, Any] | None) -> dict[str, Any]:
        inp = loads(r["inputs"])
        return {
            "language": (inp.get("versions") or {}).get("language", lang.JAPANESE),
            "runId": r["id"], "version": int(version), "status": r["status"], "manual": bool(r["manual"]), "createdAt": r["created_at"],
            "text": inp.get("text"), "textSource": inp.get("textSource"), "window": res.get("window") if res else None,
            "result": res,
        }

    def _measured_on(self, asset_id: str, memo: dict[str, Any]) -> dict[str, Any] | None:
        try:
            return self._asset(asset_id, memo)
        except CoreError:
            return None

    def _context(self, run: sqlite3.Row) -> dict[str, Any]:
        links = units.linked_segments(self.conn, run["uid"])
        seg = links[0] if len(links) == 1 else None
        return {"segmentIds": [t["id"] for t in links], "segmentId": seg["id"] if seg else None,
                "review": "linked" if len(links) > 1 else units.review(run, seg),
                "speakers": units.speakers(links)}

    def _group_view(self, asset: dict[str, Any], ordinal: int, src: tuple[float, float] | None,
                    memo: dict[str, Any], *, run: Any = None, seg: Any = None) -> dict[str, Any]:
        """采用的标注与它的来源状态。没有标注时可用台词作为分析入口。"""
        if run is not None:
            uid = run["uid"]
            context = self._context(run)
            seg = self._segment(context["segmentId"]) if context["segmentId"] else None
            text = run["seg_text"] or ""
            lo, hi = run["lo"], run["hi"]
        else:
            uid = units.linked_id(self.conn, seg["id"], units.base_of(asset))
            context = {"segmentIds": [seg["id"]], "segmentId": seg["id"], "review": "missing",
                       "speakers": loads(seg["speakers"])}
            text, lo, hi = seg["text"], seg["start"], seg["end"]
        runs = units.runs_for(self.conn, uid)
        head = self._head_row(uid)
        m = Mapping.of(asset["mapping"])
        target = units.seg_target(lo, hi, m, float(asset["duration"]))
        part = src is not None and (src[0] > lo + units.EPS or src[1] < hi - units.EPS)
        state = "ok" if run else ("stale" if any(r["status"] == "ok" for r in runs) else "failed" if runs else "none")
        res = loads(run["result"]) if run else None
        wire = self._run_wire(run, run["head_version"], self._local_result(res, m)) if run else None
        return {
            "unitId": uid, **context, "ordinal": ordinal,
            "name": text.replace("\n", " "), "text": text,
            "target": list(target) if target else None, "state": state, "partial": bool(part and run),
            "head": wire, "current": wire,
            "boundaryFit": units.boundary_fit(run, seg) if run and seg else None,
            "headVersion": int(head["version"]) if head else 0,
            "measuredOn": self._measured_on(run["asset_id"], memo) if run and run["asset_id"] else None,
            "windowSource": (res.get("window") or [run["range_start"], run["range_end"]]) if run else None,
            "runs": [
                {"id": r["id"], "status": r["status"], "manual": bool(r["manual"]), "createdAt": r["created_at"],
                 "error": (loads(r["result"]) or {}).get("error") if r["status"] != "ok" and r["result"] else None,
                 "text": r["seg_text"], "matches": bool(seg and units.boundary_fit(r, seg))}
                for r in runs
            ],
        }

    def groups(self, asset_id: str, start: float, end: float) -> list[dict[str, Any]]:
        """按本轨选区找回发音或测量目标相交的成功版本，包括未采用、无来源或已暂停的标注。"""
        asset = self._asset(asset_id, None)
        if not units.voiced(asset):
            return []
        if not 0 <= start < end <= asset["duration"]:
            raise CoreError("speech-blocked", reason="out-of-track")
        m = Mapping.of(asset["mapping"])
        a, b = m.to_source(start), m.to_source(end)
        out = []
        for r in self.conn.execute(
            "SELECT g.id AS uid,g.enabled,g.seed_segment_id AS segment_id,h.run_id,coalesce(h.version,g.removed_version) AS version,r.id,r.asset_id,r.manual,r.seg_text,r.seg_start,r.seg_end,"
            " r.span_start,r.span_end,r.created_at,r.inputs,r.actor_kind,r.actor_session FROM phoneme_group g"
            " JOIN measure_run r ON r.owner_id=g.id AND r.owner_type=? AND r.kind=?"
            " LEFT JOIN measure_head h ON h.owner_id=g.id AND h.kind=r.kind AND h.owner_type=r.owner_type"
            " WHERE g.content_id=? AND r.status='ok'"
            " AND ((r.span_start<? AND r.span_end>?) OR (r.seg_start<? AND r.seg_end>?))"
            " ORDER BY g.lo,g.id,r.created_at DESC,r.rowid DESC", (OWNER, KIND, units.base_of(asset), b, a, b, a)):
            context = self._context(r)
            out.append({"unitId": r["uid"], "runId": r["id"], "version": r["version"], "measuredOn": r["asset_id"],
                        "active": bool(r["enabled"] and r["run_id"] == r["id"]), "manual": bool(r["manual"]),
                        "headRunId": r["run_id"], "archived": not bool(r["enabled"]),
                        **context, "originSegmentId": r["segment_id"], "text": r["seg_text"] or "",
                        "createdBy": r["actor_kind"], "createdSession": r["actor_session"],
                        "start": r["span_start"] if r["span_start"] is not None else r["seg_start"],
                        "end": r["span_end"] if r["span_end"] is not None else r["seg_end"], "createdAt": r["created_at"],
                        "language": (loads(r["inputs"]).get("versions") or {}).get("language", lang.JAPANESE)})
        return out

    def reading(self, s: sqlite3.Row) -> dict[str, Any]:
        """判定区间读取实际发音。待查台词单独报告，不阻断可读标注。"""
        memo: dict[str, Any] = {}
        start, end = float(s["start"]), float(s["end"])
        asset = self._asset(s["asset_id"], memo)
        judge = self.judge_of(s, memo)
        segs = self.read_segments(asset["source_id"], *judge) if judge else []
        local = None
        if judge:
            try:
                m = Mapping.of(asset["mapping"])
                local = [round(m.to_local(min(max(judge[0], m.source_start), m.source_end)), 6), round(m.to_local(min(max(judge[1], m.source_start), m.source_end)), 6)]
            except CoreError:
                local = None
        base = {"judge": list(judge) if judge else None, "judgeLocal": local, "head": None, "conflict": None, "blocked": None}
        active = units.current(self.conn, units.base_of(asset), *judge) if judge and units.voiced(asset) else []
        base["unmatchedSegments"] = [t["id"] for t in segs]
        if not segs and not active:
            return base | {"text": None, "textSource": None, "reason": "no-text", "units": []}
        if not units.voiced(asset):
            text = " ".join((t["text"] or "").replace("\n", " ") for t in segs)
            return base | {"text": text, "textSource": "segments", "reason": "no-voice", "units": []}
        ords = self.ordinals(asset["source_id"], [t["id"] for t in segs])
        src = (float(s["src_start"]), float(s["src_end"])) if s["src_start"] is not None else None
        if active:
            views = [self._group_view(asset, i, src, memo, run=r) for i, r in enumerate(active, 1)]
            for view in views:
                view["ordinal"] = ords.get(view["segmentId"], view["ordinal"])
            represented = {sid for view in views for sid in view["segmentIds"]}
            base["unmatchedSegments"] = [t["id"] for t in segs if t["id"] not in represented]
        else:
            views = [self._group_view(asset, ords[t["id"]], src, memo, seg=t) for t in segs]
        text = " ".join(v["name"] for v in views)
        out = base | {"text": text, "textSource": "segments" if not active else "alignment", "reason": None, "units": views}
        bad = [v for v in views if v["head"] is None]
        if bad:
            stale = [v for v in bad if v["state"] == "stale"]
            pick = stale or bad
            out["blocked"] = {"code": "rhythm-segment-stale" if stale else "rhythm-segments-missing",
                              "args": {"segments": ", ".join(str(v["ordinal"]) for v in pick), "n": len(pick)}}
            return out
        merged = units.merge([{"unitId": v["unitId"], "ordinal": v["ordinal"], "result": v["head"]["result"]} for v in views], start, end)
        if "conflict" in merged:
            c = merged["conflict"]
            try:
                m = Mapping.of(asset["mapping"])
                a, b = m.to_source(c["start"]), m.to_source(c["end"])
            except CoreError:
                a, b = c["start"], c["end"]
            out["conflict"] = {"a": c["a"], "b": c["b"], "start": round(a, 3), "end": round(b, 3), "units": c["units"]}
            out["blocked"] = {"code": "rhythm-units-conflict", "args": {"a": c["a"], "b": c["b"], "start": round(a, 3), "end": round(b, 3)}}
            return out
        hs = [v["head"] for v in views]
        out["head"] = {
            "language": hs[0]["language"] if all(h["language"] == hs[0]["language"] for h in hs) else None,
            "runId": "+".join(h["runId"] for h in hs), "version": sum(int(v["headVersion"]) for v in views), "status": "ok",
            "manual": any(h["manual"] for h in hs), "createdAt": max(h["createdAt"] for h in hs),
            "text": text, "textSource": "alignment", "window": [start, end], "result": merged,
            # ◐ 与列表状态一致：只读到某段的一部分（被采样范围裁掉一部分的非停顿音素另外逐个标 clipped）
            "units": [v["unitId"] for v in views], "partial": any(v["partial"] for v in views),
        }
        return out

    def sample_view(self, sample_id: str) -> dict[str, Any]:
        """舞台语音面板：采用的组、合并结果、未匹配台词、判定区间。"""
        s = self.conn.execute(f"SELECT {self._SAMPLE_COLS} FROM active_sample WHERE id=?", (sample_id,)).fetchone()
        if s is None:
            raise CoreError("sample-not-found", id=sample_id)
        return {"sampleId": sample_id, **self.reading(s)}

    def for_asset(self, asset_id: str, start: float, end: float) -> list[dict[str, Any]]:
        """原片视口的音素层（08 §8.8）：这条轨读到的各段的音素（原素材上一份、回导来的另一份），换到这条轨的局部秒；
        不含人声的轨没有音素层。读取没有副作用。"""
        memo: dict[str, Any] = {}
        asset = self._asset(asset_id, memo)
        if not units.voiced(asset):
            return []
        try:
            m = Mapping.of(asset["mapping"])
            a, b = m.to_source(max(0.0, start)), m.to_source(min(float(asset["duration"]), end))
        except CoreError:
            return []
        rows = units.current(self.conn, units.base_of(asset), a, b)
        contexts = [self._context(r) for r in rows]
        ords = self.ordinals(asset["source_id"], [c["segmentId"] for c in contexts if c["segmentId"]])
        out = []
        for i, (r, context) in enumerate(zip(rows, contexts), 1):
            t = self._segment(context["segmentId"]) if context["segmentId"] else None
            phones = units.to_reader(loads(r["result"])["phones"], m)
            if not phones:
                continue
            out.append({
                "unitId": r["uid"], **context, "ordinal": ords.get(context["segmentId"], i),
                "name": (r["seg_text"] or "").replace("\n", " "),
                "runId": r["id"], "manual": bool(r["manual"]), "measuredOn": r["asset_id"], "boundaryFit": units.boundary_fit(r, t) if t else None,
                "phones": [{"label": p["label"], "start": p["start"], "end": p["end"]} for p in phones],
            })
        return out
