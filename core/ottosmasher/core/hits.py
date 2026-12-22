"""命中上的操作（规格 09 §9.7、10 §10.2.6、03 §3.4.4；ROADMAP L22、L25）。

- 命中用（固定结果, 行, 第几处）指认；执行任何动作前先核对仍有效（采样未删、绑定未变、分析/测量没变），失效报 ``hit-stale``（“命中已失效，请重新查询”）。
- 卡拍用**该命中证据所选的方案**（K3）：范围（整句 / 语段）、近快或近慢、检索时的 BPM（无 BPM = 原速卡拍）、段间休止调整后的格数；
  不限节奏的命中没有证据 → 整句近快、当前全局 BPM（与列表行默认卡拍相同）。
- 渲染：把整个范围（整句或语段窗口）按方案渲染，再按映射裁出命中段（09 §9.5.3、R13.7“裁掉空画布但保留所选音频与核心”）；结果放试听缓存。
- 音高命中没有卡拍（10 §10.2.6）。
时钟：命中起止、范围窗口 = 资产局部秒；渲染输出 = 卡拍输出的帧（命中段的第一帧 = 0）。
"""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
from pathlib import Path
from typing import Any

import numpy as np

from ..algo import rhythm as rh
from ..algo import speech_search as ss
from ..algo import stretch as st
from ..domain.mapping import Mapping
from ..media import stretch as render_mod
from ..media import wavfile
from . import assets as assets_mod
from .clock import new_id, now_iso
from .errors import CoreError
from .exports import processing_label, track_label
from .rhythm import SoundPlan
from .exports import bpm_text

