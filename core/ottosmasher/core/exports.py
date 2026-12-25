"""导出 WAV（规格 12 §12.1、16 R21.1–R21.3、R21.6；ARCHITECTURE §6、§10.3）。

- 内容：资产的真实区间，PCM 24-bit，采样率与声道跟随源；不含试听留白，不新增采样、分析、任务；
- 位置：拖出单独使用 Library/DragOut；正式导出显式目录优先，否则素材库 ``Library/Exports/<日期>/``；
- 主库拖出和 REAPER 按 OT1 版本与目标路径复用，正式导出按冲突策略交付。
- 安全：导出前后都核对源文件快照（生成期间源文件变化 → 报错）；绑定音轨缺失 → 报错，绝不换成原混音；
- 原子发布：先写 ``Data/Staging``，仅明确替换时使用 ``os.replace``；跨卷先复制为目标目录里的隐藏临时名再改名。
段里的固定词（音轨名、“ · 片段”等）由调用方按界面语言给出。
"""

from __future__ import annotations

import hashlib
import os
import shutil
import sqlite3
import unicodedata
from datetime import datetime
from itertools import product
from pathlib import Path
from typing import Any

from ..store.workspace import Workspace, ensure_output, output_failure
from ottosmasher.domain import filename as fname
from ottosmasher.domain.mapping import Mapping, check_range
from ottosmasher.media import decode as dec
from ottosmasher.media import wavfile

from . import delivery, provenance, settings, export_names, export_audio
from ..media import otwav
from ..domain import ot1
from . import assets as assets_mod
from .clock import new_id, now_iso
from .json_codec import dumps, loads
from .errors import CoreError

VERSION_ORIGINAL = "original"


def export_keys(prefix: list[Any], *labels: str, suffix: tuple[Any, ...] = ()) -> list[str]:
    """首项为新导出的 NFC 键，其余查找升级前可能用原样或 NFD 算出的键。路径和版本参数保持原样。"""
    variants = [tuple(dict.fromkeys((unicodedata.normalize("NFC", s), unicodedata.normalize("NFD", s), s))) for s in labels]
    return [hashlib.sha256(dumps([*prefix, *parts, *suffix]).encode()).hexdigest() for parts in product(*variants)]


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def _window_frames(win, sr, start, end):
    a, b = round(win.to_file(start) * sr), round(win.to_file(end) * sr)
    # Clamp sub-frame rounding at the storage window boundaries.
    return a, b, win.to_local(a / sr, frame=1.0 / sr), win.to_local(b / sr, frame=1.0 / sr)


def original_mapping(conn, ws, asset, start, end):
    """Use exactly the original PCM frame boundaries for all delivery routes."""
    ref, win, _ = assets_mod.locate(conn, ws.root, asset, start, end)
    _, _, lo, hi = _window_frames(win, ref.sample_rate, start, end)
    return Mapping.of(asset["mapping"]).crop(lo, hi).to_list()


