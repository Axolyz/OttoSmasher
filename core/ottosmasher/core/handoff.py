"""卡拍导出与 REAPER 交接（规格 12 §12.1、§12.3、16 R21.4–R21.7）。

- 卡拍 WAV：只能导出**完整采样**（命中随阶段 7）；方案在需要时自动计算；文件名处理信息「卡拍-<BPM>BPM」（拉平成品为「拉平-<音名>_卡拍-<BPM>BPM」）；
  清单（``Data/Manifests/``）记录方案与组合后的映射（卡拍输出秒 → 原片秒，R21.4）。
- 拖出由按键决定（⌥ 原声、⌥⇧ 卡拍，不跟随最近一次试听）；单条卡拍用舞台上选的方案，批量用默认方案。
- REAPER（两种，所有者 2026-11-04 明确）：都用**未烘焙的原声** WAV，复制到 ``Library/REAPER/<日期>/``（``<名称>__<版本>__<内容哈希>.wav``；同名但内容不同 → 报错）。
  ``original`` = 不卡拍，每个音头一个 1 倍速标记，方便手动卡；``fitted`` = 拉伸标记把它卡好，听上去是卡拍后的，删掉标记就回到原声。
  吸附 = 首个起音（设置可改为条目开头）；批量依次排开、每条间隔一小节（所有者 2026-10-08）；
  每次交接写一份交接清单（方案、版本、吸附方式）放在 REAPER 目录。剪贴板由主进程写入并回读校验（Windows 未实测 → 未验收）。
「版本」段（规格只写了占位）：开发者决定 = 音轨词（原混音 / 人声 / …）加拉平信息，说明这份原声是哪个声音。
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np

from ..store.workspace import Workspace, ensure_output, output_failure
from ..algo.stretch import MAX_OUTPUT_SECONDS, check_bpm
from ..domain import filename as fname
from ..domain import reaper
from ..domain.mapping import Mapping
from ..media import stretch as render_mod
from ..media import wavfile
from . import assets as assets_mod
from . import settings as settings_mod
from .clock import new_id, now_iso
from .edits import dumps
from .errors import CoreError
from . import provenance
from .exports import ExportService, bpm_text, processing_label, track_label


class HandoffService:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, exports: ExportService, rhythm: Any, hits: Any) -> None:
        self.conn = conn
        self.ws = ws
        self.exports = exports
        self.rhythm = rhythm
        self.hits = hits  # HitService（检索命中的交接，09 §9.7）

    def _sample(self, sample_id: str) -> sqlite3.Row:
        r = self.conn.execute(
            'SELECT s.id, s.asset_id, s.start, s."end", s.name, s.nature, src.original_bpm'
            ' FROM active_sample s JOIN sound_asset a ON a.id=s.asset_id JOIN source src ON src.id=a.source_id WHERE s.id=?', (sample_id,)
        ).fetchone()
        if r is None:
            raise CoreError("sample-not-found", id=sample_id)
        return r

    def _scheme(self, sample_id: str, plan: str, mora: bool, long_vowel: bool):
        if self._sample(sample_id)["nature"] == "music":
            raise CoreError("music-wav-handoff")
        return self.rhythm.sound_plan(sample_id, plan, mora, long_vowel)

    def export_original(self, sample_id, words, exports):
        row = self._sample(sample_id)
        asset = assets_mod.get(self.conn, row["asset_id"])
        return exports.export_wav(row["asset_id"], row["start"], row["end"], content=row["name"], sample_id=sample_id,
                                  track=track_label(asset, words), processing=processing_label(asset, words))

    def export_tempo(self, sample_id, words, bpm, exports):
        return self._export_music(self._sample(sample_id), words, bpm if bpm is not None else self.rhythm.bpm(), exports)

    # ------------------------------------------------------------ 卡拍 WAV

    def _music_tempos(self, row: sqlite3.Row, target: float | None) -> tuple[float, float]:
        if row["nature"] != "music":
            raise CoreError("music-nature-required")
        if row["original_bpm"] is None:
            raise CoreError("music-original-bpm-required")
        bpm = check_bpm(target)
        if bpm is None:
            raise CoreError("music-target-bpm-required")
        return float(row["original_bpm"]), bpm

    def _music_render(self, row: sqlite3.Row, source: float, target: float) -> tuple[str, Path]:
        asset = assets_mod.get(self.conn, row["asset_id"])
        ref, _window, media = assets_mod.locate(self.conn, self.ws.root, asset, row["start"], row["end"])
        assets_mod.check_media(media)
        identity = ["music", row["id"], asset["id"], media["snapshot"], ref.ordinal, row["start"], row["end"], source, target,
                    render_mod.RENDER_VERSION]
        key = hashlib.sha256(dumps(identity).encode()).hexdigest()[:40]
        out = self.rhythm.render_dir / f"{key}.wav"
        if not out.is_file():
            duration = (row["end"] - row["start"]) * source / target
            if duration > MAX_OUTPUT_SECONDS:
                raise CoreError("rhythm-output-too-long", seconds=duration, max=MAX_OUTPUT_SECONDS)
            pcm, sr, media = self.rhythm._audio(asset["id"], row["start"], row["end"])
            frames = max(1, round(len(pcm) * source / target))
            stretched = render_mod.uniform(pcm, frames, sr)
            assets_mod.check_media(media)
            out.parent.mkdir(parents=True, exist_ok=True)
            tmp = out.with_name(f".{key}.{new_id()}.tmp")
            try:
                wavfile.save_wav24(tmp, stretched, sr)
                os.replace(tmp, out)
            finally:
                tmp.unlink(missing_ok=True)
        return key, out

    def render_music(self, sample_id: str, target_bpm: float | None) -> dict[str, Any]:
        row = self._sample(sample_id)
        source, target = self._music_tempos(row, target_bpm)
        key, path = self._music_render(row, source, target)
        sr, _channels, _bits, frames = wavfile.info(path)
        return {"key": key, "duration": frames / sr, "version": "stretched", "sound": "voice", "plan": None,
                "bpm": target, "density": None, "speed": target / source, "originalSpeed": source == target}

    def _export_music(self, row: sqlite3.Row, words: dict[str, str], target_bpm: float | None, exports: ExportService) -> dict[str, Any]:
        source, target = self._music_tempos(row, target_bpm)
        asset = assets_mod.get(self.conn, row["asset_id"])
        start, end = row["start"], row["end"]
        _key, rendered = self._music_render(row, source, target)
        sr, _channels, _bits, frames = wavfile.info(rendered)
        duration = frames / sr
        asset_mapping = Mapping.of(asset["mapping"])
        inner = Mapping.of([(0.0, start), (duration, end)])
        # Retain any original asset mapping breakpoints inside the selected window.
        mapping = asset_mapping.compose(inner).to_list()
        processing = f"{words.get('tempo', 'tempo')}-{bpm_text(target)}BPM_{bpm_text(target/source)}x"
        return (exports or self.exports).export_generated(
            asset["id"], start, end, sample_id=row["id"], version=["music", _key], make=lambda _ref, _a, _b: wavfile.load_wav24(rendered),
            content=row["name"], track=track_label(asset, words), processing=processing,
            manifest=lambda path, key: {"kind": "music-tempo-wav", "file": path, "key": key, "sample": row["id"],
                                        "asset": asset["id"], "range": [start, end], "originalBpm": source, "targetBpm": target,
                                        "mapping": mapping, "createdAt": now_iso()},
        )

    def export_stretched(self, sample_id: str, words: dict[str, str], plan: str = "near_fast", mora: bool = False, long_vowel: bool = False,
                         *, target_bpm: float | None = None, exports: ExportService | None = None) -> dict[str, Any]:
        row = self._sample(sample_id)
        if row["nature"] == "music":
            return self._export_music(row, words, target_bpm if target_bpm is not None else self.rhythm.bpm(), exports or self.exports)
        resolved = self._scheme(sample_id, plan, mora, long_vowel)
        an, s, cells = resolved.analysis, resolved.scheme, list(resolved.cells)
        asset = assets_mod.get(self.conn, row["asset_id"])
        stretch = f"{words.get('stretch', 'stretch')}-{bpm_text(s.bpm)}BPM_{bpm_text(s.speed)}x"
        processing = "_".join(x for x in (processing_label(asset, words), stretch) if x)
        m = s.map

        def make(ref: Any, a: int, b: int) -> tuple[np.ndarray, int]:
            # 刚试听过卡拍就直接用那次渲染（拖出时不用再等）
            return self.rhythm.plan_pcm(resolved)

        def manifest(path: str, key: str) -> dict[str, Any]:
            inner = resolved.inner()
            composed = Mapping.of(asset["mapping"]).compose(inner)
            return {
                "kind": "stretched-wav", "file": path, "key": key, "sample": sample_id, "asset": row["asset_id"], "range": [row["start"], row["end"]],
                "scheme": {"plan": plan, "density": s.density, "bpm": s.bpm, "speed": s.speed, "cells": cells, "route": "mora" if mora else "raw",
                           "originalSpeed": self.rhythm.bpm() is None},
                "analysis": {"run": an.run, "identity": an.identity},
                "mapping": composed.to_list(),  # 卡拍输出秒 → 原片秒
                "createdAt": now_iso(),
            }

        return (exports or self.exports).export_generated(
            row["asset_id"], float(row["start"]), float(row["end"]),
            sample_id=sample_id, version=["stretched", *resolved.identity()],
            make=make, content=row["name"], track=track_label(asset, words), processing=processing, manifest=manifest,
        )

    def export_samples(self, ids: list[str], words: dict[str, str], versions: dict[str, str] | None = None,
                       plan: str = "near_fast", mora: bool = False, long_vowel: bool = False, *, target_bpm: float | None = None, exports: ExportService | None = None) -> list[str]:
        """拖出与交接：每个采样按给定版本（原声 / 卡拍），没给 = 原声。卡拍按给定方案。"""
        out = []
        for sid in dict.fromkeys(ids):
            if (versions or {}).get(sid) == "stretched":
                result = self.export_stretched(sid, words, plan, mora, long_vowel, target_bpm=target_bpm, exports=exports)
            else:
                result = self.export_original(sid, words, exports or self.exports)
            if not result.get("skipped"):
                out.append(result["path"])
        return out

    # ------------------------------------------------------------ REAPER

    def _reaper_dir(self) -> Path:
        return ensure_output(self.ws.library / "REAPER" / datetime.now().strftime("%Y-%m-%d"))

    def _reaper_file(self, row: sqlite3.Row, pcm: np.ndarray, sr: int, media: dict[str, Any] | None, version: str, *, sid, asset, start, end) -> Path:
        """交接用的 WAV（PCM 24-bit）→ REAPER 目录 ``<名称>__<版本>__<内容哈希>.wav``；同名同内容复用，同名不同内容报错。"""
        self.ws.staging.mkdir(parents=True, exist_ok=True)
        staged = self.ws.staging / f"{new_id()}.wav"
        try:
            wavfile.save_wav24(staged, pcm, sr)
            if media is not None:
                assets_mod.check_media(media)
            h = hashlib.sha256(staged.read_bytes()).hexdigest()
            name = f"{fname.truncate_utf8(fname.portable(row['name']), 120).strip(' .')}__{fname.portable(version)}__{h[:12]}.wav"
            d = self._reaper_dir()
            target = d / name
            if target.exists():
                if hashlib.sha256(target.read_bytes()).hexdigest() != h:
                    raise CoreError("reaper-file-conflict", path=str(target))
            else:
                self.exports._publish(staged, target)
        finally:
            staged.unlink(missing_ok=True)
        mapping = Mapping.of(asset["mapping"])
        provenance.remember(self.conn, str(target), h, sid, asset["source_id"], asset["id"],
                            mapping.to_source(start), mapping.to_source(end),
                            mapping.compose(Mapping.of([(0, start), (len(pcm) / sr, end)])).to_list())
        return target

    def _items(self, ids: list[str], words: dict[str, str], plan: str, mora: bool, long_vowel: bool, kind: str) -> tuple[list[reaper.Item], list[dict[str, Any]]]:
        """``original``：原声 + 音头处的 1 倍速标记；``fitted``：同一份原声 + 卡拍拉伸标记（每个起音都有，保护核心的锚点）。"""
        snap_mode = settings_mod.values(self.conn)["export.reaper_snap"]
        items, meta = [], []
        for sid in dict.fromkeys(ids):
            row = self._sample(sid)
            asset = assets_mod.get(self.conn, row["asset_id"])
            label = "_".join(x for x in (track_label(asset, words), processing_label(asset, words)) if x)
            resolved = self._scheme(sid, plan, mora, long_vowel)
            an, s, cells = resolved.analysis, resolved.scheme, list(resolved.cells)
            pcm, sr, media = self.rhythm._audio(row["asset_id"], float(row["start"]), float(row["end"]))
            path = self._reaper_file(row, pcm, sr, media, label, sid=sid, asset=asset, start=row["start"], end=row["end"])
            m = s.map
            onsets = [(f, int(round((c.src - an.window[0]) * sr))) for c, f in zip(m.cps, m.onsets) if c.kind == "onset"]
            if kind == "original":
                markers = reaper.onset_markers([src for _f, src in onsets], len(pcm), sr)
                length = len(pcm) / sr
                first_onset = min(src for _f, src in onsets) / sr
            else:
                tp = dict((t, src) for src, t in m.knots)
                tp.update(onsets)
                markers = [(t / sr, tp[t] / sr) for t in sorted(tp)]
                length = m.out_frames / sr
                first_onset = onsets[0][0] / sr
            beat = 60.0 / s.bpm
            items.append(reaper.Item(0.0, first_onset if snap_mode == "onset" else 0.0, length, beat, row["name"], markers, str(path)))
            meta.append({"sample": sid, "file": str(path), "kind": kind, "plan": plan, "density": s.density, "bpm": s.bpm, "speed": s.speed, "cells": cells,
                         "route": "mora" if mora else "raw", "analysis": an.run, "markers": len(markers)})
        pos = reaper.lay_out([it.length for it in items], [it.beat for it in items])
        items = [reaper.Item(p, it.snap, it.length, it.beat, it.name, it.markers, it.path) for p, it in zip(pos, items)]
        return items, meta

    def reaper_items(self, refs: list[dict[str, Any]], words: dict[str, str], kind: str) -> tuple[list[reaper.Item], list[dict[str, Any]]]:
        snap_mode = settings_mod.values(self.conn)["export.reaper_snap"]
        items, meta = [], []
        for ref in refs:
            r = self.hits.resolve(ref["resultId"], int(ref["rank"]), int(ref["index"]))
            asset = assets_mod.get(self.conn, r["assetId"])
            label = "_".join(x for x in (track_label(asset, words), processing_label(asset, words)) if x)
            row = {"name": (r["name"] or "") + words.get("fragment", "")}
            plan = self.hits.sound_plan(r, bool(ref.get("wholePlan")))
            an, s, name = plan.analysis, plan.scheme, plan.name
            if ref.get("wholePlan"):
                r.update(start=plan.window[0], end=plan.window[1])
                if (r["hit"].get("evidence") or {}).get("scope", -1) < 0:
                    row["name"] = r["name"] or ""
            pcm, sr, media = self.rhythm._audio(r["assetId"], r["start"], r["end"])
            path = self._reaper_file(row, pcm, sr, media, label, sid=r["sampleId"], asset=asset, start=r["start"], end=r["end"])
            a, b = plan.cut
            off = int(round((r["start"] - plan.window[0]) * sr))
            pairs = [(f - a, int(round((c.src - plan.window[0]) * sr)) - off) for c, f in zip(s.map.cps, s.map.onsets) if c.kind == "onset" and a <= f < b]
            if kind == "original":
                onsets = [src for _t, src in pairs]
                markers = reaper.onset_markers(onsets, len(pcm), sr)
                length = len(pcm) / sr
            else:
                tp = {int(round(t)) - a: int(round(src)) - off for src, t in plan.knots()}
                tp.update(pairs)
                markers = [(t / sr, max(0, min(len(pcm), tp[t])) / sr) for t in sorted(tp)]
                length = (b - a) / sr
                onsets = [t for t, _src in pairs]
            first_onset = (min(onsets) / sr) if onsets else 0.0
            items.append(reaper.Item(0.0, first_onset if snap_mode == "onset" else 0.0, length, 60.0 / s.bpm, row["name"], markers, str(path)))
            meta.append({"hit": ref, "sample": r["sampleId"], "file": str(path), "kind": kind, "plan": name, "density": s.density, "bpm": s.bpm,
                         "speed": s.speed, "range": [r["start"], r["end"]], "analysis": an.run, "markers": len(markers)})
        pos = reaper.lay_out([it.length for it in items], [it.beat for it in items])
        return [reaper.Item(p, it.snap, it.length, it.beat, it.name, it.markers, it.path) for p, it in zip(pos, items)], meta


    def _write_manifest(self, meta: list[dict[str, Any]], kind: str) -> Path:
        d = self._reaper_dir()
        p = d / f"handoff-{datetime.now().strftime('%H%M%S')}-{new_id()[:6]}.json"
        try:
            p.write_text(dumps({"kind": kind, "snap": settings_mod.values(self.conn)["export.reaper_snap"], "items": meta, "createdAt": now_iso()}), encoding="utf-8")
        except OSError as exc:
            raise output_failure(d) from exc
        return p

    def _kind(self, kind: str | None) -> str:
        return kind or settings_mod.values(self.conn)["export.reaper_kind"]

    def reaper_handoff(self, ids: list[str], words: dict[str, str], plan: str = "near_fast", mora: bool = False, long_vowel: bool = False, kind: str | None = None,
                       hits: list[dict[str, Any]] | None = None) -> dict[str, Any]:
        """返回剪贴板文本（由主进程写入 ``REAPERMedia`` 并回读校验）。``kind=None`` = 按设置「导出 → ⌘C 复制哪种」。``hits``：检索命中（各用证据方案）。"""
        if not ids and not hits:
            raise CoreError("reaper-empty")
        kind = self._kind(kind)
        items, meta = self.reaper_items(hits, words, kind) if hits else self._items(ids, words, plan, mora, long_vowel, kind)
        text = reaper.clipboard(items)
        manifest = self._write_manifest(meta, "clipboard")
        self.exports.prepared(str(manifest), [m["sample"] for m in meta], pending=True)
        return {"clipboard": text, "files": [m["file"] for m in meta], "manifest": str(manifest), "count": len(items)}

    def reaper_template(self, ids: list[str], words: dict[str, str], plan: str = "near_fast", mora: bool = False, long_vowel: bool = False, kind: str | None = None,
                        hits: list[dict[str, Any]] | None = None, drag_out: bool = False) -> dict[str, Any]:
        """``.RTrackTemplate``：同内容的 ITEM，换行分隔；直接拖进 REAPER 就是带拉伸标记的条目。``kind=None`` = 按设置「导出 → ⌘C 复制哪种」。"""
        if not ids and not hits:
            raise CoreError("reaper-empty")
        kind = self._kind(kind)
        items, meta = self.reaper_items(hits, words, kind) if hits else self._items(ids, words, plan, mora, long_vowel, kind)
        d = self._reaper_dir()
        base = fname.truncate_utf8(fname.portable(items[0].name), 100).strip(" .") or "item"
        p = d / f"{base}__{new_id()[:8]}.RTrackTemplate"
        try:
            p.write_text(reaper.template(items), encoding="utf-8")
        except OSError as exc:
            raise output_failure(d) from exc
        manifest = self._write_manifest(meta, "rtracktemplate")
        self.exports.prepared(str(p), [m["sample"] for m in meta], pending=drag_out)
        return {"path": str(p), "files": [m["file"] for m in meta], "manifest": str(manifest), "count": len(items)}
