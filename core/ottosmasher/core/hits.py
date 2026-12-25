"""命中上的操作（规格 09 §9.7、10 §10.2.6、03 §3.4.4；ROADMAP L22、L25）。

- 命中用（固定结果, 行, 第几处）指认；执行任何动作前先核对仍有效（采样未删、绑定未变、分析/测量没变），失效报 ``hit-stale``（“命中已失效，请重新查询”）。
- 卡拍用**该命中证据所选的方案**（K3）：范围（整句 / 语段）、目标拍位与密度、检索时求出的 BPM、段间休止调整后的格数；
  不限节奏的命中没有证据 → 整句近快、当前全局 BPM（与列表行默认卡拍相同）。
- 渲染：把整个范围（整句或语段窗口）按方案渲染，再按映射裁出命中段（09 §9.5.3、R13.7“裁掉空画布但保留所选音频与核心”）；结果放试听缓存。
- 音高命中没有卡拍（10 §10.2.6）。
时钟：命中起止、范围窗口 = 资产局部秒；渲染输出 = 卡拍输出的帧（命中段的第一帧 = 0）。
"""

from __future__ import annotations

import sqlite3
from typing import Any

import numpy as np

from ..algo import speech_search as ss
from ..algo import stretch as st
from ..domain.mapping import Mapping
from ..media import wavfile
from . import assets as assets_mod
from .clock import now_iso
from .errors import CoreError
from .exports import bpm_text, processing_label, track_label
from .rhythm import SOUNDS, Audition, SoundPlan