class ExportService:
    speech = None
    directory = None
    conflict = "error"
    persistent = False

    def __init__(self, conn: sqlite3.Connection, ws: Workspace, *, drag_out: bool = False) -> None:
        self.conn = conn
        self.ws = ws
        self.drag_out = drag_out
        # Only the OS drag / verified clipboard write counts as use, not preparation.
        self.deliveries: dict[str, tuple[str, ...]] = {}

    def prepared(self, path: str, ids, *, points=None, pending: bool = False) -> None:
        samples = tuple(s for s in ids if s)
        self.deliveries.pop(path, None)
        self.deliveries[path] = samples
        if len(self.deliveries) > 8192:
            self.deliveries.pop(next(iter(self.deliveries)))
        if not pending and not self.drag_out:
            provenance.used(self.conn, samples)

    def trace(self, path: str, key: str, asset_id: str, start: float, end: float, sample_id: str | None, *, points=None, pending: bool = False) -> None:
        asset = assets_mod.get(self.conn, asset_id)
        mapping = Mapping.of(asset["mapping"])
        digest = self.conn.execute("SELECT sha256 FROM export_file WHERE stable_key=?", (key,)).fetchone()[0]
        provenance.remember(self.conn, path, digest, sample_id, asset["source_id"], asset_id,
                            mapping.to_source(start), mapping.to_source(end), points)
        self.prepared(path, [sample_id], pending=pending)

    def target_dir(self) -> Path:
        if self.drag_out:
            return delivery.drag_folder(self.ws)
        if self.directory:
            return Path(self.directory)
        return self.ws.library / "Exports" / datetime.now().strftime("%Y-%m-%d")

    def keys(self, prefix: list[Any], *labels: str) -> list[str]:
        # A separate key space keeps old and explicitly exported files permanent.
        return export_keys(["drag-out", *prefix] if self.drag_out else prefix, *labels)

    def export_render(self, render_key: str, rendered: Path, content: str) -> dict[str, Any]:
        """Publish the exact audition, including clicks and processed audio."""
        return self.copy_render(rendered, self.keys(["render", render_key], content), content)

    def copy_render(self, rendered: Path, keys: list[str], content: str) -> dict[str, Any]:
        if existing := self.find_reusable(keys):
            return dict(key=existing[0], path=existing[1], reused=True)
        key = keys[0]
        target = self.target_dir() / (fname.truncate_utf8(fname.portable(content), 100) + f"__{key[:12]}.wav")
        ensure_output(target.parent)
        self.ws.staging.mkdir(parents=True, exist_ok=True)
        staged = self.ws.staging / f"{new_id()}.wav"
        try:
            shutil.copyfile(rendered, staged)
            self._publish(staged, target)
        finally:
            staged.unlink(missing_ok=True)
        self._register(target, key)
        return dict(key=key, path=str(target), reused=False)

    # ------------------------------------------------------------ 导出

    def export_wav(
        self,
        asset_id: str,
        start: float,
        end: float,
        *,
        content: str,
        track: str,
        local_prefix: str | None = None,
        processing: str = "",
        directory: str | None = None,
        legacy: bool = False,
        sample_id: str | None = None,
    ) -> dict[str, Any]:
        """原声：资产区间的真实样本。"""
        if self.drag_out and directory:
            raise CoreError("bad-request", method="audio.export", reason="dragOut and directory are mutually exclusive")

        def make(ref: Any, a: int, b: int) -> tuple[Any, int]:
            return dec.decode_frames(ref, a, b, cache=self.ws.data / "Cache"), ref.sample_rate

        return self.export_generated(
            asset_id, start, end, legacy=legacy, version=[VERSION_ORIGINAL], make=make, content=content, track=track, local_prefix=local_prefix,
            processing=processing, directory=directory, sample_id=sample_id,
        )

    def export_generated(
        self,
        asset_id: str,
        start: float,
        end: float,
        *,
        version: list[Any],
        make: Any,
        content: str,
        track: str,
        local_prefix: str | None = None,
        processing: str = "",
        directory: str | None = None,
        legacy: bool = False,
        sample_id: str | None = None,
        manifest: Any = None,
    ) -> dict[str, Any]:
        """导出一个 WAV：``make(ref, a, b) -> (pcm, 采样率)`` 生成内容（原声 = 解码；卡拍 = 渲染）。
        ``version``：版本参数（进稳定键）；``manifest(path, key) -> dict``：写在数据目录 ``Data/Manifests/`` 的清单（12 §12.1）。"""
        asset = assets_mod.get(self.conn, asset_id)
        mapping = Mapping.of(asset["mapping"])
        # 先按资产时长做一帧容差的端点校验（R3.4），再找存放这段的文件
        start, end = check_range(start, end, asset["duration"], frame=1.0 / assets_mod.rate_of(self.conn, asset))
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
        assets_mod.check_media(media)
        sr = ref.sample_rate
        a, b, lo, hi = _window_frames(win, sr, start, end)

        points = mapping.crop(lo, hi).to_list()
        if legacy:
            keys = self.keys([asset_id, media["media_file_id"], media["snapshot"], a, b, sr, *version], content, track, processing)
            reuse = self.find_reusable(keys)
            if reuse:
                key, path = reuse
            else:
                key = keys[0]
                source = self.conn.execute("SELECT path FROM source WHERE id=?", (asset["source_id"],)).fetchone()
                parts = fname.ExportNameParts(content, track, Path(source[0]).stem, asset["source_id"],
                                              points[0][1], points[-1][1], key, processing)
                target = self.target_dir() / fname.export_filename(parts)
                pcm, rate = make(ref, a, b)
                assets_mod.check_media(media)
                self.write_wav(target, key, pcm, rate)
                path = str(target)
            self.trace(path, key, asset_id, lo, hi, sample_id, points=points)
            rate, _, _, frames = wavfile.info(path)
            return dict(key=key, path=path, reused=bool(reuse), sourceId=asset["source_id"], assetId=asset_id,
                        range=[lo, hi], mapping=points, sampleRate=rate, frames=frames)

        pcm, rate = make(ref, a, b)
        assets_mod.check_media(media)
        record = manifest("", "") if manifest else None
        if record:
            points = record["mapping"]
        return self.deliver_audio(asset, sample_id, pcm, rate, points, content, processing, track,
                                  directory=directory, local=local_prefix, record=record)

    def deliver_audio(self, asset, sid, pcm, rate, points, content, processing, track, *,
                      directory=None, local=None, record=None, snapshot=None, pending=False):
        source, aid = asset["source_id"], asset["id"]
        m = Mapping.of(points)
        base = Mapping.of(asset["mapping"])
        lo, hi = base.to_local(m.source_start), base.to_local(m.source_end)
        ctx = snapshot if snapshot is not None else provenance.context(self.conn, sid, aid)
        fields = dict(sourceId=source, assetId=aid, sampleId=sid, mapping=m.to_list(),
                      segmentId=ctx.get("segmentId"), sampleRange=ctx.get("sampleRange"))
        fields.update(export_audio.annotations(self.conn, asset, sid, m, rate, len(pcm), self.speech))
        mode = settings.values(self.conn)["export.wav_markers"]
        meta, chunks = otwav.prepare(pcm, rate, fields, mode)
        version = meta["exportId"]
        parts, person = export_names.describe(self.conn, asset, ctx, m.source_start, m.source_end,
                                              content, processing, track, version, sid, local)
        name = fname.ot1_filename(parts, sid, person)
        target = (Path(directory) if directory else self.target_dir()) / name
        if not self.drag_out and target.resolve().is_relative_to((self.ws.library / "DragOut").resolve()):
            raise CoreError("bad-request", method="audio.export", reason="reserved drag cache")
        key = ot1.cache_key(version, str(target))
        reused = self.find_reusable([key], target.parent) if self.drag_out or self.persistent else None
        if reused and _sha256(target) != self.conn.execute("SELECT sha256 FROM export_file WHERE stable_key=?", (key,)).fetchone()[0]:
            raise CoreError("export-modified", path=str(target))
        detail = dict(key=version, sourceId=source, assetId=aid, range=[round(lo, 6), round(hi, 6)],
                      sampleRate=rate, frames=len(pcm), mapping=points)
        if not reused:
            chosen, guard = delivery.destination(target, self.conflict)
            if chosen is None:
                return dict(path=str(target), skipped=True, reused=False, **detail)
            target = chosen
            key = ot1.cache_key(version, str(target))
            ensure_output(target.parent)
            self.ws.staging.mkdir(parents=True, exist_ok=True)
            staged = self.ws.staging / f"{new_id()}.wav"
            try:
                with staged.open("xb") as f:
                    f.writelines(chunks)
                self._publish(staged, target, guard)
            finally:
                staged.unlink(missing_ok=True)
            self._register(target, key)
        digest = self.conn.execute("SELECT sha256 FROM export_file WHERE stable_key=?", (key,)).fetchone()[0]
        if record:
            d = self.ws.data / "Manifests"
            d.mkdir(parents=True, exist_ok=True)
            (d / f"{version[:24]}.json").write_text(dumps(dict(record, file=str(target), key=version)), encoding="utf-8")
        provenance.remember(self.conn, str(target), digest, sid, source, aid, m.source_start, m.source_end,
                            points, version=version, snapshot=ctx)
        self.prepared(str(target), [sid], pending=pending)
        return dict(path=str(target), reused=bool(reused), **detail)

    def write_wav(self, target: Path, key: str, pcm: Any, out_sr: int) -> None:
        """Publish and register a persistent 24-bit WAV, including multi-source mixes."""
        ensure_output(target.parent)
        staged = self.ws.staging / f"{new_id()}.wav"
        self.ws.staging.mkdir(parents=True, exist_ok=True)
        try:
            wavfile.save_wav24(staged, pcm, out_sr)
            self._publish(staged, target)
        finally:
            staged.unlink(missing_ok=True)
        self._register(target, key)

    def _register(self, target: Path, key: str) -> None:
        st = target.stat()
        self.conn.execute(
            "INSERT OR REPLACE INTO export_file(stable_key, path, kind, size, mtime_ns, sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (key, str(target), "drag-wav" if self.drag_out else "wav", st.st_size, st.st_mtime_ns, _sha256(target), now_iso()),
        )

    def find_reusable(self, keys: list[str], directory: Path | None = None) -> tuple[str, str] | None:
        marks = ",".join("?" for _ in keys)
        rows = {
            r["stable_key"]: r for r in self.conn.execute(f"SELECT stable_key, path, size, mtime_ns FROM export_file WHERE stable_key IN ({marks})", keys)
        }
        for key in keys:
            row = rows.get(key)
            if row is None:
                continue
            path = Path(row["path"])
            if self.drag_out and (path.parent != self.target_dir() or path.is_symlink()):
                continue
            if not path.is_file():
                continue
            if directory is not None and path.parent != directory and not (directory.is_dir() and path.parent.samefile(directory)):
                continue
            st = path.stat()
            if (st.st_size, st.st_mtime_ns) != (row["size"], row["mtime_ns"]):
                raise CoreError("export-modified", path=str(path))
            return key, str(path)
        return None

    def _publish(self, staged: Path, target: Path, guard=None) -> None:
        try:
            self._publish_file(staged, target, guard)
        except OSError as exc:
            raise output_failure(target.parent) from exc

    @staticmethod
    def _publish_file(staged: Path, target: Path, guard=None) -> None:
        """原子发布，不覆盖已有文件。"""
        try:
            same_volume = os.stat(staged).st_dev == os.stat(target.parent).st_dev
        except FileNotFoundError:
            same_volume = False
        src = staged
        tmp: Path | None = None
        try:
            if not same_volume:
                tmp = target.parent / f".{new_id()}.tmp"
                with staged.open("rb") as source, tmp.open("xb") as output:
                    shutil.copyfileobj(source, output)
                src = tmp
            if guard is not None:
                if target.is_symlink() or not target.is_file() or delivery.stamp(target) != guard:
                    raise CoreError("export-modified", path=str(target))
                os.replace(src, target)
                return
            try:
                delivery.publish_new(src, target)
            except FileExistsError:
                raise CoreError("export-exists", path=str(target)) from None
        finally:
            if tmp is not None:
                tmp.unlink(missing_ok=True)


