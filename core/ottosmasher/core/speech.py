"""语音分析（规格 08 §8.1–§8.4、§8.8）：Core 侧——选范围、冻结输入、复用判断、提交任务、采纳结果、读取测量。

- **音素属于原素材时间线**（所有者 2026-10-12【基线变更】，``core/units.py``）：一句台词只有一份当前音素，原素材上所有含人声的音轨都读它；
  回导成品和从它再加工出来的音轨另有一份。版本、当前头、人工修音素时间都挂在“段 + 原素材 / 回导成品”上；在哪条轨上测的只作记录。
- 对可用标注以原测量目标核对指纹。分析语言、段文本、辞典、前端、模型、测量轨、容差或输入音频变了仍需重算。
- 在哪条轨上测：只在盖住整句、含人声的轨上（对齐要整句）。原片页 = 用户正在看的那条轨（没有就是默认人声轨或原混音）；
  段右键同原片页；采样库 = 默认人声轨，没有就是采样所在的轨（盖不住整句时沿加工链往上第一条盖得住的含人声的轨），再没有用原混音
  （回导来的采样只在它那条加工链里找，最后用回导成品）；结果表重跑 = 当前版本测量用的轨（它不在了用默认）。
  明确选的轨盖不住整句或不含人声 → 写原因不分析，不偷偷换轨。
- 目标 = 段区间映射到测量音轨，窗口 = 目标两侧各扩展对齐容差，只送这段的文本，不带邻句。
- 采纳（按顺序）：任务取消 → 不写；段已删或内容（文本、区间）在任务期间变了、其他输入变了 → 只进历史；
  当前人工版本仍适用、或头已被更新 → 只进历史；否则成为新头。失败结果只进历史。采纳时换成原素材秒。
- 同文且覆盖全部非停顿音素的边界调整沿用当前标注，详见 DECISIONS §4。
- 读取测量没有副作用。
时钟：存的音素时间是原素材秒；读出来的（采样、原片页音素层）是读取方那条轨的局部秒；采样的 start/end 是资产局部秒；段、判定区间是原片秒。
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

import math

from .. import lang
from ..domain.mapping import Mapping
from ..domain.overlap import overlaps
from ..models import f0store, fcpe, registry
from ..store.db import transaction
from ..store.workspace import Workspace
from . import assets as assets_mod
from . import settings as settings_mod
from . import units
from .clock import new_id, now_iso
from .edits import SEGMENT_MAX, ChangeSet, dumps, loads
from .probes import record_probes
from .errors import CoreError

KIND = "alignment"
JOB_KIND = "speech.analyze"
BLOCKED_LIST_MAX = 50
OWNER = units.OWNER


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


def _fingerprint(ver: dict[str, Any], text_version: str, target: list[float], audio: dict[str, Any]) -> str:
    return _sha({
        "language": ver["language"], "text": text_version, "dictionary": ver["dictionary"], "frontend": ver["frontend"],
        "model": ver["model"], "target": [round(t, 6) for t in target], "tolerance": ver["tolerance"], "audio": audio,
    })


def _fresh(use: Any, item: dict[str, Any], ver: dict[str, Any]) -> bool:
    """仅对已经判定可用的版本沿用原测量目标，其余输入仍逐一核对。"""
    inputs = loads(use["inputs"])
    target = inputs.get("target")
    fp = _fingerprint(ver, item["textVersion"], target, item["audio"]) if target else item["fingerprint"]
    return inputs.get("fingerprint") == fp


def _txt(text: str) -> dict[str, Any]:
    return {"text": text, "source": "segment", "version": hashlib.sha256(text.encode("utf-8")).hexdigest()[:16], "equalsSubtitle": False}


# 文字本身读不出音的失败（重跑不会好，要改段的文字）：准备清单把这些段算作“读不了”，不挡“语音分析”这一项
UNREADABLE = frozenset({("frontend-failed", "empty-text"), ("frontend-failed", "no-phonemes")})

class SpeechService:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, jobs: Any, support_dir: Path, on_change: Callable[[ChangeSet], None] | None = None) -> None:
        self.conn = conn
        self.ws = ws
        self.jobs = jobs
        self.support_dir = support_dir
        self.on_change = on_change
        jobs.adopters[JOB_KIND] = self._adopt

    # ------------------------------------------------------------ 段与分析单元（段 + 原素材 / 回导成品）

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

    def segment_unit(self, seg: Any, asset_id: str, memo: dict[str, Any] | None = None) -> dict[str, Any]:
        """一段在一条测量音轨上的分析单元（归属 = 段 + 这条轨的原素材 / 回导成品）；处理不了抛 speech-blocked
        （no-text / other-source / out-of-track / no-voice 不含人声 / partial-track 盖不住整句）。"""
        text = (seg["text"] or "").strip()
        if not text:
            raise CoreError("speech-blocked", reason="no-text")
        asset = self._asset(asset_id, memo)
        if asset["source_id"] != seg["source_id"]:
            raise CoreError("speech-blocked", reason="other-source")
        tgt = units.seg_target(float(seg["start"]), float(seg["end"]), asset["mapping"], float(asset["duration"]))
        if tgt is None:
            raise CoreError("speech-blocked", reason="out-of-track")
        if not units.voiced(asset):
            raise CoreError("speech-blocked", reason="no-voice")
        if not units.covers(asset["mapping"], float(seg["start"]), float(seg["end"])):
            raise CoreError("speech-blocked", reason="partial-track")
        return {
            "unitId": units.unit_id(seg["id"], units.base_of(asset)), "segment": seg["id"], "asset": asset_id, "target": tgt,
            "name": text.replace("\n", " "), "txt": _txt(text), "seg": {"start": float(seg["start"]), "end": float(seg["end"]), "text": seg["text"]},
        }

    def default_track(self, base: str, source_id: str) -> str | None:
        """一个归属默认在哪条轨上测：原素材 → 分析音轨（默认人声轨，没有就是原混音）；回导成品 → 它自己。"""
        return units.analysis_track(self.conn, source_id) if base == source_id else base

    def sample_track(self, own: dict[str, Any], seg: Any, memo: dict[str, Any] | None = None) -> str | None:
        """采样入口在哪条轨上测这句：默认人声轨（原素材那一份才有）；没有就沿采样所在的轨往上（只在同一归属里），
        第一条含人声、盖住整句的轨；再没有用默认（原混音 / 回导成品）。"""
        base = units.base_of(own)
        if base == own["source_id"]:
            r = self.conn.execute("SELECT asset_id FROM default_track WHERE source_id=? AND role='vocal'", (own["source_id"],)).fetchone()
            if r is not None:
                return r[0]
        cur: str | None = own["id"]
        seen: set[str] = set()
        while cur and cur not in seen:
            seen.add(cur)
            try:
                a = self._asset(cur, memo)
            except CoreError:
                break
            if units.base_of(a) != base:
                break
            if units.voiced(a) and units.covers(a["mapping"], float(seg["start"]), float(seg["end"])):
                return a["id"]
            cur = a["input_asset_id"]
        return self.default_track(base, own["source_id"])

    def unit_by_id(self, unit_id: str, memo: dict[str, Any] | None = None) -> dict[str, Any]:
        """``seg:<段>@<音轨>`` = 给这条轨上的读取方测（选轨同采样入口：默认人声轨 → 这条轨或它往上盖得住整句的人声轨 → 默认）；
        ``seg:<段>@<归属>`` = 在当前版本测量用的轨上（它不在了、换了覆盖用默认）重测。"""
        seg_id, x = units.parse(unit_id)
        seg = self._segment(seg_id)
        if seg is None or seg["deleted"]:
            raise CoreError("speech-blocked", reason="segment-deleted")
        row = self.conn.execute("SELECT source_id, reimport_id FROM sound_asset WHERE id=?", (x,)).fetchone()
        if row is not None and units.base_of(row) != x:
            track = self.sample_track(self._asset(x, memo), seg, memo)  # 一条轨（不是归属本身）上的读取方
            if track is None:
                raise CoreError("speech-blocked", reason="no-track")
            return self.segment_unit(seg, track, memo)
        unit_id = units.unit_id(seg_id, x)
        head = self.conn.execute(
            "SELECT r.asset_id FROM measure_head h JOIN measure_run r ON r.id = h.run_id WHERE h.owner_type=? AND h.owner_id=? AND h.kind=?", (OWNER, unit_id, KIND)
        ).fetchone()
        if head is not None:
            try:
                return self.segment_unit(seg, head[0], memo)
            except CoreError:
                pass
        track = self.default_track(x, seg["source_id"])
        if track is None:
            raise CoreError("speech-blocked", reason="no-track")
        return self.segment_unit(seg, track, memo)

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

    def usable_run(self, unit: str, seg: Any) -> sqlite3.Row | None:
        return units.usable_run(self.conn, unit, seg)

    def _versions(self, language: str | None = None) -> dict[str, Any]:
        values = settings_mod.values(self.conn)
        profile = lang.get(language)
        return {
            "language": profile.code,
            **profile.alignment_versions(self.ws.models, self.support_dir, self.ws.dictionary, values["frontend.user_dictionary"]["compiled"]),
            "tolerance": [float(values["analysis.tolerance_before"]), float(values["analysis.tolerance_after"])],
        }

    def _locate(self, asset_id: str, start: float, end: float, memo: dict[str, Any] | None) -> tuple[dict[str, Any], Any, Any, dict[str, Any]]:
        """资产与存放 [start, end) 的文件窗口；同一次计划里按资产记住（分离资产的定位要探测文件，几百条采样不能每条都探测）。"""
        hit = memo.get(asset_id) if memo is not None else None
        if hit is not None and hit[2].covers(start, end):
            return hit
        asset = assets_mod.get(self.conn, asset_id)
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        assets_mod.check_media(media)  # 文件缺失或被改动 → 明确报错（进 K），不回退别的轨
        out = (asset, ref, win, media)
        if memo is not None:
            memo[asset_id] = out
        return out


    def _build(
        self, owner_type: str, owner: str, name: str, asset_id: str, start: float, end: float, txt: dict[str, Any], ver: dict[str, Any], memo: dict[str, Any] | None
    ) -> dict[str, Any]:
        asset, ref, win, media = self._locate(asset_id, start, end, memo)
        snap = media["snapshot"] or {}
        before, after = ver["tolerance"]
        lo = max(0.0, win.local_start)
        hi = min(float(asset["duration"]), win.local_end)
        ws_, we_ = max(lo, start - before), min(hi, end + after)
        sr = ref.sample_rate
        a, b = round(win.to_file(ws_) * sr), round(win.to_file(we_) * sr)
        w0, w1 = win.to_local(a / sr), win.to_local(b / sr)
        who = assets_mod.measured_as(media, win)  # 独立化切片 = 原存储的同一段声音（L32）
        audio = {
            "asset": asset["id"],
            "mapping": asset["mapping"],
            "media": who["media"],
            "snapshot": who["snapshot"],
            "ordinal": who["ordinal"] if who["ordinal"] is not None else ref.ordinal,
            "storage": who["storage"],
        }
        return {
            "ownerType": owner_type, "owner": owner, "sample": owner if owner_type == "sample" else None, "asset": asset["id"], "name": name,
            "text": txt["text"], "textSource": txt["source"], "textVersion": txt["version"], "equalsSubtitle": txt["equalsSubtitle"],
            "target": [start, end], "window": [w0, w1], "requested": ver["tolerance"], "actual": [round(start - w0, 6), round(w1 - end, 6)],
            "truncated": [start - before < lo - 1e-9, end + after > hi + 1e-9],
            "file": {"path": ref.path, "ordinal": ref.ordinal, "sample_rate": ref.sample_rate, "channels": ref.channels, "codec": ref.codec, "format": ref.format_name},
            "frames": [a, b], "audio": audio, "fingerprint": _fingerprint(ver, txt["version"], [start, end], audio),
        }



    # ------------------------------------------------------------ 范围与计划（08 §8.4，单元 = 段 + 原素材 / 回导成品，每项带测量用的轨）

    _SAMPLE_COLS = 'id, asset_id, start, "end", src_start, src_end, name, nature, origin, text_snapshot, tag_judge_start, tag_judge_end'

    def _samples(self, ids: Iterable[str]) -> list[sqlite3.Row]:
        ids = list(dict.fromkeys(ids))
        out = []
        for i in range(0, len(ids), 500):
            chunk = ids[i : i + 500]
            rows = {r["id"]: r for r in self.conn.execute(f"SELECT {self._SAMPLE_COLS} FROM sample WHERE candidate_state<>2 AND id IN ({','.join('?' * len(chunk))})", chunk)}
            out += [rows[x] for x in chunk if x in rows]
        return out

    def _track_for(self, source_id: str, asset_id: str | None) -> str | None:
        """原片页入口用的音轨：用户选的当前查看的轨（必须属于这个原片），否则默认人声轨（没有就是原混音）。"""
        if asset_id is not None:
            r = self.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (asset_id,)).fetchone()
            if r is not None and r[0] == source_id:
                return asset_id
        return units.analysis_track(self.conn, source_id)

    def _source_units(self, source_ids: Iterable[str], asset_id: str | None, memo: dict[str, Any], blocked: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
        """原片入口：所选原片中、区间不与已确认 OP/ED 正长度交叠的段，在所选音轨上（不需要先建采样）。"""
        out: dict[str, dict[str, Any]] = {}
        for sid in dict.fromkeys(source_ids):
            track = self._track_for(sid, asset_id)
            if track is None:
                blocked.append({"id": sid, "name": sid, "reason": "no-track"})
                continue
            opeds = [(r[0], r[1]) for r in self.conn.execute('SELECT start, "end" FROM oped WHERE source_id=? AND deleted=0', (sid,))]
            for seg in self.conn.execute(f'SELECT {self._SEG_COLS} FROM text_segment WHERE source_id=? AND deleted=0 ORDER BY start, "end", id', (sid,)):
                if any(overlaps(seg["start"], seg["end"], a, b) for a, b in opeds):
                    continue
                try:
                    u = self.segment_unit(seg, track, memo)
                except CoreError:
                    continue  # 不在这条音轨的范围里：不在原片入口的范围里
                out.setdefault(u["unitId"], u)
        return out

    def plan(self, entry: str, ids: list[str], rerun_fresh: bool, asset_id: str | None = None, reader_asset_id: str | None = None) -> dict[str, Any]:
        if entry not in ("source", "segments", "samples", "units"):
            raise CoreError("speech-invalid", reason="not-an-option", field="entry")
        ver = self._versions()
        memo: dict[str, Any] = {}
        specs: dict[str, dict[str, Any]] = {}
        blocked: list[dict[str, Any]] = []
        if entry == "source":
            specs = self._source_units(ids, asset_id, memo, blocked)
        elif entry == "segments":
            for sid in dict.fromkeys(ids):
                seg = self._segment(sid)
                if seg is None or seg["deleted"]:
                    blocked.append({"id": sid, "name": sid, "reason": "segment-deleted"})
                    continue
                try:
                    if reader_asset_id and not asset_id:
                        track = self.sample_track(self._asset(reader_asset_id, memo), seg, memo)
                    else:
                        track = self._track_for(seg["source_id"], asset_id)
                    if track is None:
                        raise CoreError("speech-blocked", reason="no-track")
                    u = self.segment_unit(seg, track, memo)
                except CoreError as e:
                    blocked.append({"id": sid, "name": (seg["text"] or "").replace("\n", " "), "reason": e.args_.get("reason") or e.code})
                    continue
                specs.setdefault(u["unitId"], u)
        elif entry == "samples":
            for s in self._samples(ids):
                judge = self.judge_of(s, memo)
                own = self._asset(s["asset_id"], memo)
                src = own["source_id"]
                if not units.voiced(own):
                    blocked.append({"id": s["id"], "name": s["name"], "reason": "no-voice"})
                    continue
                segs = self.read_segments(src, *judge) if judge else []
                if not segs:
                    blocked.append({"id": s["id"], "name": s["name"], "reason": "no-text"})
                    continue
                for seg in segs:
                    try:
                        track = self.sample_track(own, seg, memo)
                        if track is None:
                            raise CoreError("speech-blocked", reason="no-track")
                        u = self.segment_unit(seg, track, memo)
                    except CoreError as e:
                        blocked.append({"id": s["id"], "name": s["name"], "reason": e.args_.get("reason") or e.code})
                        continue
                    specs.setdefault(u["unitId"], u)
        else:
            for uid in dict.fromkeys(ids):
                try:
                    specs[uid] = self.unit_by_id(uid, memo)
                except CoreError as e:
                    blocked.append({"id": uid, "name": uid, "reason": e.args_.get("reason") or e.code})
        run: list[dict[str, Any]] = []
        fresh: list[dict[str, Any]] = []
        mix = 0
        for u in specs.values():
            try:
                it = self._build(OWNER, u["unitId"], u["name"], u["asset"], u["target"][0], u["target"][1], u["txt"], ver, memo)
            except CoreError as e:
                blocked.append({"id": u["unitId"], "name": u["name"], "reason": e.args_.get("reason") if e.code == "speech-blocked" else e.code})
                continue
            it |= {"segment": u["segment"], "seg": u["seg"]}
            asset = self._asset(u["asset"], memo)
            if asset["origin"] == "stream" or not asset["roles"]:
                mix += 1
            head = self._head_row(u["unitId"])
            it["baseHead"] = head["run_id"] if head else None
            it["baseVersion"] = head["version"] if head else 0
            use = units.pick_usable(units.runs_for(self.conn, u["unitId"]), u["seg"], it["baseHead"])
            is_fresh = use is not None and _fresh(use, it, ver)
            if is_fresh and not rerun_fresh:
                fresh.append(it)
            else:
                run.append(it | {"wasFresh": True} if is_fresh else it)
        return {"run": run, "fresh": fresh, "blocked": blocked, "mix": mix, "versions": ver}

    def preview(self, entry: str, ids: list[str], rerun_fresh: bool, asset_id: str | None = None, reader_asset_id: str | None = None) -> dict[str, Any]:
        p = self.plan(entry, ids, rerun_fresh, asset_id, reader_asset_id)
        fresh_all = sum(1 for it in p["run"] if it.get("wasFresh")) + len(p["fresh"])
        return {
            "run": len(p["run"]), "fresh": len(p["fresh"]), "blocked": len(p["blocked"]),
            "blockedList": p["blocked"][:BLOCKED_LIST_MAX], "mixBound": p["mix"], "freshAll": fresh_all,
        }

    def submit(self, entry: str, ids: list[str], rerun_fresh: bool, asset_id: str | None = None, background: bool = False, reader_asset_id: str | None = None) -> dict[str, Any]:
        p = self.plan(entry, ids, rerun_fresh, asset_id, reader_asset_id)
        if not p["run"]:
            raise CoreError("speech-nothing-to-do", fresh=len(p["fresh"]), blocked=len(p["blocked"]))
        return self._submit_items(p["run"], p["fresh"], p["versions"], background)

    def _submit_items(self, run: list[dict[str, Any]], fresh: list[dict[str, Any]], ver: dict[str, Any], background: bool = False) -> dict[str, Any]:
        items = []
        for i, it in enumerate(run):
            items.append({**it, "idx": i})
        params = {
            "items": items,
            "dictionary": {"path": ver["dictionaryPath"], "version": ver["dictionary"]},
            "versions": {k: v for k, v in ver.items() if k != "dictionaryPath"},
            "models_dir": str(self.ws.models),
            "support_dir": str(self.support_dir),
        }
        params["f0"] = self._f0_plan(items)
        params["skipped"] = [{"owner": it["owner"], "ownerType": it["ownerType"], "name": it["name"]} for it in fresh]
        affects = {"asset": sorted({it["asset"] for it in items})}
        job = self.jobs.submit(JOB_KIND, params, affects, background=background)
        self.jobs.add_items(job["id"], [(it["owner"], "queued") for it in items] + [(it["owner"], "skipped") for it in fresh])
        return self.jobs.summary(job["id"])

    # ------------------------------------------------------------ 人工修正（08 §8.7）：改的是“这段在这条轨上的分析”，所有读它的采样和原片页音素层同时生效

    def _head_full(self, owner: str) -> tuple[sqlite3.Row, sqlite3.Row, sqlite3.Row]:
        head = self.conn.execute("SELECT * FROM measure_head WHERE owner_type=? AND owner_id=? AND kind=?", (OWNER, owner, KIND)).fetchone()
        if head is None:
            raise CoreError("speech-edit-invalid", reason="no-analysis")
        run = self.conn.execute("SELECT * FROM measure_run WHERE id=?", (head["run_id"],)).fetchone()
        if run["status"] != "ok":
            raise CoreError("speech-edit-invalid", reason="no-analysis")
        seg = self._segment(units.parse(owner)[0])
        if seg is None or seg["deleted"]:
            raise CoreError("speech-edit-invalid", reason="segment-deleted")
        return head, run, seg

    @staticmethod
    def parse_times(text: str) -> list[dict[str, Any]]:
        """精确时间文本：每行「开始秒 Tab 结束秒 Tab 音素」（空行忽略）。"""
        out = []
        for i, raw in enumerate(text.replace("\r\n", "\n").split("\n"), start=1):
            if not raw.strip():
                continue
            parts = raw.strip().split("\t") if "\t" in raw else raw.split()
            if len(parts) != 3:
                raise CoreError("speech-edit-invalid", reason="format", line=i)
            try:
                a, b = float(parts[0]), float(parts[1])
            except ValueError:
                raise CoreError("speech-edit-invalid", reason="number", line=i) from None
            out.append({"start": a, "end": b, "label": parts[2].strip()})
        return out



    def save_manual(self, owner: str, version: int, phones: list[dict[str, Any]] | None, text: str | None, asset_id: str | None = None) -> dict[str, Any]:
        """编辑这句的音素时间 → 新的人工版本并成为当前头（之后的自动重跑不覆盖它，除非该版本已不适用）。只能改时间：行数、标签、顺序不变；
        前一个结束 ≤ 本个开始 < 本个结束 ≤ 窗口终点（不重叠，允许空隙；句中停顿可以零长度）。版本变了要求重新载入；旧头不再适用时不能在它上面改。
        时间是 ``asset_id`` 这条轨（读取方，默认 = 测量用的轨）的局部秒，只含这条轨盖得住的那几个音素；
        被这条轨的边界裁掉的端点没改就保持原值（所有者 2026-10-12：从拉平成品上也能改）。"""
        owner = units.normalize(self.conn, owner)
        head, run, seg = self._head_full(owner)
        if int(head["version"]) != int(version):
            raise CoreError("speech-edit-conflict", expected=int(version), actual=int(head["version"]))
        if not units.boundary_fit(run, seg):
            raise CoreError("speech-edit-invalid", reason="segment-changed")
        if text is not None:
            phones = self.parse_times(text)
        res = loads(run["result"])
        inputs = loads(run["inputs"])
        profile = lang.get((inputs.get("versions") or {}).get("language", lang.JAPANESE))
        old = res["phones"]
        reader = assets_mod.get(self.conn, asset_id or run["asset_id"])
        m = Mapping.of(reader["mapping"])
        seen = units.to_reader(old, m)
        new = list(phones or [])
        if len(new) != len(seen):
            raise CoreError("speech-edit-invalid", reason="count", expected=len(seen), got=len(new))
        out = [dict(p) for p in old]
        for k, (v, n) in enumerate(zip(seen, new, strict=True), start=1):
            if str(n.get("label", "")) != v["label"]:
                raise CoreError("speech-edit-invalid", reason="label", line=k)
            a, b = n.get("start"), n.get("end")
            if not all(isinstance(x, (int, float)) and math.isfinite(x) for x in (a, b)):
                raise CoreError("speech-edit-invalid", reason="number", line=k)
            o = out[v["i"]]
            try:
                # 没改的端点保持原值（可能被这条轨的边界裁过）；改了的换回原素材秒
                sa = float(o["start"]) if abs(float(a) - float(v["start"])) < 1e-6 else m.to_source(float(a))
                sb = float(o["end"]) if abs(float(b) - float(v["end"])) < 1e-6 else m.to_source(float(b))
            except CoreError:
                raise CoreError("speech-edit-invalid", reason="order", line=k) from None
            out[v["i"]] = o | {"start": round(sa, 6), "end": round(sb, 6), "_edited": True}
        w0, w1 = (res.get("window") or [run["range_start"], run["range_end"]])
        prev = float(w0)
        final = []
        for i, o in enumerate(out, start=1):
            a, b = float(o["start"]), float(o["end"])
            if a < prev - 1e-9 or b > float(w1) + 1e-9 or not (a < b or (a == b and o["label"] == "pau")):
                raise CoreError("speech-edit-invalid", reason="order", line=i)
            prev = b
            ph = {k: v for k, v in o.items() if k not in ("start", "end", "eff", "strength", "_edited")} | {"start": a, "end": b}
            if o["label"] in profile.effective_labels or o.get("orig") in profile.effective_labels:
                ph["eff"] = [a, b]  # 人工版本不收缩
            elif o.get("eff") is not None:
                ph["eff"] = o["eff"]
            if o.get("strength") is not None:
                ph["strength"] = o["strength"]
            final.append(ph)
        # 起音强度按新时间重算（18 A15）：在测量用的那条轨上；它的声音已经不在（原素材已释放）就保留原值
        try:
            meas = assets_mod.get(self.conn, run["asset_id"])
            mm = Mapping.of(meas["mapping"])
            loc = lambda t: mm.to_local(min(max(t, mm.source_start), mm.source_end))  # noqa: E731
            strengths = self._strengths(profile, run["asset_id"], loc(float(w0)), loc(float(w1)),
                                        [(p.get("orig", p["label"]), loc(p["start"]), loc(p["end"])) for p in final])
            for p, st in zip(final, strengths, strict=True):
                if st is not None:
                    p["strength"] = round(float(st), 6)
        except CoreError:
            pass
        rid = new_id()
        span = units.span_of({"phones": final})
        with transaction(self.conn):
            self.conn.execute(
                "INSERT INTO measure_run(id, kind, owner_type, owner_id, asset_id, range_start, range_end, inputs, status, manual, result, created_at,"
                " span_start, span_end, seg_start, seg_end, seg_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ok', 1, ?, ?, ?, ?, ?, ?, ?)",
                (rid, KIND, OWNER, owner, run["asset_id"], run["range_start"], run["range_end"], dumps(inputs | {"manualOf": run["id"], "editedOn": reader["id"]}),
                 dumps(res | {"phones": final}), now_iso(), span[0] if span else None, span[1] if span else None,
                 seg["start"], seg["end"], seg["text"]),
            )
            self.conn.execute("UPDATE measure_head SET run_id=?, version=version+1 WHERE owner_type=? AND owner_id=? AND kind=?", (rid, OWNER, owner, KIND))
        self._changed([owner])
        return {"runId": rid, "version": int(head["version"]) + 1}

    def switch_head(self, owner: str, run_id: str, version: int) -> dict[str, Any]:
        """切换版本：这句当前可用的成功版本（人工/模型，可能测在不同的轨上）之间换当前头。"""
        owner = units.normalize(self.conn, owner)
        head, _cur, seg = self._head_full(owner)
        if int(head["version"]) != int(version):
            raise CoreError("speech-edit-conflict", expected=int(version), actual=int(head["version"]))
        r = self.conn.execute("SELECT * FROM measure_run WHERE id=? AND owner_type=? AND owner_id=? AND kind=?", (run_id, OWNER, owner, KIND)).fetchone()
        if r is None or r["status"] != "ok":
            raise CoreError("speech-edit-invalid", reason="not-a-version")
        if not units.boundary_fit(r, seg):
            raise CoreError("speech-edit-invalid", reason="segment-changed")
        with transaction(self.conn):
            self.conn.execute("UPDATE measure_head SET run_id=?, version=version+1 WHERE owner_type=? AND owner_id=? AND kind=?", (run_id, OWNER, owner, KIND))
        self._changed([owner])
        return {"runId": run_id, "version": int(head["version"]) + 1}

    def samples_reading(self, owners: Iterable[str]) -> set[str]:
        """读到这些“段 + 归属”的采样：归属相同（原素材上的所有音轨，或这个回导成品及其加工成品）、判定区间与段正长度交叠的。"""
        out: set[str] = set()
        for o in owners:
            try:
                seg_id, base = units.parse(units.normalize(self.conn, o))
            except CoreError:
                continue
            seg = self._segment(seg_id)
            if seg is None:
                continue
            out |= {r[0] for r in self.conn.execute(
                f"SELECT s.id FROM sample s JOIN sound_asset a ON a.id = s.asset_id WHERE a.source_id=? AND {units.base_sql('a')}=?"
                " AND s.tag_judge_start < ? AND s.tag_judge_end > ?", (seg["source_id"], base, seg["end"], seg["start"]))}
        return out

    def _changed(self, owners: Iterable[str]) -> None:
        """变更事件里 ``measure`` = 分析单元与读到它们的采样（所有音轨上的），界面据此刷新。"""
        owners = list(owners)
        if self.on_change and owners:
            cs = ChangeSet()
            for o in owners:
                cs.add("measure", o)
            for sid in self.samples_reading(owners):
                cs.add("measure", sid)
            self.on_change(cs)

    def _strengths(self, profile: lang.LanguageProfile, asset_id: str, w0: float, w1: float, phones: list[tuple[str, float, float]]) -> list[float | None]:
        from ..media import decode as dec

        asset, ref, win, media = self._locate(asset_id, w0, w1, None)
        sr = ref.sample_rate
        a, b = round(win.to_file(w0) * sr), round(win.to_file(w1) * sr)
        pcm = dec.decode_frames(ref, a, b, cache=self.ws.data / "Cache")
        t0 = win.to_local(a / sr)
        return profile.onset_strengths(pcm, sr, [(lab, s - t0, e - t0) for lab, s, e in phones])

    # ------------------------------------------------------------ F0（08 §8.1 第 4 项、10 §10.1：该声音没测过才测）

    @staticmethod
    def f0_sha() -> str:
        return next(f.sha256 for f in registry.spec(fcpe.MODEL_ID).files if f.rel_path == fcpe.MODEL_FILE)

    def _f0_plan(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        by_asset: dict[str, dict[str, Any]] = {}
        for it in items:
            a = by_asset.get(it["asset"])
            if a is None:
                dur = float(self.conn.execute("SELECT duration FROM sound_asset WHERE id=?", (it["asset"],)).fetchone()[0])
                ident = f0store.identity(it["audio"], self.f0_sha())
                a = by_asset[it["asset"]] = {
                    "asset": it["asset"], "identity": ident, "duration": dur, "file": it["file"], "storage": it["audio"]["storage"],
                    "have": f0store.present(self.ws.f0, it["asset"], ident), "chunks": set(),
                }
            a["chunks"] |= set(f0store.chunks_for(it["target"][0], it["target"][1], a["duration"])) - a["have"]
        return [
            {k: v for k, v in a.items() if k != "have"} | {"chunks": sorted(a["chunks"])} for a in by_asset.values() if a["chunks"]
        ]

    def _adopt_f0(self, job_id: str, entries: list[dict[str, Any]], ts: str) -> None:
        self._adopt_f0_dirs(job_id, entries, ts, {})

    def _adopt_f0_dirs(self, job_id: str, entries: list[dict[str, Any]], ts: str, files: dict[str, dict[int, Path]]) -> None:
        """``files``：资产 → {段号: 文件}；没给的按语音分析任务的布局（任务目录/f0/<资产>/<段号>.npy）。"""
        for e in entries:
            src = self.jobs.jobs_dir / job_id / "f0" / e["asset"]
            if self.conn.execute("SELECT 1 FROM sound_asset WHERE id=?", (e["asset"],)).fetchone() is None:
                continue
            given = files.get(e["asset"], {})
            for k in e["chunks"]:
                f0store.adopt_chunk(
                    self.ws.f0, e["asset"], e["identity"], int(k), given.get(int(k), src / f"{k}.npy"), {"model": self.f0_sha(), "frontend": fcpe.FRONTEND_VERSION}
                )
            have = sorted(f0store.present(self.ws.f0, e["asset"], e["identity"]))
            rid = new_id()
            self.conn.execute(
                "INSERT INTO measure_run(id, kind, owner_type, owner_id, asset_id, inputs, status, manual, result, created_at)"
                " VALUES (?, 'f0', 'asset', ?, ?, ?, 'ok', 0, ?, ?)",
                (rid, e["asset"], e["asset"], dumps({"identity": e["identity"], "model": self.f0_sha(), "frontend": fcpe.FRONTEND_VERSION, "job": job_id}),
                 dumps({"identity": e["identity"], "chunks": have}), ts),
            )
            head = self.conn.execute("SELECT 1 FROM measure_head WHERE owner_type='asset' AND owner_id=? AND kind='f0'", (e["asset"],)).fetchone()
            if head is None:
                self.conn.execute("INSERT INTO measure_head(owner_type, owner_id, kind, run_id, version) VALUES ('asset', ?, 'f0', ?, 1)", (e["asset"], rid))
            else:
                self.conn.execute("UPDATE measure_head SET run_id=?, version=version+1 WHERE owner_type='asset' AND owner_id=? AND kind='f0'", (rid, e["asset"]))

    def f0_identity(self, asset_id: str, start: float, end: float) -> tuple[dict[str, Any], str]:
        """存放 [start, end) 的那段声音的 F0 测量身份（f0store.identity）；读取与登记（拉平成品）共用。"""
        asset = assets_mod.get(self.conn, asset_id)
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        who = assets_mod.measured_as(media, win)  # 独立化切片 = 原存储的同一段声音：F0 测量照常可读（L32）
        audio = {
            "asset": asset["id"], "mapping": asset["mapping"], "media": who["media"],
            "snapshot": who["snapshot"], "ordinal": who["ordinal"] if who["ordinal"] is not None else ref.ordinal,
            "storage": who["storage"],
        }
        return asset, f0store.identity(audio, self.f0_sha())

    def f0_frames(self, asset_id: str, start: float, end: float) -> tuple[int, Any, Any]:
        """资产区间的 F0 帧（第一帧序号、[n, 3]、是否已测）；读取没有副作用。"""
        asset = assets_mod.get(self.conn, asset_id)
        dur = float(asset["duration"])
        if not (0 <= start < end <= dur + 1e-6):
            raise CoreError("range-invalid", reason="out-of-bounds", start=start, end=end, duration=dur)
        _, ident = self.f0_identity(asset_id, start, min(end, dur))
        return f0store.read(self.ws.f0, asset_id, ident, start, min(end, dur), dur)

    def record_f0(self, asset_id: str, identity: str, chunks: dict[int, Path], job_id: str, ts: str) -> None:
        """把任务测好的 F0 段放进测量目录，并写测量记录（kind=f0、归属资产）。在调用方事务里执行。"""
        self._adopt_f0_dirs(job_id, [{"asset": asset_id, "identity": identity, "chunks": sorted(chunks)}], ts, {asset_id: chunks})

    def f0(self, asset_id: str, start: float, end: float) -> dict[str, Any]:
        """资产区间的 F0 帧（读取没有副作用）；没测的帧标 missing。时间：资产局部秒，第一帧的中心为 ``t0``。"""
        i0, frames, have = self.f0_frames(asset_id, start, end)
        return {
            "t0": (i0 * fcpe.HOP + fcpe.HOP / 2) / fcpe.SR, "step": fcpe.HOP / fcpe.SR, "count": len(frames),
            "f0": frames[:, 0].astype("<f4").tobytes(), "confidence": frames[:, 1].astype("<f4").tobytes(), "energy": frames[:, 2].astype("<f4").tobytes(),
            "measured": int(have.sum()),
        }



    # ------------------------------------------------------------ 采纳

    def _head_row(self, owner: str) -> sqlite3.Row | None:
        return self.conn.execute(
            "SELECT h.run_id, h.version, r.status, r.manual, r.inputs, r.seg_start, r.seg_end, r.seg_text, r.span_start, r.span_end FROM measure_head h JOIN measure_run r ON r.id=h.run_id"
            " WHERE h.owner_type=? AND h.owner_id=? AND h.kind=?",
            (OWNER, owner, KIND),
        ).fetchone()

    def _adopt(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        params = loads(job["params"])
        items = {it["idx"]: it for it in params["items"]}
        rows = self.conn.execute("SELECT idx, status, error, result_ref FROM job_item WHERE job_id=? AND status IN ('ok', 'failed')", (job["id"],)).fetchall()
        item_dir = self.jobs.jobs_dir / job["id"] / "items"
        ver_now = self._versions()
        memo: dict[str, Any] = {}
        touched: list[str] = []
        ts = now_iso()
        with transaction(self.conn):
            for r in rows:
                it = items.get(r["idx"])
                if it is None or it.get("ownerType") != OWNER or not units.is_unit(str(it.get("owner", ""))):
                    continue  # 旧格式（归属采样 / 字幕行 / 手输单元）的任务：不再登记
                owner = it["owner"]
                if self.conn.execute("SELECT 1 FROM sound_asset WHERE id=?", (it["asset"],)).fetchone() is None:
                    continue  # 资产在任务期间被删了：不登记
                inputs = {k: it.get(k) for k in ("name", "segment", "seg", "text", "textSource", "textVersion", "target", "window",
                                                  "requested", "actual", "truncated", "audio", "fingerprint")}
                inputs |= {"versions": params["versions"], "device": loads(job["device"]), "job": job["id"]}
                span = None
                m = Mapping.of(it["audio"]["mapping"])
                if r["status"] == "ok":
                    # 测量音轨局部秒 → 原素材秒（音素属于原素材时间线）
                    res = units.to_source(json.loads((item_dir / r["result_ref"]).read_text(encoding="utf-8")), m)
                    status = "ok"
                    span = units.span_of(res)
                else:
                    res = {"error": loads(r["error"]) if r["error"] else None}
                    status = "failed"
                seg = it.get("seg") or {}
                rid = new_id()
                self.conn.execute(
                    "INSERT INTO measure_run(id, kind, owner_type, owner_id, asset_id, range_start, range_end, inputs, status, manual, result, created_at,"
                    " span_start, span_end, seg_start, seg_end, seg_text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)",
                    (rid, KIND, OWNER, owner, it["asset"], round(m.to_source(it["target"][0]), 6), round(m.to_source(it["target"][1]), 6), dumps(inputs), status, dumps(res), ts,
                     span[0] if span else None, span[1] if span else None, seg.get("start"), seg.get("end"), seg.get("text")),
                )
                touched.append(owner)
                if status != "ok":
                    continue
                cur = self._segment(it["segment"])
                if cur is None or cur["deleted"] or not units.content_matches({"seg_start": seg.get("start"), "seg_end": seg.get("end"), "seg_text": seg.get("text")}, cur):
                    continue  # 段已删或内容在任务期间变了：只进历史
                head = self._head_row(owner)
                if head is not None:
                    if head["run_id"] != it.get("baseHead") or head["version"] != it.get("baseVersion", head["version"]):
                        continue  # 已被更新：只进历史
                    if head["manual"] and units.boundary_fit(head, cur):
                        continue  # 人工版本（且仍与段一致）：只进历史
                try:
                    now = self.segment_unit(cur, it["asset"], memo)
                    changed = self._build(OWNER, owner, now["name"], now["asset"], now["target"][0], now["target"][1], now["txt"], ver_now, memo)["fingerprint"] != it["fingerprint"]
                except CoreError:
                    changed = True
                if changed:
                    continue  # 其他输入（辞典、音频……）在任务期间变了：只进历史
                self._set_head(owner, rid, head)
        with transaction(self.conn):
            self._adopt_f0(job["id"], result.get("f0") or [], ts)
        record_probes(self.conn, result.get("probes") or [])
        # 成功后清理私有中间文件（逐条结果已进库）；失败的任务不会走到这里，证据保留
        shutil.rmtree(self.jobs.jobs_dir / job["id"] / "cache", ignore_errors=True)
        if touched:
            self._changed(dict.fromkeys(touched))

    def _set_head(self, owner: str, run_id: str, head: sqlite3.Row | None) -> None:
        if head is None:
            self.conn.execute("INSERT INTO measure_head(owner_type, owner_id, kind, run_id, version) VALUES (?, ?, ?, ?, 1)", (OWNER, owner, KIND, run_id))
        else:
            self.conn.execute("UPDATE measure_head SET run_id=?, version=version+1 WHERE owner_type=? AND owner_id=? AND kind=?", (run_id, OWNER, owner, KIND))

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

    def _segment_view(self, seg: sqlite3.Row, asset_id: str, ordinal: int, src: tuple[float, float] | None, memo: dict[str, Any]) -> dict[str, Any]:
        """一段在读取方这条轨上看到的音素：可用版本、实际的当前头、全部版本、状态（ok / stale 段改过 / failed / none）、测在哪条轨上。
        ``src`` = 采样的原素材起止（◐ = 没盖住这段）。"""
        asset = self._asset(asset_id, memo)
        m = Mapping.of(asset["mapping"])
        uid = units.unit_id(seg["id"], units.base_of(asset))
        runs = units.runs_for(self.conn, uid)
        head = self.conn.execute("SELECT run_id, version FROM measure_head WHERE owner_type=? AND owner_id=? AND kind=?", (OWNER, uid, KIND)).fetchone()
        use = units.pick_usable(runs, seg, head["run_id"] if head else None)
        state = "ok"
        if use is None:
            oks = [r for r in runs if r["status"] == "ok"]
            state = "stale" if oks else ("failed" if runs else "none")
        target = units.seg_target(float(seg["start"]), float(seg["end"]), m, float(asset["duration"]))
        cur = next((r for r in runs if head is not None and r["id"] == head["run_id"]), None)
        part = src is not None and (src[0] > float(seg["start"]) + units.EPS or src[1] < float(seg["end"]) - units.EPS)
        use_result = loads(use["result"]) if use is not None else None
        usable_wire = None
        if use is not None:
            version = head["version"] if head and use is cur else 0
            usable_wire = self._run_wire(use, version, self._local_result(use_result, m))
        current_wire = usable_wire if cur is use else None
        if cur is not None and head is not None and cur is not use:
            cur_result = self._local_result(loads(cur["result"]), m) if cur["status"] == "ok" else None
            current_wire = self._run_wire(cur, head["version"], cur_result)
        return {
            "unitId": uid, "segmentId": seg["id"], "ordinal": ordinal, "name": (seg["text"] or "").replace("\n", " "), "text": seg["text"],
            "speakers": loads(seg["speakers"]), "target": list(target) if target else None, "state": state, "partial": bool(part and use is not None),
            "head": usable_wire, "boundaryFit": units.boundary_fit(use, seg) if use is not None else None,
            "current": current_wire,
            "headVersion": int(head["version"]) if head else 0,
            "measuredOn": self._measured_on(use["asset_id"], memo) if use is not None else None,
            "windowSource": ((use_result or {}).get("window") or [use["range_start"], use["range_end"]]) if use is not None else None,
            "runs": [
                {
                    "id": r["id"], "status": r["status"], "manual": bool(r["manual"]), "createdAt": r["created_at"],
                    "error": (loads(r["result"]) or {}).get("error") if r["status"] != "ok" and r["result"] else None, "text": loads(r["inputs"]).get("text"),
                    "matches": units.boundary_fit(r, seg) is not None,
                }
                for r in runs
            ],
        }

    def reading(self, s: sqlite3.Row) -> dict[str, Any]:
        """采样读到的段（所有者 2026-10-12）：判定区间正长度交叠的所有段的音素（原素材上一份、回导来的另一份），换到采样所在的轨上。
        采样所在的轨不含人声 → reason no-voice，不读音素。任何一段没有可用音素 → ``blocked``（缺哪段 / 哪段改过），``head`` 为 None；
        两段的非停顿音素在采样范围内交叠 → ``conflict``；否则 ``head`` = 合成的结果（音素裁到采样范围，被裁掉一部分的非停顿音素标 clipped / ◐）。"""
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
        if not segs:
            return base | {"text": None, "textSource": None, "reason": "no-text", "units": []}
        if not units.voiced(asset):
            text = " ".join((t["text"] or "").replace("\n", " ") for t in segs)
            return base | {"text": text, "textSource": "segments", "reason": "no-voice", "units": []}
        ords = self.ordinals(asset["source_id"], [t["id"] for t in segs])
        src = (float(s["src_start"]), float(s["src_end"])) if s["src_start"] is not None else None
        views = [self._segment_view(t, s["asset_id"], ords.get(t["id"], 0), src, memo) for t in segs]
        text = " ".join(v["name"] for v in views)
        out = base | {"text": text, "textSource": "segments", "reason": None, "units": views}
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
            "text": text, "textSource": "segments", "window": [start, end], "result": merged,
            # ◐ 与列表状态一致：只读到某段的一部分（被采样范围裁掉一部分的非停顿音素另外逐个标 clipped）
            "units": [v["unitId"] for v in views], "partial": any(v["partial"] for v in views),
        }
        return out

    def sample_view(self, sample_id: str) -> dict[str, Any]:
        """舞台语音面板：采样读到的段（各自在这条轨上的可用分析、当前头与全部版本）、合成的结果、判定区间。"""
        s = self.conn.execute(f"SELECT {self._SAMPLE_COLS} FROM sample WHERE id=? AND candidate_state<>2", (sample_id,)).fetchone()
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
        segs = self.read_segments(asset["source_id"], a, b)
        ords = self.ordinals(asset["source_id"], [t["id"] for t in segs])
        base = units.base_of(asset)
        out = []
        for t in segs:
            uid = units.unit_id(t["id"], base)
            r = self.usable_run(uid, t)
            if r is None:
                continue
            phones = units.to_reader(loads(r["result"])["phones"], m)
            if not phones:
                continue
            out.append({
                "unitId": uid, "segmentId": t["id"], "ordinal": ords.get(t["id"], 0), "name": (t["text"] or "").replace("\n", " "),
                "runId": r["id"], "manual": bool(r["manual"]), "measuredOn": r["asset_id"], "boundaryFit": units.boundary_fit(r, t),
                "phones": [{"label": p["label"], "start": p["start"], "end": p["end"]} for p in phones],
            })
        return out

    def results(self, job_id: str) -> list[dict[str, Any]]:
        job = self.conn.execute("SELECT params FROM job WHERE id=?", (job_id,)).fetchone()
        if job is None:
            raise CoreError("job-not-found", id=job_id)
        params = loads(job["params"])
        names = {it["owner"]: (it.get("ownerType"), it["name"]) for it in params.get("items", []) + params.get("skipped", []) if it.get("owner")}
        rows = self.conn.execute(
            "SELECT j.idx, j.target, j.status, j.error FROM job_item j WHERE j.job_id=? ORDER BY j.status='skipped', j.idx", (job_id,)
        )
        out = []
        for r in rows:
            otype, pname = names.get(r["target"], (None, None))
            is_seg = units.is_unit(str(r["target"]))
            out.append({"idx": r["idx"], "unitId": r["target"] if is_seg else None, "sampleId": None, "name": pname, "status": r["status"],
                        "error": loads(r["error"]) if r["error"] else None, "deleted": False})
        return out

    def source_counts(self, source_id: str) -> dict[str, int]:
        """原片页「准备」里的语音分析一行：原片入口范围内（默认人声轨或原混音上、不在 OP/ED 里）的段数、有可用分析的段数，
        以及“读不了”的段数：最近一次分析就是按这段现在的文字做的、因为文字本身读不出音（例如只有“♪”）而失败——不改文字重跑也没用。"""
        blocked: list[dict[str, Any]] = []
        found = self._source_units([source_id], None, {}, blocked)
        done = unreadable = 0
        for u in found.values():
            seg = self._segment(u["segment"])
            if seg is None:
                continue
            if self.usable_run(u["unitId"], seg) is not None:
                done += 1
                continue
            runs = units.runs_for(self.conn, u["unitId"])
            last = runs[0] if runs else None
            if last is not None and last["status"] == "failed" and units.content_matches(last, seg):
                err = (loads(last["result"]) or {}).get("error") or {} if last["result"] else {}
                if (err.get("code"), (err.get("args") or {}).get("reason")) in UNREADABLE:
                    unreadable += 1
        return {"speech": len(found), "analyzed": done, "unreadable": unreadable}

    def analyzed_counts(self, source_id: str | None = None) -> dict[str, dict[str, int]]:
        """每个原片：语音性质采样数与“已分析”（读到的段都有可用分析，含 ◐）数。"""
        q = (
            f"SELECT a.source_id, COUNT(*), SUM(CASE WHEN {units.state_sql('s', 'a')} IN ('ok', 'manual', 'partial') THEN 1 ELSE 0 END)"
            " FROM sample s JOIN sound_asset a ON a.id=s.asset_id WHERE s.nature='speech' AND s.candidate_state<>2"
        )
        args: list[Any] = []
        if source_id:
            q += " AND a.source_id=?"
            args.append(source_id)
        q += " GROUP BY a.source_id"
        return {r[0]: {"speech": int(r[1]), "analyzed": int(r[2] or 0)} for r in self.conn.execute(q, args)}