class HitService:
    def __init__(self, conn: sqlite3.Connection, search: Any, rhythm: Any, exports: Any) -> None:
        self.conn = conn
        self.search = search
        self.rhythm = rhythm
        self.exports = exports

    # ------------------------------------------------------------ 指认与核对

    def resolve(self, result_id: str, rank: int, index: int) -> dict[str, Any]:
        page = self.search.page(result_id, int(rank), 1)
        rows = page["rows"]
        if not rows or rows[0]["rank"] != rank or not 0 <= index < len(rows[0]["hits"]):
            raise CoreError("hit-not-found", result=result_id, rank=rank, index=index)
        row = rows[0]
        if row["state"] != "ok":
            raise CoreError("hit-stale", state=row["state"])
        h = row["hits"][index]
        sample = row["sample"]
        return {
            "penalty": page["result"]["params"]["penalty"] if h.get("evidence") else None,
            "kind": page["result"]["kind"], "sampleId": row["sampleId"], "assetId": sample["asset_id"] if sample else row["assetId"],
            "name": sample["name"] if sample else None, "start": h["start"], "end": h["end"], "hit": h, "stretch": page["result"]["kind"] == "speech",
            "sourceStart": h.get("sourceStart"), "sourceEnd": h.get("sourceEnd"),
        }

    def wire(self, result_id: str, rank: int, index: int) -> dict[str, Any]:
        r = self.resolve(result_id, rank, index)
        ev = r["hit"].get("evidence")
        return {
            "kind": r["kind"], "sampleId": r["sampleId"], "assetId": r["assetId"], "start": r["start"], "end": r["end"], "stretch": r["stretch"],
            "plan": (ev or {}).get("plan") or ("near_fast" if r["stretch"] else None), "bpm": (ev or {}).get("bpm"),
            "sourceStart": r["sourceStart"], "sourceEnd": r["sourceEnd"],
        }

    # ------------------------------------------------------------ 方案

    def sound_plan(self, r: dict[str, Any], whole: bool = False) -> SoundPlan:
        if not r["stretch"]:
            raise CoreError("hit-no-stretch")
        h = r["hit"]
        ev = h.get("evidence")
        penalty = r["penalty"] if ev else None
        an = self.rhythm.analysis(r["sampleId"], penalty=penalty)
        self.rhythm._require_speech(an)
        scope = ev["scope"] if ev else -1
        name = (ev or {}).get("plan") or "near_fast"
        bpm = ev["bpm"] if ev else self.rhythm.bpm()
        cells = list(an.raw.cells or [])
        if scope < 0:
            plan = self.rhythm.plan_of(an, cells)
        else:
            sg = next((x for x in an.segments if x.index == scope), None)
            plan = None if sg is None else ss.segment_plan(an.blocks, an.pauses, an.seg, sg, an.manual.cells, an.penalty, an.sr)
            if plan is None:
                raise CoreError("hit-stale", state="segment")
        rests = None
        if ev and ev.get("changed") and ev.get("rests"):
            seg_of = {k: sg.index for sg in an.segments for k in range(sg.first, sg.stop)}
            first, count = int(h["first"]), int(h["count"])
            joints = [j for j in range(first + 1, first + count) if seg_of.get(j) != seg_of.get(j - 1)]
            rests = {j - 1: int(v) for j, v in zip(joints, ev["rests"])}
        if ev:
            # 新命中按搜索时的窗口和拍位重建，不能受当前 BPM 或详情选项影响。
            first = int(h["first"]) - (sg.first if scope >= 0 else 0)
            offsets = ev.get("targetBeats")
            if not offsets or len(offsets) != h["count"] or first < 0 or first + len(offsets) > len(plan.cells):
                raise CoreError("hit-stale", state="target")
            cand = st.scheme(plan, ev["density"], bpm, rests, target=(first, offsets), interval=(r["start"], r["end"]))
        else:
            # 不限节奏沿用采样方案。
            cand = st.candidates(plan, bpm, (name,))[name]
        cut = (0, cand.map.out_frames) if whole else self._slice(plan, cand, r["start"], r["end"])
        return SoundPlan(an, plan.window, tuple(plan.cells), cand, name, cut)

    @staticmethod
    def _slice(plan: st.Plan, s: st.Scheme, start: float, end: float) -> tuple[int, int]:
        m = s.map
        w0 = plan.window[0]
        a = int(round(m.to_target((max(start, w0) - w0) * m.sr)))
        b = int(round(m.to_target((min(end, plan.window[1]) - w0) * m.sr)))
        return max(0, a), min(m.out_frames, max(a + 1, b))

    # ------------------------------------------------------------ 试听

    def render(self, result_id: str, rank: int, index: int, version: str, sound: str) -> Audition:
        if version not in ("original", "stretched") or sound not in SOUNDS:
            raise CoreError("rhythm-param-invalid", field="version" if version not in ("original", "stretched") else "sound", min=None, max=None)
        r = self.resolve(result_id, rank, index)
        plan = self.sound_plan(r) if version == "stretched" else None
        if plan is not None:
            key, path = self.rhythm.render_plan(plan, sound)
        else:
            an = self.rhythm.analysis(r["sampleId"]) if r["sampleId"] and r["stretch"] else None
            key, path = self.rhythm.render_original(r["assetId"], (r["start"], r["end"]), sound, an, r["sampleId"])
        rate, _ch, _bits, frames = wavfile.info(path)
        ev = r["hit"].get("evidence") or {}
        result = {"key": key, "duration": frames / rate, "version": version, "sound": sound, "plan": ev.get("plan") if version == "stretched" else None,
                "bpm": ev.get("bpm") if version == "stretched" else None, "density": ev.get("density") if version == "stretched" else None,
                "speed": ev.get("speed") if version == "stretched" else None, "originalSpeed": version == "stretched" and ev.get("bpm") is None}

        return Audition(result, r["assetId"], r["sampleId"], (r["start"], r["end"]), plan)

    # ------------------------------------------------------------ 导出

    def export(self, result_id: str, rank: int, index: int, version: str, words: dict[str, str], *, whole_plan: bool = False, exports=None) -> dict[str, Any]:
        dest = exports or self.exports
        r = self.resolve(result_id, rank, index)
        asset = assets_mod.get(self.conn, r["assetId"])
        content = (r["name"] or "") + words.get("fragment", "")
        if version not in ("original", "stretched"):
            raise CoreError("rhythm-param-invalid", field="version", min=None, max=None)
        if whole_plan or version == "stretched":
            plan = self.sound_plan(r, whole_plan)
            an, s, name = plan.analysis, plan.scheme, plan.name
            if whole_plan:
                r.update(start=plan.window[0], end=plan.window[1])
                if (r["hit"].get("evidence") or {}).get("scope", -1) < 0:
                    content = r["name"] or ""
        if version == "original":
            return dest.export_wav(r["assetId"], r["start"], r["end"], sample_id=r["sampleId"], content=content, track=track_label(asset, words), processing=processing_label(asset, words))
        stretch = f"{words.get('stretch', 'stretch')}-{bpm_text(s.bpm)}BPM_{bpm_text(s.speed)}x"
        processing = "_".join(x for x in (processing_label(asset, words), stretch) if x)

        def make(ref: Any, a: int, b: int) -> tuple[np.ndarray, int]:
            return self.rhythm.plan_pcm(plan)

        def manifest(path: str, key: str) -> dict[str, Any]:
            inner = plan.inner()
            return {
                "kind": "stretched-hit-wav", "file": path, "key": key, "sample": r["sampleId"], "asset": r["assetId"], "range": [r["start"], r["end"]],
                "scheme": {"plan": name, "density": s.density, "bpm": s.bpm, "speed": s.speed, "scope": (r["hit"].get("evidence") or {}).get("scope", -1)},
                "analysis": {"run": an.alignment.run, "identity": an.identity}, "mapping": Mapping.of(asset["mapping"]).compose(inner).to_list(), "createdAt": now_iso(),
            }

        return dest.export_generated(
            r["assetId"], r["start"], r["end"], sample_id=r["sampleId"], version=["stretched-hit", *plan.identity()],
            make=make, content=content, track=track_label(asset, words), processing=processing, manifest=manifest,
        )

    def stretched_video(self, result_id: str, rank: int, index: int, words: dict[str, str]) -> tuple[dict[str, Any], dict[str, Any]]:
        """命中的卡拍视频要的东西（``VideoExportService.range`` 的 ``stretched``）：与命中卡拍试听 / WAV 同一个方案、同一段渲染结果，
        映射 = 命中段输出秒 → 资产局部秒（与卡拍 WAV 清单里的同一条）。"""
        r = self.resolve(result_id, rank, index)
        plan = self.sound_plan(r)
        out, sr = self.rhythm.plan_pcm(plan)
        bundle = {
            "pcm": out, "sr": sr, "bpm": plan.scheme.bpm, "inner": plan.inner(),
            "key": ["hit", *plan.identity()],
            "wav": lambda dest: self.export(result_id, rank, index, "stretched", words, exports=dest),
        }
        return r, bundle