def bpm_text(bpm: float) -> str:
    """文件名里的 BPM：整数就写整数，否则最多两位小数（原速卡拍时是求出的 BPM）。"""
    r = round(bpm, 2)
    return str(int(r)) if abs(r - round(r)) < 1e-9 else f"{r:.2f}".rstrip("0").rstrip(".")


def track_label(asset: dict[str, Any], words: dict[str, str]) -> str:
    """导出文件名的“音轨”段（规格 12 §12.1）：按角色写 原混音 / 人声 / 音效，加工成品写 拉平 / 回导，
    其他声部写声部原名（大小写原样）。固定词由调用方按界面语言给出。"""
    if asset["origin"] == "flatten":
        return words.get("flatten", "flatten")
    if asset["origin"] == "reimport":
        return words.get("reimport", "reimport")
    roles = set(asset.get("roles") or [])
    if roles:
        return "+".join(words.get(r, r) for r in ("vocal", "sfx") if r in roles)
    if asset["origin"] in ("separation", "external_track") and asset.get("stem_name"):
        return str(asset["stem_name"])
    return words.get("original", "original")


def processing_label(asset: dict[str, Any], words: dict[str, str]) -> str:
    """导出文件名的“处理信息”段（规格 12 §12.1）：拉平成品为「拉平-<音名>」（音名取登记时记录的目标音）；其余为空（整段省略）。"""
    if asset["origin"] == "flatten":
        name = ((asset.get("production") or {}).get("target") or {}).get("name")
        if name:
            return f"{words.get('flatten', 'flatten')}-{name}"
    return ""


def export_range(svc: ExportService, suggest: Any, asset_id: str, start: float, end: float, words: dict[str, str], content: str | None = None, sample_id: str | None = None) -> dict[str, Any]:
    """导出资产的一段（舞台选区等，12 §12.1）：内容 = 建议名（04 §4.7）+「 · 片段」；音轨与处理信息按资产。时间：资产局部秒。"""
    asset = assets_mod.get(svc.conn, asset_id)
    if sample_id and not svc.conn.execute("SELECT 1 FROM active_sample WHERE id=? AND asset_id=?", (sample_id, asset_id)).fetchone():
        raise CoreError("sample-not-found", id=sample_id)
    if content is None:
        content = suggest(asset_id, start, end, local_marker=words.get("local", ""))["name"] + words.get("fragment", "")
    return svc.export_wav(
        asset_id, start, end, sample_id=sample_id, content=content, track=track_label(asset, words), processing=processing_label(asset, words)
    )
