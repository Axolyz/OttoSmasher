"""单集字幕质检。Core 串行核对轨、台词和听审依据，工作线程只读声音。"""

from __future__ import annotations

import hashlib
import logging
import sqlite3
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

from ..algo import subtitle_quality as qc
from ..domain.mapping import FileWindow, Mapping
from ..domain.overlap import contains, overlaps
from ..store.db import transaction
from . import assets
from .edits import EditService
from .json_codec import dumps, loads
from .errors import CoreError


log = logging.getLogger(__name__)


def digest(values: Any) -> str:
    return hashlib.sha256(dumps(values).encode()).hexdigest()


def _gap(start: float | None, end: float | None) -> int | None:
    if start is None or end is None:
        return None
    # 即使重叠不足 1 ms，也不能把它显示成相接。
    ms = round((start - end) * 1000)
    return min(-1, ms) if start < end else ms


class SubtitleQuality:
    def __init__(self, conn: sqlite3.Connection, root: Path, post: Any, emit: Any) -> None:
        self.conn, self.root, self.post, self.emit = conn, root, post, emit
        self.pool = ThreadPoolExecutor(max_workers=1, thread_name_prefix="subtitle-quality")
        self.pending: dict[str, str] = {}
        self.errors: dict[str, tuple[str, dict]] = {}
        self.edges: OrderedDict[tuple, dict | None] = OrderedDict()
        self.closing = False
        self.proc = None
        self.queued: set[str] = set()

    def shutdown(self) -> None:
        self.closing = True
        self.pool.shutdown(wait=False, cancel_futures=True)
        proc = self.proc
        if proc is not None:
            proc.kill()

    def _register(self, proc: Any) -> None:
        self.proc = proc
        if self.closing:
            proc.kill()

    def _source(self, sid: str) -> sqlite3.Row:
        row = self.conn.execute(
            "SELECT s.duration,q.mix_id,coalesce(q.mix_id,d.asset_id) aid,q.fingerprint "
            "FROM source s LEFT JOIN subtitle_quality q ON q.source_id=s.id "
            "LEFT JOIN default_track d ON d.source_id=s.id AND d.role='vocal' WHERE s.id=?", (sid,)).fetchone()
        if row is None:
            raise CoreError("source-not-found", id=sid)
        return row

    def _track(self, sid: str, src: sqlite3.Row) -> tuple[str, str, int, Mapping, FileWindow]:
        # 只读整轨主存储。后台按流序号解码，无须在 Core 主线程探测文件。
        aid = src["aid"]
        asset = assets.get(self.conn, aid)
        mapping = Mapping.of(asset["mapping"])
        if asset["source_id"] != sid or src["duration"] is None or not mapping.is_full_track(src["duration"]):
            raise CoreError("default-track-invalid", asset=aid, reason="not-full-track")
        if src["mix_id"] is None and "vocal" not in asset["roles"]:
            raise CoreError("default-track-invalid", asset=aid, reason="missing-role", role="vocal")
        row = self.conn.execute(
            "SELECT s.range_start,s.range_end,m.id,m.path,m.location,m.file_snapshot "
            "FROM asset_storage s JOIN media_file m ON m.id=s.media_file_id WHERE s.asset_id=? "
            "AND s.kind='primary' AND s.range_start=0 AND s.range_end>=?", (aid, asset["duration"])).fetchone()
        if row is None:
            raise CoreError("asset-file-missing", id=aid)
        path = row[3] if row[4] == "external" else str(self.root / row[3])
        snap = loads(row[5]) if row[5] else {}
        assets.check_media({"path": path, "snapshot": snap})
        ordinal = asset["stream_ordinal"] if asset["origin"] == "stream" else 0
        key = digest([qc.PROFILE, aid, ordinal, row[2], snap, asset["mapping"], row[0], row[1]])
        return key, path, ordinal, mapping, FileWindow(row[0], row[1])

    def _build(self, sid: str, key: str, path: str, ordinal: int) -> None:
        data = error = None
        try:
            data = qc.measure(path, ordinal, self._register)
        except CoreError as exc:
            error = exc.to_wire()
        except Exception as exc:
            error = CoreError("decode-failed", path=path, detail=str(exc)).to_wire()
        finally:
            self.proc = None
        if not self.closing:
            self.post(lambda: self._finish(sid, key, data, error))

    def _finish(self, sid: str, key: str, data: bytes | None, error: dict | None) -> None:
        if self.closing or self.pending.get(sid) != key:
            return
        del self.pending[sid]
        try:
            if self._track(sid, self._source(sid))[0] != key:
                return
            if error is not None:
                self.errors[sid] = key, error
            else:
                self.conn.execute(
                    "INSERT INTO subtitle_quality(source_id,fingerprint,energy) VALUES(?,?,?) "
                    "ON CONFLICT(source_id) DO UPDATE SET fingerprint=excluded.fingerprint,energy=excluded.energy",
                    (sid, key, data))
                self.errors.pop(sid, None)
                self._queue_check(sid)
        except (CoreError, OSError):
            pass  # 轨已删除、文件变更等，读取时按当前状态报告。
        finally:
            self.emit("subtitleQuality.changed", {"sourceId": sid})

    def _queue_check(self, sid: str) -> None:
        # 一次只处理一集，执行时才读当前台词。短时间连续改同一集只排一次。
        if sid in self.queued or self.closing:
            return
        self.queued.add(sid)
        self.post(lambda: self._check(sid))

    def _check(self, sid: str) -> None:
        self.queued.discard(sid)
        if self.closing:
            return
        try:
            if self.conn.execute("SELECT 1 FROM text_segment WHERE source_id=? AND deleted=0 LIMIT 1", (sid,)).fetchone():
                self.scan(sid)
        except Exception:
            log.exception("subtitle check failed: %s", sid)

    def schedule(self, sources: set[str] | None) -> None:
        """导入、换轨和编辑共用后台合并。全库补齐时不读已有的整轨能量。"""
        if sources is not None:
            for sid in sources:
                self._queue_check(sid)
            return
        for (sid,) in self.conn.execute("SELECT DISTINCT source_id FROM text_segment WHERE deleted=0"):
            self._audio(sid, self._source(sid), load=False)

    def _audio(self, sid: str, src: sqlite3.Row, *, load: bool = True) -> tuple[str, dict | None, tuple | None]:
        if not src["aid"]:
            return "waiting", None, None
        try:
            key, path, ordinal, mapping, win = self._track(sid, src)
        except CoreError as exc:
            return "failed", exc.to_wire(), None
        except OSError as exc:
            return "failed", CoreError("decode-failed", path=str(exc.filename), detail=str(exc)).to_wire(), None
        if key == src["fingerprint"]:
            if not load:
                return "ready", None, None
            data = self.conn.execute("SELECT energy FROM subtitle_quality WHERE source_id=?", (sid,)).fetchone()[0]
            if data and len(data) % 2 == 0:
                return "ready", None, (key, mapping, win, np.frombuffer(data, "<i2") / 10)
        if sid in self.errors and self.errors[sid][0] == key:
            return "failed", self.errors[sid][1], None
        if self.pending.get(sid) != key and not self.closing:
            self.pending[sid] = key
            self.pool.submit(self._build, sid, key, path, ordinal)
        return "pending", None, None

    def configure(self, sid: str, mix: str | None) -> None:
        src = self._source(sid)
        if mix is not None:
            a = assets.get(self.conn, mix)
            if (a["source_id"] != sid or a["origin"] != "stream" or src["duration"] is None
                    or not Mapping.of(a["mapping"]).is_full_track(src["duration"])):
                raise CoreError("bad-request", method="subtitleQuality.configure", reason="expected full original stream of this source")
        self.conn.execute("INSERT INTO subtitle_quality(source_id,mix_id) VALUES(?,?) "
                          "ON CONFLICT(source_id) DO UPDATE SET mix_id=excluded.mix_id", (sid, mix))
        self.errors.pop(sid, None)
        if self.conn.execute("SELECT 1 FROM text_segment WHERE source_id=? AND deleted=0 LIMIT 1", (sid,)).fetchone():
            self._audio(sid, self._source(sid), load=False)
        self.emit("subtitleQuality.changed", {"sourceId": sid})

    def _edge(self, audio: tuple, at: float, other: float, head: bool) -> dict | None:
        identity, mapping, win, db = audio
        key = (identity, at, other, head)
        if key not in self.edges:
            try:
                pos = win.to_file(mapping.to_local(at))
                end = win.to_file(mapping.to_local(max(mapping.source_start, min(other, mapping.source_end))))
            except CoreError:
                return None
            self.edges[key] = qc.boundary(db, pos, end, head)
            if len(self.edges) > 8192:
                self.edges.popitem(last=False)
        self.edges.move_to_end(key)
        return self.edges[key]

    @staticmethod
    def _suggest(audio: tuple, at: float, other: float, head: bool, gap: int | None,
                 edge: dict, reason: str) -> float | None:
        if reason not in ("cut", "padding") or (gap is not None and gap < 40):
            return None
        _, mapping, win, db = audio
        try:
            target = qc.suggest(db, win.to_file(mapping.to_local(at)), win.to_file(mapping.to_local(other)),
                                head, edge, reason)
            if target is None:
                return None
            proposed = round(mapping.to_source(win.to_local(target)), 6)
        except CoreError:
            return None
        # 余量不能挤进下一句或制造新的接话疑点。
        extension = (at - proposed if head else proposed - at) * 1000
        if gap is not None and gap - extension < 40:
            return None
        return proposed

    def scan(self, sid: str, level: str = "normal", include_oped: bool = False,
             *, overrides: dict[str, dict] | None = None) -> dict:
        """所有计数都从同一份当前快照取。筛选只改变 selected，不影响证据、覆盖或听审。"""
        src = self._source(sid)
        rows = self.conn.execute(
            "SELECT t.id,t.start,t.end,t.text,t.version,l.evidence FROM text_segment t "
            "LEFT JOIN subtitle_listened l ON l.segment_id=t.id WHERE t.source_id=? AND t.deleted=0 "
            "ORDER BY t.start,t.end,t.id", (sid,)).fetchall()
        if overrides:
            rows = [dict(r) | overrides.get(r["id"], {}) for r in rows]
            rows.sort(key=lambda r: (r["start"], r["end"], r["id"]))
        status, error, audio = self._audio(sid, src) if rows else ("empty", None, None)
        # 听审只收起整句落在同一个已登记 OP/ED 内的台词，跨界对白仍参与筛选。
        opeds = self.conn.execute("SELECT start,end,kind FROM oped WHERE source_id=? AND deleted=0", (sid,)).fetchall()
        items = []
        checked = 0
        prev_end = None
        for i, r in enumerate(rows):
            a, b = r["start"], r["end"]
            oped = next((kind for lo, hi, kind in opeds if contains(lo, hi, a, b)), None)
            after = rows[i + 1]["start"] if i + 1 < len(rows) else None
            gaps = [_gap(a, prev_end), _gap(after, b)]
            # 短句可能整个落在前一句里，单看句尾和下一句的间隔会漏掉重叠。
            isolated = all(g is None or g >= 0 for g in gaps)
            prev_end = max(prev_end, b) if prev_end is not None else b
            edges = []
            rank = 0
            for head, at, other, gap in ((True, a, b, gaps[0]), (False, b, a, gaps[1])):
                edge = self._edge(audio, at, other, head) if audio else None
                checked += int(edge is not None)
                reason, severity = qc.classify(edge, gap)
                overlap = gap is not None and gap < 0
                outside = at < 0 or (src["duration"] is not None and at > src["duration"])
                rank = max(rank, severity)
                if overlap:
                    rank = max(rank, 3 if gap <= -100 else 2)
                if outside:
                    rank = 3
                target = None
                if isolated and edge and not outside:
                    target = self._suggest(audio, at, other, head, gap, edge, reason)
                edges.append({"outsideSource": outside, "gapMs": gap, "reason": reason, "measurement": edge,
                              "suggestedAt": target})
            token = digest([audio[0], r["id"], a, b, r["text"], gaps]) if all(e["measurement"] for e in edges) else None
            items.append({"id": r["id"], "ordinal": i + 1, "version": r["version"], "text": r["text"], "start": a, "end": b,
                          "head": edges[0], "tail": edges[1], "rank": rank, "oped": oped,
                          "selected": rank >= qc.LEVEL[level] and (include_oped or oped is None),
                          "token": token, "listened": bool(token and token == r["evidence"])})
        if status == "ready" and checked < 2 * len(items):
            status = "partial"
        # 两端独立外扩也可能挤占同一个间隙。这时两边都交给听审。
        for left, right in zip(items, items[1:]):
            a, b = left["tail"]["suggestedAt"], right["head"]["suggestedAt"]
            if a is not None and b is not None and b - a < 0.04:
                left["tail"]["suggestedAt"] = right["head"]["suggestedAt"] = None
        return {"sourceId": sid, "assetId": src["aid"], "mixId": src["mix_id"], "status": status, "error": error,
                "timelineChecked": 2 * len(items), "audioChecked": checked, "totalEndpoints": 2 * len(items),
                "flagged": sum(r["rank"] > 0 for r in items),
                "selected": sum(r["selected"] for r in items), "selectedListened": sum(r["selected"] and r["listened"] for r in items),
                "remaining": sum(r["rank"] > 0 and not r["listened"] for r in items), "rows": items}

    def _plan(self, edits: EditService, sid: str, drafts: list[dict]) -> tuple[dict, dict]:
        before = {r["id"]: r for r in self.scan(sid)["rows"]}
        overrides, ops = {}, []
        for draft in drafts:
            key = draft["id"]
            row = before.get(key)
            if not row or row["version"] != draft["version"] or not row["token"] or row["token"] != draft["token"]:
                raise CoreError("subtitle-evidence-changed")
            coords = {"start": float(draft["start"]), "end": float(draft["end"])}
            if key in overrides or all(row[k] == v for k, v in coords.items()):
                raise CoreError("bad-request", method="subtitleQuality.preview", reason="duplicate-or-unchanged")
            overrides[key] = coords
            ops.append({"entity": "segment", "id": key, "version": draft["version"], "fields": coords})
        if not ops:
            raise CoreError("bad-request", method="subtitleQuality.preview", reason="empty")
        batch = {"label": {"code": "segment-edit", "args": {}}, "ops": ops}
        changes = edits.preview(batch)["changes"]
        after = self.scan(sid, overrides=overrides)["rows"]
        affected = [r for r in after if r["id"] in overrides or any(
            r[k]["gapMs"] != before[r["id"]][k]["gapMs"] for k in ("head", "tail"))]
        if any(not r["token"] for r in affected if r["id"] in overrides):
            raise CoreError("subtitle-evidence-changed")

        def pairs(rows):
            # 比较完整交叠关系，不能只看离端点最近的一句。
            result = set()
            active = []
            for r in rows:
                active = [x for x in active if x["end"] > r["start"]]
                for x in active:
                    if (r["id"] in overrides or x["id"] in overrides) and overlaps(
                            x["start"], x["end"], r["start"], r["end"]):
                        result.add(tuple(sorted((x["id"], r["id"]))))
                active.append(r)
            return result

        new = [list(p) for p in sorted(pairs(after) - pairs(before.values()))]
        # 已听标记和筛选档位不改变草稿。修改对象、邻接关系、检测轨和音素影响必须与预览一致。
        basis = [(r["id"], r["version"], before[r["id"]]["token"], r["token"]) for r in affected]
        return batch, {"previewToken": digest([basis, changes, new]), "changes": changes,
                       "affected": affected, "newOverlaps": new}

    def preview(self, edits: EditService, sid: str, drafts: list[dict]) -> dict:
        return self._plan(edits, sid, drafts)[1]

    def apply(self, edits: EditService, sid: str, drafts: list[dict], token: str) -> dict:
        with transaction(self.conn):
            batch, plan = self._plan(edits, sid, drafts)
            if token != plan["previewToken"]:
                raise CoreError("subtitle-evidence-changed")
            edit_id, changes = edits.apply_within(batch)
        if edits.on_change:
            edits.on_change(changes)
        return {"editId": edit_id}

    def listened(self, sid: str, tokens: list[str], value: bool) -> None:
        current = {r["token"]: r["id"] for r in self.scan(sid)["rows"] if r["token"]}
        if not tokens or not set(tokens) <= current.keys():
            raise CoreError("subtitle-evidence-changed")
        with transaction(self.conn):
            for token in set(tokens):
                if value:
                    self.conn.execute("INSERT OR REPLACE INTO subtitle_listened VALUES(?,?)", (current[token], token))
                else:
                    self.conn.execute("DELETE FROM subtitle_listened WHERE segment_id=?", (current[token],))
        self.emit("subtitleQuality.changed", {"sourceId": sid})
