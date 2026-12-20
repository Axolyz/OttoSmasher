"""语音分析（规格 08 §8.1–§8.4、§8.8）：Core 侧——选范围、冻结输入、复用判断、提交任务、采纳结果、读取测量。

- 原片时钟上的音素组独立采用版本。台词可作测量输入，改删台词只影响复查状态。见 DECISIONS §4。
- 同一个音频流及其人声衍生轨共享标注。另一条音频流、回导及其衍生轨分别读取各自的组。
- 对可用标注以原测量目标核对指纹。分析语言、段文本、辞典、前端、模型、测量轨、容差或输入音频变了仍需重算。
- 在哪条轨上测：只在盖住整句、含人声的轨上（对齐要整句）。原片页 = 用户正在看的那条轨（没有就是默认人声轨或原混音）；
  段右键同原片页；采样库 = 默认人声轨，没有就是采样所在的轨（盖不住整句时沿加工链往上第一条盖得住的含人声的轨），再没有用原混音
  （回导来的采样只在它那条加工链里找，最后用回导成品）；结果表重跑 = 当前版本测量用的轨（它不在了用默认）。
  明确选的轨盖不住整句或不含人声 → 写原因不分析，不偷偷换轨。
- 目标 = 段区间映射到测量音轨，窗口 = 目标两侧各扩展对齐容差，只送这段的文本，不带邻句。
- 采纳（按顺序）：任务取消 → 不写；段已删或内容（文本、区间）在任务期间变了、其他输入变了 → 只进历史；
  当前版本是手修、已停用、与输入台词不一致或头已被更新 → 只进历史；否则成为新头。失败结果只进历史。采纳时换成原素材秒。
- 台词准备状态单独核对文字和发音范围，详见 DECISIONS §4。
- 读取测量没有副作用。
时钟：存的音素时间是原素材秒；读出来的（采样、原片页音素层）是读取方那条轨的局部秒；采样的 start/end 是资产局部秒；段、判定区间是原片秒。
"""

from __future__ import annotations