SOUNDS = ("voice", "voice+click", "click")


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
        an = self.rhythm.analysis(r["sampleId"])
        self.rhythm._require_speech(an)
        h = r["hit"]
        ev = h.get("evidence")
        scope = ev["scope"] if ev else -1
        name = (ev or {}).get("plan") or "near_fast"
        bpm = ev["bpm"] if ev else self.rhythm.bpm()
        cells = list(an.raw.cells or [])
        if scope < 0:
            plan = self.rhythm.plan_of(an, cells)
        else:
            sg = next((x for x in an.segments if x.index == scope), None)
            plan = None if sg is None else ss.segment_plan(an.blocks, an.pauses, an.seg, sg, an.manual_cells, an.penalty, an.sr)
            if plan is None:
                raise CoreError("hit-stale", state="segment")
        cand = st.candidates(plan, bpm, (name,))[name]
        rests = None
        if ev and ev.get("changed") and ev.get("rests"):
            seg_of = {k: sg.index for sg in an.segments for k in range(sg.first, sg.stop)}
            first, count = int(h["first"]), int(h["count"])
            joints = [j for j in range(first + 1, first + count) if seg_of.get(j) != seg_of.get(j - 1)]
            rests = {j - 1: int(v) for j, v in zip(joints, ev["rests"])}
            cand = st.scheme(plan, cand.density, cand.bpm, rests)
        cut = self._slice(an, plan, cand, *plan.window) if whole else self._slice(an, plan, cand, r["start"], r["end"])
        return SoundPlan(an, plan.window, tuple(plan.cells), cand, name, cut)

    def _slice(self, an: Any, plan: st.Plan, s: st.Scheme, start: float, end: float) -> tuple[int, int]:
        m = s.map
        w0 = plan.window[0]
        a = int(round(m.to_target((max(start, w0) - w0) * m.sr)))
        b = int(round(m.to_target((min(end, plan.window[1]) - w0) * m.sr)))
        return max(0, a), min(m.out_frames, max(a + 1, b))

    @staticmethod
    def _render_key(plan: SoundPlan, sound: str) -> str:
        return hashlib.sha1(json.dumps([plan.identity(), sound]).encode()).hexdigest()

    def _stretched(self, plan: SoundPlan, *, pure: bool = True) -> tuple[np.ndarray, int]:
        final = self.rhythm.render_dir / f"{self._render_key(plan, 'voice')}.wav"
        if pure and final.is_file():
            return wavfile.load_wav24(final)
        pcm, sr, media = self.rhythm._audio(plan.analysis.asset_id, *plan.window)
        out = render_mod.render(pcm, plan.scheme.map)
        assets_mod.check_media(media)
        a, b = plan.cut
        return out[a:b], sr

    # ------------------------------------------------------------ 试听

    def render(self, result_id: str, rank: int, index: int, version: str, sound: str) -> dict[str, Any]:
        if version not in ("original", "stretched") or sound not in SOUNDS:
            raise CoreError("rhythm-param-invalid", field="version" if version not in ("original", "stretched") else "sound", min=None, max=None)
        r = self.resolve(result_id, rank, index)
        if version == "stretched":
            plan = self.sound_plan(r)
            key = self._render_key(plan, sound)
        else:
            an = self.rhythm.analysis(r["sampleId"]) if r["sampleId"] and r["stretch"] else None
            key = hashlib.sha1(json.dumps(["hit-original", r["assetId"], r["start"], r["end"], sound, an.identity if an else None]).encode()).hexdigest()
        path = self.rhythm.render_dir / f"{key}.wav"
        sr = None
        if not path.is_file():
            if version == "stretched":
                out, sr = self._stretched(plan, pure=sound == "voice")
                s, (a, b) = plan.scheme, plan.cut
                onsets = [f - a for c, f in zip(s.map.cps, s.map.onsets) if c.kind == "onset" and a <= f < b]
            else:
                pcm, sr, _media = self.rhythm._audio(r["assetId"], r["start"], r["end"])
                out = pcm.astype(np.float32)
                onsets = []
                if an is not None:
                    onsets = [int(round((bl.onset - r["start"]) * sr)) for bl in an.blocks if r["start"] <= bl.onset < r["end"]]
            if sound != "voice":
                out = render_mod.mix_clicks(out, onsets, sr, voice=sound == "voice+click")
            self.rhythm.render_dir.mkdir(parents=True, exist_ok=True)
            tmp = self.rhythm.render_dir / f".{key}.{new_id()[:8]}.tmp"
            try:
                wavfile.save_wav24(tmp, out, sr)
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
        rate, _ch, _bits, frames = wavfile.info(path)
        ev = r["hit"].get("evidence") or {}
        return {"key": key, "duration": frames / rate, "version": version, "sound": sound, "plan": ev.get("plan") if version == "stretched" else None,
                "bpm": ev.get("bpm") if version == "stretched" else None, "density": ev.get("density") if version == "stretched" else None,
                "speed": ev.get("speed") if version == "stretched" else None, "originalSpeed": version == "stretched" and ev.get("bpm") is None}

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
            return dest.export_wav(r["assetId"], r["start"], r["end"], content=content, track=track_label(asset, words), processing=processing_label(asset, words))
        stretch = f"{words.get('stretch', 'stretch')}-{bpm_text(s.bpm)}BPM"
        processing = "_".join(x for x in (processing_label(asset, words), stretch) if x)

        def make(ref: Any, a: int, b: int) -> tuple[np.ndarray, int]:
            return self._stretched(plan)

        def manifest(path: str, key: str) -> dict[str, Any]:
            inner = plan.inner()
            return {
                "kind": "stretched-hit-wav", "file": path, "key": key, "sample": r["sampleId"], "asset": r["assetId"], "range": [r["start"], r["end"]],
                "scheme": {"plan": name, "density": s.density, "bpm": s.bpm, "speed": s.speed, "scope": (r["hit"].get("evidence") or {}).get("scope", -1)},
                "analysis": {"run": an.run, "identity": an.identity}, "mapping": Mapping.of(asset["mapping"]).compose(inner).to_list(), "createdAt": now_iso(),
            }

        return dest.export_generated(
            r["assetId"], r["start"], r["end"], version=["stretched-hit", *plan.identity()],
            make=make, content=content, track=track_label(asset, words), processing=processing, manifest=manifest,
        )

    def stretched_video(self, result_id: str, rank: int, index: int, words: dict[str, str]) -> tuple[dict[str, Any], dict[str, Any]]:
        """命中的卡拍视频要的东西（``VideoExportService.range`` 的 ``stretched``）：与命中卡拍试听 / WAV 同一个方案、同一段渲染结果，
        映射 = 命中段输出秒 → 资产局部秒（与卡拍 WAV 清单里的同一条）。"""
        r = self.resolve(result_id, rank, index)
        plan = self.sound_plan(r)
        out, sr = self._stretched(plan)
        bundle = {
            "pcm": out, "sr": sr, "bpm": plan.scheme.bpm, "inner": plan.inner(),
            "key": ["hit", *plan.identity()],
            "wav": lambda: self.export(result_id, rank, index, "stretched", words)["path"],
        }
        return r, bundle
