"""节奏与卡拍（规格 09 §9.2–§9.5、03 §3.3「节奏与卡拍」）：Core 侧——逐采样参数、节奏分析视图、方案按需计算、试听渲染、全局 BPM。

- 分析 = 采样读到的音素（属于原素材时间线，换到采样绑定的声音上；所有者 2026-10-12）+ 采样范围内的音频能量（停顿）。
  F0 等逐音属性在构造视图或索引时另读，不跑模型，不进入节奏缓存。节奏结果按“采样 + 范围 + 分析版本 + 参数 + 惩罚度 + 文件快照 + 算法版本”在内存里缓存，任一项变了就重算（方案身份，09 §9.5.3）。
- 量化只有「原节奏 · 无 mora」（加人工占格）；纯 mora 只作舞台上的临时试听与临时导出（所有者 2026-10-08，``mora=True`` 时临时使用，不保存）。
- 方案在需要时自动计算（不要求先打开节奏面板）：近快 / 近慢 / 倍快；全局 BPM 为空 = 原速卡拍。
- 试听渲染是普通命令（几秒的采样即时完成），结果放可清理缓存 ``Data/Cache/rhythm/<键>.wav``，按键复用。
- 单音（调谐/非调谐）没有卡拍（所有者 2026-10-06）。
时钟：音素、音块、停顿、切口都是资产局部秒；映射的目标时间是卡拍输出的秒。
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
from collections import OrderedDict
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np

from ..algo import rhythm as rh
from ..algo import stretch as st
from ..domain.mapping import Mapping
from ..media import decode as dec
from ..media import stretch as render_mod
from ..media import wavfile
from ..models import fcpe
from ..store.workspace import Workspace
from . import assets as assets_mod
from . import settings as settings_mod
from .clock import new_id, now_iso
from .json_codec import loads
from .errors import CoreError

PLANS = ("near_fast", "near_slow", "double")
SOUNDS = ("voice", "voice+click", "click")
VERSIONS = ("original", "stretched")
SINGLE_SOUNDS = ("pitched", "unpitched")
CACHE_MAX = 64
_KEY_RE = re.compile(r"^[0-9a-f]{40}$")


def _sha(obj: Any) -> str:
    return hashlib.sha256(json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(",", ":"), default=str).encode("utf-8")).hexdigest()


@dataclass(frozen=True, kw_only=True)
class ManualEdits:
    applied: bool
    stale: bool
    ignored: list[str]
    cells: dict[int, int]


@dataclass(frozen=True, kw_only=True)
class AlignedPhones:
    run: str
    units: list[str]
    partial: bool  # 有被采样范围裁掉一部分的非停顿音素
    phones: list[rh.Phone]
    phone_units: list[str | None]  # 每个音素来自哪一段，供检索取角色
    morae: list[str]


@dataclass(kw_only=True)
class Analysis:
    nature: str
    version: int
    asset_id: str
    window: tuple[float, float]
    sr: int
    identity: str
    alignment: AlignedPhones
    params: dict[str, Any]
    manual: ManualEdits
    blocks: list[rh.Block]
    pauses: list[rh.Pause]
    seg: list[int]
    cuts: list[rh.Cut]
    segments: list[rh.Segment]
    dur: rh.Durations
    raw: rh.Quantized
    mora_cells: list[int | None]
    penalty: float


@dataclass(frozen=True)
class SoundPlan:
    """Resolved rhythm, before output. Window uses asset seconds, cut uses output frames."""
    analysis: Analysis
    window: tuple[float, float]
    cells: tuple[int, ...]
    scheme: st.Scheme
    name: str
    cut: tuple[int, int]

    def identity(self) -> list[Any]:
        s = self.scheme
        # Positions matter: moving a pause changes the next onset even for the same total.
        key = ["plan-2", self.analysis.identity, self.window, self.cells, self.name, s.density, s.bpm,
                tuple(s.beats.rest_cells), self.cut, render_mod.RENDER_VERSION]
        if self.name == "target":
            key.append(tuple(s.beats.onsets))
        return key

    def render_key(self, sound: str) -> str:
        return hashlib.sha1(json.dumps([self.identity(), sound]).encode()).hexdigest()

    def knots(self) -> list[tuple[float, int]]:
        m = self.scheme.map
        a, b = self.cut
        out = [(m.to_source(a), a)]
        for src, t in [*((src, t) for src, t in m.knots if a < t < b), (m.to_source(b), b)]:
            if src > out[-1][0] + 1e-9 and t > out[-1][1]:
                out.append((src, t))
        return out

    def inner(self) -> Mapping:
        m = self.scheme.map
        a, _ = self.cut
        knots = self.knots()
        return Mapping.of([[(t - a) / m.sr, self.window[0] + src / m.sr] for src, t in knots])


@dataclass(frozen=True)
class Audition:
    """Public result plus the exact asset-local window and plan used to produce it."""
    result: dict[str, Any]
    asset_id: str
    sample_id: str | None
    window: tuple[float, float]
    plan: SoundPlan | None


class RhythmService:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, speech: Any, edits: Any, emit: Callable[[str, Any], None] | None = None) -> None:
        self.conn = conn
        self.ws = ws
        self.speech = speech
        self.edits = edits
        self.emit = emit
        self._cache: OrderedDict[str, Analysis] = OrderedDict()
        self._preloaded: tuple[tuple[str, str, int], int, int, np.ndarray] | None = None
        self.render_dir = ws.data / "Cache" / "rhythm"

    # ------------------------------------------------------------ 全局 BPM（03 §3.1）

    @staticmethod
    def click() -> dict[str, Any]:
        return {"sampleRate": 48000, "samples": render_mod.click(48000).tolist()}

    def bpm(self) -> float | None:
        return settings_mod.values(self.conn)["rhythm.bpm"]

    def set_bpm(self, bpm: float | None) -> dict[str, Any]:
        """工作参数，不进撤销；所有窗口同步（事件 rhythm.bpm）、重启保留。"""
        value = st.check_bpm(None if bpm is None else float(bpm))
        self.conn.execute(
            "INSERT INTO setting(key, value, version, updated_at) VALUES ('rhythm.bpm', ?, 1, ?)"
            " ON CONFLICT(key) DO UPDATE SET value=excluded.value, version=version+1, updated_at=excluded.updated_at",
            (json.dumps(value), now_iso()),
        )
        if self.emit:
            self.emit("rhythm.bpm", {"bpm": value})
        return {"bpm": value}

    # ------------------------------------------------------------ 分析

    _COLS = 'id, asset_id, start, "end", name, nature, version, rhythm'

    def _row(self, sample_id: str) -> sqlite3.Row:
        r = self.conn.execute(f"SELECT {self._COLS} FROM active_sample WHERE id=?", (sample_id,)).fetchone()
        if r is None:
            raise CoreError("sample-not-found", id=sample_id)
        return r

    @staticmethod
    def params_of(row: sqlite3.Row) -> dict[str, Any]:
        return rh.validate_params(loads(row["rhythm"]) if row["rhythm"] else {})

    def _penalty(self) -> float:
        return float(settings_mod.values(self.conn)["analysis.penalty"])

    def read_audio(self, asset_id: str, start: float, end: float) -> tuple[np.ndarray, int, dict[str, Any]]:
        """采样范围的音频 [帧, 声道]（帧 0 = start）与文件快照；文件缺失或被改动 → 明确报错（不换别的轨）。
        ``preload`` 解码过的一段（同一资产、同一存储）覆盖这段时直接切片：区间解码与整段解码逐样本相同（media/decode），结果不变。"""
        asset = assets_mod.get(self.conn, asset_id)
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        assets_mod.check_media(media)
        sr = ref.sample_rate
        a, b = round(win.to_file(start) * sr), round(win.to_file(end) * sr)
        pre = self._preloaded
        if pre is not None and pre[0] == (asset_id, ref.path, ref.ordinal) and pre[1] <= a and b <= pre[2]:
            return pre[3][a - pre[1] : b - pre[1]], sr, media
        pcm = dec.decode_frames(ref, a, b, cache=self.ws.data / "Cache")
        return pcm, sr, media

    def preload(self, asset_id: str, start: float, end: float) -> None:
        """批量处理同一资产上相邻的一批采样前，把它们覆盖的整段解码一次（准备检索索引用，阶段 7 提速）。"""
        asset = assets_mod.get(self.conn, asset_id)
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        assets_mod.check_media(media)
        sr = ref.sample_rate
        a, b = round(win.to_file(start) * sr), round(win.to_file(end) * sr)
        self._preloaded = ((asset_id, ref.path, ref.ordinal), a, b, dec.decode_frames(ref, a, b, cache=self.ws.data / "Cache"))

    def unload(self) -> None:
        self._preloaded = None

    def _snapshot(self, asset_id: str, start: float, end: float) -> tuple[Any, int, int]:
        asset = assets_mod.get(self.conn, asset_id)
        ref, _win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        assets_mod.check_media(media)
        return media["snapshot"], ref.sample_rate, ref.channels

    def analysis(self, sample_id: str, *, penalty: float | None = None) -> Analysis:
        row = self._row(sample_id)
        start, end = float(row["start"]), float(row["end"])
        view = self.speech.sample_view(sample_id)
        head = view["head"]
        if view.get("blocked"):
            raise CoreError(view["blocked"]["code"], **view["blocked"]["args"])
        if head is None or head["status"] != "ok" or not head.get("result"):
            raise CoreError("rhythm-no-analysis", id=sample_id)
        params = self.params_of(row)
        if penalty is None:
            penalty = self._penalty()
        snap, sr, channels = self._snapshot(row["asset_id"], start, end)
        identity = _sha([
            sample_id, row["asset_id"], start, end, head["runId"], head["version"], head.get("units"), params, penalty, snap,
            rh.ALGO_VERSION, st.ALGO_VERSION,
        ])
        hit = self._cache.get(identity)
        if hit is not None:
            self._cache.move_to_end(identity)
            hit.version, hit.nature = int(row["version"]), row["nature"]
            return hit
        res = head["result"]
        phones: list[rh.Phone] = []
        phone_units: list[str | None] = []
        head_units = list(head.get("units") or [])
        for p in res["phones"]:
            if p["end"] <= start or p["start"] >= end:
                continue
            k = p.get("seg")
            phone_units.append(head_units[k] if isinstance(k, int) and 0 <= k < len(head_units) else (head_units[0] if len(head_units) == 1 else None))
            eff = p.get("eff")
            if eff:
                ea, eb = max(float(eff[0]), start), min(float(eff[1]), end)
                eff = (ea, eb) if eb > ea else None
            phones.append(rh.Phone(p["label"], max(float(p["start"]), start), min(float(p["end"]), end), p.get("mora"), p.get("strength"), eff))
        manual = params["manual"]
        has_manual = bool(manual["splits"] or manual["cells"] or manual["cuts"] or manual["merges"])
        applied = has_manual and manual["run"] == head["runId"]
        stale = has_manual and not applied
        ignored: list[str] = []
        blocks = rh.group_blocks(phones, [k for k in manual["splits"] if 0 < k < len(phones)] if applied else ())
        if applied:
            ignored += [f"split:{k}" for k in manual["splits"] if not 0 < k < len(phones)]
        if not blocks:
            raise CoreError("rhythm-no-blocks")
        window = (start, end)
        pcm, sr, _media = self.read_audio(row["asset_id"], start, end)
        mono = pcm.mean(axis=1) if pcm.ndim == 2 else pcm
        pauses = rh.detect_pauses(mono, sr, start, phones, params["sensitivity"])
        seg = rh.pause_segments(blocks, pauses)
        n = len(blocks)
        m_cuts = [k for k in manual["cuts"] if 0 < k < n] if applied else []
        m_merges = [k for k in manual["merges"] if 0 < k < n] if applied else []
        m_cells = {int(k): v for k, v in manual["cells"].items() if int(k) < n} if applied else {}
        if applied:
            ignored += [f"cut:{k}" for k in manual["cuts"] if not 0 < k < n] + [f"merge:{k}" for k in manual["merges"] if not 0 < k < n]
            ignored += [f"cells:{k}" for k in manual["cells"] if int(k) >= n]
        cuts = rh.find_cuts(blocks, pauses, phones, params["segmentThreshold"], m_cuts, m_merges)
        segs = rh.segments(blocks, cuts, window)
        dur = rh.durations(blocks, pauses, window)
        raw = rh.quantize_raw(dur, seg, m_cells, penalty)
        mc = rh.mora_cells(phones, blocks, rh.mora_span(phones, window, strict=False))
        alignment = AlignedPhones(
            run=head["runId"], units=head_units, partial=bool(head.get("partial")),
            phones=phones, phone_units=phone_units, morae=list(res.get("morae") or []),
        )
        an = Analysis(
            nature=row["nature"], version=int(row["version"]), asset_id=row["asset_id"],
            window=window, sr=sr, identity=identity, alignment=alignment, params=params,
            manual=ManualEdits(applied=applied, stale=stale, ignored=ignored, cells=m_cells),
            blocks=blocks, pauses=pauses, seg=seg, cuts=cuts, segments=segs, dur=dur,
            raw=raw, mora_cells=mc, penalty=penalty,
        )
        self._cache[identity] = an
        while len(self._cache) > CACHE_MAX:
            self._cache.popitem(last=False)
        return an

    def block_measurements(self, an: Analysis) -> tuple[list[dict[str, Any]], np.ndarray, np.ndarray, np.ndarray]:
        """Read current measurements separately from cached timing and render identity."""
        asset_id, (start, end) = an.asset_id, an.window
        try:
            i0, frames, have = self.speech.f0_frames(asset_id, start, end)
        except CoreError:
            frames, have, i0 = np.zeros((0, 3)), np.zeros(0, dtype=bool), 0
        times = ((i0 + np.arange(len(frames))) * fcpe.HOP + fcpe.HOP / 2) / fcpe.SR
        frames = np.asarray(frames, dtype=np.float64)
        have = np.asarray(have, dtype=bool)
        attrs = rh.block_attributes(an.blocks, an.alignment.phones, an.seg, times, frames, have)
        return attrs, times, frames[:, 2], have

    # ------------------------------------------------------------ 方案

    def cells_for(self, an: Analysis, mora: bool = False, long_vowel: bool = False) -> list[int]:
        """量化结果：原节奏（加人工占格）；``mora=True`` = 临时用纯 mora（加人工占格，可选长音补格），缺 mora 报错。"""
        if not mora:
            assert an.raw.cells is not None
            return list(an.raw.cells)
        q = rh.quantize_mora(an.dur, an.blocks, an.alignment.phones, an.pauses, an.mora_cells, an.manual.cells, long_vowel)
        if q.cells is None:
            raise CoreError("rhythm-mora-unavailable", blocks=[i + 1 for i in q.missing])
        return q.cells

    def plan_of(self, an: Analysis, cells: list[int]) -> st.Plan:
        return st.Plan(an.blocks, an.dur, cells, an.pauses, [c for c in an.cuts if not c.merged], an.window, an.sr)

    def schemes(self, an: Analysis, cells: list[int], bpm: float | None) -> dict[str, st.Scheme]:
        return st.candidates(self.plan_of(an, cells), bpm)

    def _require_speech(self, an: Analysis) -> None:
        if an.nature in SINGLE_SOUNDS:
            raise CoreError("rhythm-not-for-single-sound", nature=an.nature)

    # ------------------------------------------------------------ 视图（舞台「节奏与卡拍」面板）

    def view(self, sample_id: str, mora: bool = False, long_vowel: bool = False) -> dict[str, Any]:
        row = self._row(sample_id)
        bpm = self.bpm()
        try:
            an = self.analysis(sample_id)
        except CoreError as e:
            if e.code in ("rhythm-no-analysis", "rhythm-no-blocks", "rhythm-units-conflict", "rhythm-segments-missing", "rhythm-segment-stale"):
                return {"sampleId": sample_id, "status": "none", "reason": e.to_wire(), "bpm": bpm, "version": int(row["version"])}
            raise
        out: dict[str, Any] = {
            "sampleId": sample_id, "status": "ok", "reason": None, "bpm": bpm, "version": an.version, "run": an.alignment.run,
            "units": an.alignment.units, "partial": an.alignment.partial, "window": list(an.window),
            "params": {"sensitivity": an.params["sensitivity"], "segmentThreshold": an.params["segmentThreshold"]},
            "manual": {**an.params["manual"], "applied": an.manual.applied, "stale": an.manual.stale, "ignored": an.manual.ignored},
            "penalty": an.penalty,
            "phones": [{"label": p.label, "start": p.start, "end": p.end} for p in an.alignment.phones],
            "pauses": [[p.start, p.end] for p in an.pauses],
            "cuts": [{"k": c.k, "kind": c.kind, "at": c.left_end, "rightStart": c.right_start, "merged": c.merged} for c in an.cuts],
            "segments": [[s.start, s.end] for s in an.segments],
            "tick": an.raw.tick, "alternatives": an.raw.alternatives,
            "mora": {"cells": an.mora_cells, "available": all(c is not None for c in an.mora_cells)},
        }
        try:
            cells = self.cells_for(an, mora, long_vowel)
            out["cells"] = cells
            out["route"] = "mora" if mora else "raw"
        except CoreError as e:
            out["cells"] = list(an.raw.cells or [])
            out["route"] = "raw"
            out["routeError"] = e.to_wire()
            cells = out["cells"]
        attrs, _, _, _ = self.block_measurements(an)
        out["blocks"] = [
            {
                "onset": b.onset, "end": b.end, "vowel": b.vowel, "text": self._block_text(an, i), "strength": b.strength, "pauseSegment": an.seg[i],
                "cells": cells[i], "manual": i in an.manual.cells, "duration": an.dur.dur[i], "rest": an.dur.rest[i],
                "firstPhone": b.members[0], **attrs[i],
            }
            for i, b in enumerate(an.blocks)
        ]
        schemes: dict[str, Any] = {}
        try:
            for k, s in self.schemes(an, cells, bpm).items():
                schemes[k] = self._scheme_wire(an, s)
            out["schemeError"] = None
        except CoreError as e:
            out["schemeError"] = e.to_wire()
        out["schemes"] = schemes
        for i, b in enumerate(out["blocks"]):
            b["restCells"] = schemes["near_fast"]["restCells"][i] if schemes else None
        return out

    def _block_text(self, an: Analysis, i: int) -> str:
        """块的读音（显示用）：本块首 mora 到下一块首 mora 之前的假名；缺 mora 时用首元音。"""
        ms = [an.alignment.phones[k].mora for k in an.blocks[i].members if an.alignment.phones[k].mora is not None]
        if not ms or not an.alignment.morae:
            return an.blocks[i].vowel or "N"
        a = min(ms)
        nxt = None
        if i + 1 < len(an.blocks):
            n2 = [an.alignment.phones[k].mora for k in an.blocks[i + 1].members if an.alignment.phones[k].mora is not None]
            nxt = min(n2) if n2 else None
        b = nxt if nxt is not None and nxt > a else max(ms) + 1
        return "".join(an.alignment.morae[a:b])

    @staticmethod
    def _scheme_wire(an: Analysis, s: st.Scheme) -> dict[str, Any]:
        m = s.map
        return {
            "density": s.density, "bpm": s.bpm, "speed": s.speed, "ratio": s.ratio, "restCells": s.beats.rest_cells,
            "sourceSeconds": m.src_frames / m.sr, "outSeconds": m.out_frames / m.sr,
            "points": [{"src": round(c.src, 6), "tgt": round(f / m.sr, 6), "beat": c.beat, "kind": c.kind} for c, f in zip(m.cps, m.onsets)],
        }

    # ------------------------------------------------------------ 逐采样参数（经编辑通道，可撤销）

    def set_params(self, sample_id: str, version: int, patch: dict[str, Any]) -> dict[str, Any]:
        """改「分组与停顿」与人工占格。人工项绑定当前分析版本；人工项属于旧版本时先「重新套用」或「清除」，否则拒绝。
        拆点变了音块就变了：同时清掉人工占格与手动切分/合并（序号已经对不上）。"""
        row = self._row(sample_id)
        cur = self.params_of(row)
        new = json.loads(json.dumps(cur))
        man = new["manual"]
        head = self.speech.sample_view(sample_id)["head"]
        run = head["runId"] if head and head["status"] == "ok" else None
        for k in ("sensitivity", "segmentThreshold"):
            if k in patch and patch[k] is not None:
                new[k] = patch[k]
        if patch.get("clearManual"):
            new["manual"] = rh.empty_manual()
        elif patch.get("reapply"):
            if run is None:
                raise CoreError("rhythm-no-analysis", id=sample_id)
            man["run"] = run
        touches = [k for k in ("splits", "cells", "cuts", "merges", "moraToCells") if k in patch and patch[k] is not None]
        if touches:
            if run is None:
                raise CoreError("rhythm-no-analysis", id=sample_id)
            has_old = bool(man["splits"] or man["cells"] or man["cuts"] or man["merges"])
            if has_old and man["run"] != run:
                raise CoreError("rhythm-manual-stale")
            man["run"] = run
            if "splits" in patch and patch["splits"] is not None:
                if sorted(set(patch["splits"])) != man["splits"]:
                    man["cells"], man["cuts"], man["merges"] = {}, [], []
                man["splits"] = patch["splits"]
            if "cuts" in patch and patch["cuts"] is not None:
                man["cuts"] = patch["cuts"]
            if "merges" in patch and patch["merges"] is not None:
                man["merges"] = patch["merges"]
            if "cells" in patch and patch["cells"] is not None:
                cells = {str(k): v for k, v in patch["cells"].items() if v is not None}
                man["cells"] = cells
            if patch.get("moraToCells") is not None:
                an = self.analysis(sample_id)
                cells_list = self.cells_for(an, mora=True, long_vowel=bool(patch["moraToCells"].get("longVowel")))
                man["cells"] = {str(i): n for i, n in enumerate(cells_list)}
        validated = rh.validate_params(new)
        out = self.edits.apply({
            "label": {"code": "rhythm-params", "args": {"name": row["name"]}},
            "ops": [{"entity": "sample", "id": sample_id, "version": version, "fields": {"rhythm": validated}}],
        })
        return {"editId": out["edit_id"]}

    # ------------------------------------------------------------ 试听渲染

    def sound_plan(self, sample_id: str, plan: str, mora: bool, long_vowel: bool) -> SoundPlan:
        an = self.analysis(sample_id)
        self._require_speech(an)
        cells = self.cells_for(an, mora, long_vowel)
        scheme = self.schemes(an, cells, self.bpm())[plan]
        return SoundPlan(an, an.window, tuple(cells), scheme, plan, (0, scheme.map.out_frames))

    def render(self, sample_id: str, version: str, sound: str, plan: str = "near_fast", mora: bool = False, long_vowel: bool = False) -> Audition:
        if version not in VERSIONS:
            raise CoreError("rhythm-param-invalid", field="version", min=None, max=None)
        if sound not in SOUNDS:
            raise CoreError("rhythm-param-invalid", field="sound", min=None, max=None)
        if plan not in PLANS:
            raise CoreError("rhythm-param-invalid", field="plan", min=None, max=None)
        bpm = self.bpm()
        resolved = None
        if version == "stretched":
            resolved = self.sound_plan(sample_id, plan, mora, long_vowel)
            an, s = resolved.analysis, resolved.scheme
            key, path = self.render_plan(resolved, sound)
        else:
            an = self.analysis(sample_id)
            self._require_speech(an)
            s = None
            self.cells_for(an, mora, long_vowel)
            key, path = self.render_original(an.asset_id, an.window, sound, an)
        frames = wavfile.info(path)[3]
        result = {
            "key": key, "duration": frames / an.sr, "version": version, "sound": sound, "plan": plan if s else None,
            "bpm": s.bpm if s else None, "density": s.density if s else None, "speed": s.speed if s else None, "originalSpeed": bpm is None,
        }
        return Audition(result, an.asset_id, sample_id, an.window, resolved)

    def render_plan(self, plan: SoundPlan, sound: str) -> tuple[str, Path]:
        return self._render_clip(plan.render_key(sound), plan.analysis.asset_id, plan.window, sound, plan.analysis, plan)

    def render_original(self, asset_id: str, window: tuple[float, float], sound: str, analysis: Analysis | None,
                        sample_id: str | None = None) -> tuple[str, Path]:
        identity = ["original", asset_id, window, sound, analysis.identity if analysis else sample_id, render_mod.RENDER_VERSION]
        key = hashlib.sha1(_sha(identity).encode()).hexdigest()
        return self._render_clip(key, asset_id, window, sound, analysis, None)

    def _render_clip(self, key: str, asset_id: str, window: tuple[float, float], sound: str,
                     analysis: Analysis | None, plan: SoundPlan | None) -> tuple[str, Path]:
        path = self.render_dir / f"{key}.wav"
        if path.is_file():
            return key, path
        pcm, sr, media = self.read_audio(asset_id, *window)
        if plan:
            m = plan.scheme.map
            a, b = plan.cut
            out = render_mod.render(pcm, m)[a:b]
            onsets = [f - a for c, f in zip(m.cps, m.onsets) if c.kind == "onset" and a <= f < b]
        else:
            out = pcm.astype(np.float32)
            onsets = [int(round((block.onset - window[0]) * sr)) for block in analysis.blocks
                      if window[0] <= block.onset < window[1]] if analysis else []
        if sound != "voice":
            out = render_mod.mix_clicks(out, onsets, sr, voice=sound == "voice+click")
        assets_mod.check_media(media)
        self.render_dir.mkdir(parents=True, exist_ok=True)
        tmp = self.render_dir / f".{key}.{new_id()[:8]}.tmp"
        try:
            wavfile.save_wav24(tmp, out, sr)
            os.replace(tmp, path)
        finally:
            tmp.unlink(missing_ok=True)
        return key, path

    def plan_pcm(self, plan: SoundPlan) -> tuple[np.ndarray, int]:
        _, path = self.render_plan(plan, "voice")
        return wavfile.load_wav24(path)

    def resolve_render(self, key: str) -> dict[str, Any]:
        """试听播放器：渲染结果的位置（只接受本服务生成的键，不接受路径）。"""
        if not _KEY_RE.match(key or ""):
            raise CoreError("rhythm-render-missing", key=str(key)[:64])
        path = self.render_dir / f"{key}.wav"
        if not path.is_file():
            raise CoreError("rhythm-render-missing", key=key)
        rate, _ch, _bits, frames = wavfile.info(path)
        return {"path": str(path), "aid": 1, "fileStart": 0.0, "fileEnd": frames / rate, "localStart": 0.0, "localEnd": frames / rate}