import hashlib
import json
import math
import shutil
import sqlite3
from collections.abc import Callable, Iterable
from pathlib import Path
from typing import Any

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

    # ------------------------------------------------------------ 台词输入与音素组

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
        """由台词发起测量时定位关联组；处理不了抛 speech-blocked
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
            "unitId": units.linked_id(self.conn, seg["id"], units.base_of(asset)), "segment": seg["id"], "asset": asset_id, "target": tgt,
            "name": text.replace("\n", " "), "txt": _txt(text), "seg": {"start": float(seg["start"]), "end": float(seg["end"]), "text": seg["text"]},
        }

    def default_track(self, base: str, source_id: str) -> str | None:
        """一个归属默认在哪条轨上测：原素材 → 分析音轨（默认人声轨，没有就是原混音）；回导成品 → 它自己。"""
        default = units.analysis_track(self.conn, source_id)
        if default and units.base_of(self._asset(default, None)) == base:
            return default
        row = self.conn.execute("SELECT id FROM sound_asset WHERE source_id=? AND content_id=? AND origin IN ('stream','reimport')",
                                (source_id, base)).fetchone()
        return row[0] if row else None

    def sample_track(self, own: dict[str, Any], seg: Any, memo: dict[str, Any] | None = None) -> str | None:
        """采样入口在哪条轨上测这句：默认人声轨（原素材那一份才有）；没有就沿采样所在的轨往上（只在同一归属里），
        第一条含人声、盖住整句的轨；再没有用默认（原混音 / 回导成品）。"""
        base = units.base_of(own)
        r = self.conn.execute("SELECT asset_id FROM default_track WHERE source_id=? AND role='vocal'", (own["source_id"],)).fetchone()
        if r and units.base_of(self._asset(r[0], memo)) == base:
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
        uid = units.normalize(self.conn, unit_id)
        group = self.conn.execute("SELECT * FROM phoneme_group WHERE id=?", (uid,)).fetchone()
        if group is None:
            if unit_id.startswith("seg:") and "@" in unit_id:
                sid, key = unit_id[4:].split("@", 1)
                seg = self._segment(sid)
                if seg is not None and not seg["deleted"]:
                    track = self.sample_track(self._asset(key, memo), seg, memo) if key != seg["source_id"] else self.default_track(key, key)
                    if track:
                        return self.segment_unit(seg, track, memo)
            raise CoreError("speech-blocked", reason="not-a-unit")
        run = self.conn.execute(
            "SELECT r.* FROM measure_run r LEFT JOIN measure_head h ON h.run_id=r.id WHERE r.owner_id=?"
            " AND r.owner_type=? AND r.kind=? ORDER BY (h.run_id IS NOT NULL) DESC,r.created_at DESC,r.rowid DESC LIMIT 1",
            (uid, OWNER, KIND)).fetchone()
        if not run:
            raise CoreError("speech-blocked", reason="not-a-unit")
        seg = self._segment(group["seed_segment_id"]) if group["seed_segment_id"] else None
        if seg is None or seg["deleted"]:
            return self._independent(uid, run["asset_id"], run["seg_start"], run["seg_end"], run["seg_text"], memo,
                                     origin=group["seed_segment_id"])
        try:
            return self.segment_unit(seg, run["asset_id"], memo)
        except CoreError:
            track = self.default_track(group["content_id"], group["source_id"])
            if track is None or track == run["asset_id"]:
                raise
            return self.segment_unit(seg, track, memo)

    def _independent(self, uid: str, asset_id: str, start: float, end: float, text: str,
                     memo: dict[str, Any], *, origin: str | None = None) -> dict[str, Any]:
        """已知文字的原片区间。复用整句选轨检查，但没有创建台词的副作用。"""
        asset = self._asset(asset_id, memo)
        spec = self.segment_unit({"id": uid, "source_id": asset["source_id"], "text": text, "start": start, "end": end}, asset_id, memo)
        return spec | {"unitId": uid, "segment": origin, "independent": True, "txt": spec["txt"] | {"source": "selection"}}

    def annotate(self, asset_id: str, start: float, end: float, text: str) -> dict[str, Any]:
        """选区以本轨秒给出。只生成独立组，不写文本层。"""
        memo: dict[str, Any] = {}
        asset = self._asset(asset_id, memo)
        if not 0 <= start < end <= asset["duration"] or end - start > SEGMENT_MAX:
            raise CoreError("speech-blocked", reason="out-of-track")
        m = Mapping.of(asset["mapping"])
        uid = "ph:" + new_id()
        u = self._independent(uid, asset_id, m.to_source(start), m.to_source(end), text.strip(), memo)
        ver = self._versions()
        item = self._build(OWNER, uid, u["name"], asset_id, *u["target"], u["txt"], ver, memo)
        item.update(segment=None, seg=u["seg"], independent=True, baseHead=None, baseVersion=0)
        return self._submit_items([item], [], ver)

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

    # ------------------------------------------------------------ 范围与计划（08 §8.4，每组带测量用的轨）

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

    def _ambiguous_links(self, it: dict[str, Any], owner: str, content: str) -> bool:
        if not it.get("segment"):
            return False
        if it.get("independent"):
            # 已删除原句的测量快照不能替拆合后的新句决定。
            return bool(units.linked_segments(self.conn, owner))
        return any(link["uid"] != owner for link in units.active_links(self.conn, it["segment"], content))

    def _matching_candidate(self, it: dict[str, Any], head: sqlite3.Row | None, content: str) -> bool:
        """仅复用完全相同的成功测量。可自动更新的模型版本不能因旧历史而永远停在错误版本。"""
        if head and not head["manual"] and head["enabled"] and not self._ambiguous_links(it, it["owner"], content):
            return False
        return self.conn.execute(
            "SELECT 1 FROM measure_run WHERE owner_type=? AND owner_id=? AND kind=? AND status='ok' AND manual=0"
            " AND json_extract(inputs,'$.fingerprint')=? LIMIT 1",
            (OWNER, it["owner"], KIND, it["fingerprint"])).fetchone() is not None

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
                if judge and not segs:
                    groups = units.current(self.conn, units.base_of(own), *judge)
                    for group in groups:
                        try:
                            specs[group["uid"]] = self.unit_by_id(group["uid"], memo)
                        except CoreError as e:
                            blocked.append({"id": s["id"], "name": s["name"], "reason": e.args_.get("reason") or e.code})
                    if groups:
                        continue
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
            it |= {"segment": u["segment"], "seg": u["seg"], "independent": u.get("independent", False)}
            asset = self._asset(u["asset"], memo)
            if asset["origin"] == "stream" or not asset["roles"]:
                mix += 1
            head = self._head_row(u["unitId"])
            it["baseHead"] = head["run_id"] if head else None
            it["baseVersion"] = head["version"] if head else self._removed_version(u["unitId"])
            use = units.usable_run(self.conn, u["unitId"], u["seg"])
            is_fresh = use is not None and _fresh(use, it, ver)
            if not is_fresh and self._matching_candidate(it, head, units.base_of(asset)):
                it["candidate"] = True
                is_fresh = True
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
            "candidates": sum(bool(it.get("candidate")) for it in p["fresh"]),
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
        params["skipped"] = [{"owner": it["owner"], "ownerType": it["ownerType"], "name": it["name"], "candidate": it.get("candidate", False)} for it in fresh]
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
        group = self.conn.execute("SELECT * FROM phoneme_group WHERE id=?", (owner,)).fetchone()
        if not group:
            raise CoreError("speech-edit-invalid", reason="no-analysis")
        return head, run, group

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
        """编辑这句的音素时间 → 新的人工版本并成为当前头（之后的自动重跑不覆盖它）。只能改时间：行数、标签、顺序不变；
        前一个结束 ≤ 本个开始 < 本个结束 ≤ 窗口终点（不重叠，允许空隙；句中停顿可以零长度）。版本变了要求重新载入；已暂停的组需先恢复。
        时间是 ``asset_id`` 这条轨（读取方，默认 = 测量用的轨）的局部秒，只含这条轨盖得住的那几个音素；
        被这条轨的边界裁掉的端点没改就保持原值（所有者 2026-10-12：从拉平成品上也能改）。"""
        owner = units.normalize(self.conn, owner)
        head, run, group = self._head_full(owner)
        if int(head["version"]) != int(version):
            raise CoreError("speech-edit-conflict", expected=int(version), actual=int(head["version"]))
        if not group["enabled"]:
            raise CoreError("speech-edit-invalid", reason="no-analysis")
        if text is not None:
            phones = self.parse_times(text)
        res = loads(run["result"])
        inputs = loads(run["inputs"])
        profile = lang.get((inputs.get("versions") or {}).get("language", lang.JAPANESE))
        old = res["phones"]
        reader = assets_mod.get(self.conn, asset_id or run["asset_id"])
        if units.base_of(reader) != group["content_id"]:
            raise CoreError("speech-edit-invalid", reason="other-source")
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
                 run["seg_start"], run["seg_end"], run["seg_text"]),
            )
            updated = self.conn.execute(
                "UPDATE measure_head SET run_id=?, version=version+1 WHERE owner_type=? AND owner_id=? AND kind=? AND version=?",
                (rid, OWNER, owner, KIND, version))
            if updated.rowcount != 1:
                raise CoreError("speech-edit-conflict", expected=version, actual=self._head_row(owner)["version"])
        self._changed([owner])
        return {"runId": rid, "version": int(head["version"]) + 1}

    def _removed_version(self, owner: str) -> int:
        row = self.conn.execute("SELECT removed_version FROM phoneme_group WHERE id=?", (owner,)).fetchone()
        return row[0] if row else 0

    def _overlap(self, owner: str, content: str, res: dict[str, Any], *, detached_only: bool = False) -> dict[str, Any] | None:
        """只比较不同组，沿用采样合并的非停顿音素冲突规则，时间为原片秒。"""
        span = units.span_of(res)
        if not span:
            return None
        for other in units.current(self.conn, content, *span):
            if other["uid"] == owner:
                continue
            if detached_only and (not other["segment_id"] or units.linked_segments(self.conn, other["uid"])):
                continue
            pair = [{"unitId": owner, "result": res}, {"unitId": other["uid"], "result": loads(other["result"])}]
            conflict = units.merge(pair, *span).get("conflict")
            if conflict:
                return {"unitId": other["uid"], "start": conflict["start"], "end": conflict["end"]}
        return None

    def switch_head(self, owner: str, run_id: str, version: int, *, check_conflict: bool = False) -> dict[str, Any]:
        """显式采用本组的一个成功版本。可恢复暂停使用的组。"""
        owner = units.normalize(self.conn, owner)
        with transaction(self.conn):
            head = self._head_row(owner)
            actual = head["version"] if head else self._removed_version(owner)
            if actual != version:
                raise CoreError("speech-edit-conflict", expected=version, actual=actual)
            run = self.conn.execute(
                "SELECT g.content_id,r.result FROM measure_run r JOIN phoneme_group g ON g.id=r.owner_id"
                " JOIN sound_asset a ON a.id=r.asset_id AND a.content_id=g.content_id"
                " WHERE r.id=? AND r.owner_id=? AND r.owner_type=? AND r.kind=? AND r.status='ok'",
                (run_id, owner, OWNER, KIND)).fetchone()
            if not run:
                raise CoreError("speech-edit-invalid", reason="not-a-version")
            if check_conflict:
                conflict = self._overlap(owner, run["content_id"], loads(run["result"]))
                if conflict:
                    raise CoreError("speech-group-overlap", **conflict)
            self._set_head(owner, run_id, head)
        self._changed([owner])
        return {"runId": run_id, "version": version + 1}

    def archive(self, owner: str, version: int) -> dict[str, Any]:
        """暂停采用，无损保留所有版本。用 switchHead 恢复。"""
        owner = units.normalize(self.conn, owner)
        with transaction(self.conn):
            head, run, _ = self._head_full(owner)
            if head["version"] != version:
                raise CoreError("speech-edit-conflict", expected=version, actual=head["version"])
            self.conn.execute("UPDATE phoneme_group SET enabled=0 WHERE id=?", (owner,))
            self.conn.execute("UPDATE measure_head SET version=version+1 WHERE owner_type=? AND owner_id=? AND kind=?", (OWNER, owner, KIND))
        self._changed([owner])
        return {"runId": run["id"], "version": version + 1}

    def samples_reading(self, owners: Iterable[str]) -> set[str]:
        """通知新旧发音范围的并集，包括撤回采用时原来的读取方。"""
        out: set[str] = set()
        for uid in owners:
            out.update(r[0] for r in self.conn.execute(
                "SELECT DISTINCT s.id FROM phoneme_group g JOIN measure_run r ON r.owner_id=g.id AND r.kind='alignment'"
                " JOIN sound_asset a ON a.content_id=g.content_id JOIN sample s ON s.asset_id=a.id"
                " WHERE g.id=? AND s.src_start<coalesce(r.span_end,r.seg_end) AND s.src_end>coalesce(r.span_start,r.seg_start)",
                (uid,)))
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
            "SELECT h.run_id, h.version, g.enabled, r.status, r.manual, r.inputs, r.seg_start, r.seg_end, r.seg_text, r.span_start, r.span_end"
            " FROM measure_head h JOIN measure_run r ON r.id=h.run_id JOIN phoneme_group g ON g.id=h.owner_id"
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
        candidates = 0
        ts = now_iso()
        with transaction(self.conn):
            for r in rows:
                it = items.get(r["idx"])
                if it is None or it.get("ownerType") != OWNER or not units.is_unit(str(it.get("owner", ""))):
                    continue  # 旧格式（归属采样 / 字幕行 / 手输单元）的任务：不再登记
                owner = it["owner"]
                if self.conn.execute("SELECT 1 FROM sound_asset WHERE id=?", (it["asset"],)).fetchone() is None:
                    continue  # 资产在任务期间被删了：不登记
                asset = self._asset(it["asset"], memo)
                if owner.startswith("seg:") and it.get("segment"):
                    # 升级前排队的任务仍可能使用旧键。按实测音轨找到正确分支。
                    owner = units.linked_id(self.conn, it["segment"], units.base_of(asset))
                units.register(self.conn, owner, asset, it.get("segment"))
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
                head = self._head_row(owner)
                reason = self._candidate_reason(it, owner, asset, head, res, ver_now, memo)
                if reason is None:
                    self._set_head(owner, rid, head)
                else:
                    candidates += 1
                # 逐条引用从临时文件换成入库版本，保留任务结束时的决定，之后切版不改写。
                ref = {"runId": rid, "candidateReason": reason}
                self.conn.execute("UPDATE job_item SET result_ref=? WHERE job_id=? AND idx=?", (dumps(ref), job["id"], r["idx"]))
        if candidates:
            result.setdefault("warnings", []).append({"code": "speech-candidates", "args": {"n": candidates}})
        with transaction(self.conn):
            self._adopt_f0(job["id"], result.get("f0") or [], ts)
        record_probes(self.conn, result.get("probes") or [])
        # 成功后清理私有中间文件（逐条结果已进库）；失败的任务不会走到这里，证据保留
        shutil.rmtree(self.jobs.jobs_dir / job["id"] / "cache", ignore_errors=True)
        if touched:
            self._changed(dict.fromkeys(touched))

    def _candidate_reason(self, it: dict[str, Any], owner: str, asset: dict[str, Any], head: sqlite3.Row | None,
                          res: dict[str, Any], versions: dict[str, Any], memo: dict[str, Any]) -> str | None:
        seg = it.get("seg") or {}
        cur = (seg | {"deleted": False, "id": owner, "source_id": asset["source_id"]}) if it.get("independent") else self._segment(it["segment"])
        if cur is None or cur["deleted"] or not units.content_matches({"seg_start": seg.get("start"), "seg_end": seg.get("end"), "seg_text": seg.get("text")}, cur):
            return "changed"
        if self._ambiguous_links(it, owner, units.base_of(asset)):
            return "linked"
        if head is None:
            if it.get("baseHead") or self._removed_version(owner) != it.get("baseVersion", 0):
                return "changed"
            if it.get("segment") and self._overlap(owner, units.base_of(asset), res, detached_only=True):
                return "detached"
        else:
            if head["run_id"] != it.get("baseHead") or head["version"] != it.get("baseVersion", head["version"]):
                return "changed"
            if not head["enabled"]:
                return "archived"
            if head["manual"]:
                return "protected"
        # 只核对本次提交以来的输入变化。旧模型版本可以来自改字或改轴之前。
        try:
            now = self.segment_unit(cur, it["asset"], memo)
            current = self._build(OWNER, owner, now["name"], now["asset"], *now["target"], now["txt"], versions, memo)
        except CoreError:
            return "changed"
        return None if current["fingerprint"] == it["fingerprint"] else "changed"

    def _set_head(self, owner: str, run_id: str, head: sqlite3.Row | None) -> None:
        self.conn.execute("UPDATE phoneme_group SET enabled=1 WHERE id=?", (owner,))
        if head is None:
            self.conn.execute("INSERT INTO measure_head(owner_type, owner_id, kind, run_id, version) VALUES (?, ?, ?, ?, ?)", (OWNER, owner, KIND, run_id, self._removed_version(owner) + 1))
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

    def results(self, job_id: str) -> list[dict[str, Any]]:
        job = self.conn.execute("SELECT params FROM job WHERE id=?", (job_id,)).fetchone()
        if job is None:
            raise CoreError("job-not-found", id=job_id)
        params = loads(job["params"])
        candidates = {it["owner"] for it in params.get("skipped", []) if it.get("candidate")}
        names = {it["owner"]: (it.get("ownerType"), it["name"]) for it in params.get("items", []) + params.get("skipped", []) if it.get("owner")}
        rows = self.conn.execute(
            "SELECT j.idx, j.target, j.status, j.error, j.result_ref FROM job_item j WHERE j.job_id=? ORDER BY j.status='skipped', j.idx", (job_id,)
        )
        out = []
        for r in rows:
            otype, pname = names.get(r["target"], (None, None))
            is_seg = units.is_unit(str(r["target"]))
            ref = loads(r["result_ref"]) if (r["result_ref"] or "").startswith("{") else {}
            if r["status"] == "skipped" and r["target"] in candidates:
                ref = {"candidateReason": "existing"}
            out.append({"idx": r["idx"], "unitId": r["target"] if is_seg else None, "sampleId": None, "name": pname, "status": r["status"],
                        "error": loads(r["error"]) if r["error"] else None, "deleted": False, **ref})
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
        """每个原片：语音性质采样数与“已分析”（有相交的采用标注，含 ◐）数。"""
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
