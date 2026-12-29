"""采样独立化（规格 04 §4.8 刚需、§4.5；ARCHITECTURE §4.9；Q4；L32）。

- 声音：把采样绑定资产的 [start, end)（两端各留 1 帧余量，按原文件的样本对齐）解码成**无损 WAV 切片**——源是 16/24 位整数 PCM（含 FLAC 等无损）
  时用 24 位整数（16/24 位样本都原样保存），否则（MP3 正式音轨、浮点源）用 32 位浮点，与解码结果逐样本相同——作为该资产的
  ``asset_storage(kind=materialized_slice)``。采样的绑定（资产 + 区间）不变：测量（按资产）、固定结果、来源记录都照常有效。
  切片的快照里记着“它来自哪段存储”（原媒体 ID、快照、音频流、窗口），分析与 F0 的身份按原存储认（``assets.measured_as``），所以**读到的分析继续可读**（L32）。
- 画面：有效画面是原片自带的视频流时，按同步规则生成这段的视频片段（每帧取最近的源帧），作为采样的画面绑定（``materialized_clip``，偏移 = −片段起点的原片秒）。
  绑定的是外部图片 / 动画 / 视频文件时不复制（那些文件不随原片删除）。
- 位置：``Library/Independent/<作品 集数> [id8]/``。耗时（解码、编码视频）→ 轻量通道的任务「采样独立化」；登记在 Core 主线程、一个事务。
- 删除原片时可勾选要独立化的采样：登记切片和释放原片共用一个删除事务（DECISIONS §10）。
"""

from __future__ import annotations

import math
import sqlite3
from pathlib import Path
from typing import Any

from ..domain import filename as fname
from ..domain.mapping import Mapping
from ..media import decode as dec
from ..media import probe as probe_mod
from ..media import video as video_mod
from ..media import wavfile
from ..platform.files import stamp
from ..store.db import transaction
from ..store.removal import removal
from ..store.workspace import Workspace
from . import assets as assets_mod
from . import libdirs, visuals
from .clock import new_id, now_iso
from .edits import ChangeSet
from .json_codec import dumps, loads
from .errors import CoreError

JOB_KIND = "samples.independ"
LOSSLESS = {"flac", "alac", "wavpack", "ape", "tta", "mlp", "truehd"}


def _int_lossless(codec: str | None, bits: int | None) -> bool:
    c = (codec or "").lower()
    return (c.startswith("pcm_s16") or c.startswith("pcm_s24") or c in LOSSLESS) and (bits or 16) in (16, 24)


def _snapshot(snapshot: dict[str, Any]) -> dict[str, int]:
    return {k: snapshot[k] for k in ("size", "mtime_ns")}


def _check_files(item: dict[str, Any]) -> None:
    # Older jobs stored only the measurement identity, which can refer to a different file.
    if "snapshot" in item["file"]:
        assets_mod.check_media(item["file"])
    video = item.get("video")
    if video and video.get("snapshot"):
        probe_mod.check_unchanged(video["picture"]["path"], video["snapshot"])


def _check_output(path: str | Path, expected: list[int] | None, sample: str) -> None:
    file = Path(path)
    try:
        if not file.is_symlink() and stamp(file) == expected:
            return
    except OSError as exc:
        raise CoreError("independ-invalid", reason="slice-invalid", id=sample) from exc
    raise CoreError("independ-invalid", reason="slice-invalid", id=sample)


class IndependenceService:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, jobs: Any, sources: Any, on_change: Any = None) -> None:
        self.conn = conn
        self.ws = ws
        self.jobs = jobs
        self.sources = sources
        self.on_change = on_change
        jobs.adopters[JOB_KIND] = self._adopt

    # ------------------------------------------------------------ 计划

    def plan(self, ids: list[str]) -> list[dict[str, Any]]:
        """每个采样：时长、切片大约多大、要不要生成画面片段、是否已独立化。"""
        out = []
        for sid in dict.fromkeys(ids):
            r = self.conn.execute('SELECT s.id, s.name, s.asset_id, s.start, s."end", s.independent, s.candidate_state FROM sample s WHERE s.id = ?', (sid,)).fetchone()
            if r is not None and r["candidate_state"]:
                raise CoreError("subtitle-candidate-save-first")
            if r is None:
                raise CoreError("sample-not-found", id=sid)
            asset = assets_mod.get(self.conn, r["asset_id"])
            try:
                ref, _win, _media = assets_mod.locate(self.conn, self.ws.root, asset, float(r["start"]), float(r["end"]))
                frames = (float(r["end"]) - float(r["start"])) * ref.sample_rate
                size = int(frames * ref.channels * (3 if _int_lossless(ref.codec, None) else 4))
            except CoreError:
                size = 0
            b = visuals.resolve(self.conn, sample_id=sid, root=self.ws.root)
            out.append({"id": sid, "name": r["name"], "duration": float(r["end"]) - float(r["start"]), "bytes": size,
                        "picture": bool(b and b["origin"] == "stream"), "independent": bool(r["independent"])})
        return out

    def submit(self, ids: list[str], delete_source: str | None = None, permanent: bool = False) -> dict[str, Any]:
        items = []
        for sid in dict.fromkeys(ids):
            r = self.conn.execute('SELECT id, name, asset_id, start, "end", independent, candidate_state FROM sample WHERE id = ?', (sid,)).fetchone()
            if r is not None and r["candidate_state"]:
                raise CoreError("subtitle-candidate-save-first")
            if r is None:
                raise CoreError("sample-not-found", id=sid)
            asset = assets_mod.get(self.conn, r["asset_id"])
            if delete_source and asset["source_id"] != delete_source:
                raise CoreError("independ-invalid", reason="other-source", id=sid)
            if r["independent"]:
                continue
            start, end = float(r["start"]), float(r["end"])
            ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, start, end)
            assets_mod.check_media(media)
            sr = ref.sample_rate
            # 两端各留 1 帧余量，按原文件的样本对齐（切片里第 k 个样本 = 原文件第 a0 + k 个样本）
            a0 = max(round(win.to_file(win.local_start) * sr), round(win.to_file(start) * sr) - 1)
            b0 = min(round(win.to_file(win.local_end) * sr), round(win.to_file(end) * sr) + 1)
            fmt = "s24" if _int_lossless(ref.codec, _bits(self.conn, asset)) else "f32"
            origin = assets_mod.measured_as(media, win)
            item: dict[str, Any] = {
                "sample": sid, "asset": asset["id"], "source": asset["source_id"], "name": r["name"],
                "file": {"path": ref.path, "ordinal": ref.ordinal, "sample_rate": sr, "channels": ref.channels,
                         "codec": ref.codec, "format": ref.format_name, "snapshot": _snapshot(media["snapshot"])},
                "frames": [a0, b0], "local": [win.to_local(a0 / sr), win.to_local(b0 / sr)], "fmt": fmt,
                "from": {**origin, "media_file_id": origin["media"]},
                "wav": str(self.ws.staging / f"{new_id()}.wav"),
            }
            b = visuals.resolve(self.conn, sample_id=sid, root=self.ws.root)
            if b is not None and b["origin"] == "stream":
                visuals.check_ok(b)
                snap = loads(self.conn.execute("SELECT file_snapshot FROM source WHERE id=?", (asset["source_id"],)).fetchone()[0]) or {}
                probe_mod.check_unchanged(b["path"], snap)
                mapping = Mapping.of(asset["mapping"])
                info = video_mod.info(b["path"], int(b["ordinal"]))
                s0 = mapping.to_source(start)
                n = video_mod.frame_count(end - start, info.fps)
                times = []
                for k in range(n):
                    t = min(k / info.fps, end - start)
                    times.append(round(mapping.to_source(min(start + t, mapping.duration)), 6))
                item["video"] = {"out": str(self.ws.staging / f"{new_id()}.mp4"), "frames": n, "fps": info.fps, "size": [info.width, info.height],
                                 "snapshot": _snapshot(snap),
                                 "picture": {"kind": "video", "path": b["path"], "ordinal": int(b["ordinal"]), "start": info.start, "end": info.end},
                                 "times": times, "s0": s0, "duration": end - start}
            items.append(item)
        if not items and (not delete_source or not ids):
            raise CoreError("independ-invalid", reason="nothing")
        wait_for = self.sources.release_blockers(delete_source) if delete_source else ()
        self.ws.staging.mkdir(parents=True, exist_ok=True)
        selected = [i["sample"] for i in items]
        params = {"items": items, "deleteSource": delete_source, "permanent": permanent, "cache": str(self.ws.data / "Cache")}
        if delete_source:
            params["releaseKey"] = self.sources.deletion_key(delete_source, keep=selected)
        affects = {"sample": list(dict.fromkeys(ids)) if delete_source else selected,
                   "source": sorted({i["source"] for i in items} | ({delete_source} if delete_source else set()))}
        return self.jobs.submit(JOB_KIND, params, affects, wait_for=wait_for)

    # ------------------------------------------------------------ 登记

    def _check_inputs(self, item: dict[str, Any], sample: sqlite3.Row) -> None:
        asset = assets_mod.get(self.conn, sample["asset_id"])
        ref, win, media = assets_mod.locate(self.conn, self.ws.root, asset, sample["start"], sample["end"])
        origin = assets_mod.measured_as(media, win)
        if ref.path != item["file"]["path"] or any(item["from"].get(k) != v for k, v in origin.items()):
            raise CoreError("independ-invalid", reason="sample-changed", id=item["sample"])
        # Never overwrite a picture attached while the clip was being rendered.
        binding = visuals.resolve(self.conn, sample_id=item["sample"], root=self.ws.root)
        current = (binding["path"], binding["ordinal"]) if binding and binding["origin"] == "stream" else None
        picture = (item.get("video") or {}).get("picture")
        expected = (picture["path"], picture["ordinal"]) if picture else None
        if current != expected:
            raise CoreError("independ-invalid", reason="sample-changed", id=item["sample"])
        assets_mod.check_media(media)
        _check_files(item)

    def _adopt(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        params = loads(job["params"])
        # The handoff identities belong to this worker only, not the saved job summary.
        outputs = result.pop("outputs", None)
        if (not isinstance(outputs, list) or len(outputs) != len(params["items"]) or result.get("n") != len(outputs)
                or any(not isinstance(entry, dict) for entry in outputs)):
            raise CoreError("independ-invalid", reason="slice-invalid")
        cs = ChangeSet()
        source = params.get("deleteSource")
        if source:
            self.sources.release_blockers(source, adopting=job["id"])
            if params.get("releaseKey") != self.sources.deletion_key(source, keep=(it["sample"] for it in params["items"])):
                raise CoreError("sample-plan-stale")
        scope = removal(self.conn, self.ws.root, params.get("permanent") is True) if source else transaction(self.conn)
        with libdirs.publishing() as publish, scope as remove:
            for it, written in zip(params["items"], outputs, strict=True):
                cur = self.conn.execute('SELECT asset_id, start, "end", independent, candidate_state FROM sample WHERE id=?', (it["sample"],)).fetchone()
                if cur is not None and cur["candidate_state"]:
                    # Saving the candidate may have been undone while the worker ran.
                    raise CoreError("independ-invalid", reason="sample-changed", id=it["sample"])
                if cur is None or cur["independent"] or cur["asset_id"] != it["asset"]:
                    if source:
                        raise CoreError("independ-invalid", reason="sample-changed", id=it["sample"])
                    continue  # 期间被删或已独立化：不登记
                self._check_inputs(it, cur)
                d = libdirs.independent_dir(self.ws, self.conn, it["source"])
                stem = fname.truncate_utf8(fname.portable(it["name"]), 100).strip(" .") or "sample"
                wav = d / f"{stem}__{it['sample'][:12]}.wav"
                _check_output(it["wav"], written.get("wav"), it["sample"])
                wav_identity = publish(it["wav"], wav)
                pr = probe_mod.probe(wav)
                rate, frames = it["file"]["sample_rate"], it["frames"][1] - it["frames"][0]
                stream = assets_mod.slice_audio(pr, rate, frames)
                codec = "pcm_s24le" if it["fmt"] == "s24" else "pcm_f32le"
                if stream.channels != it["file"]["channels"] or stream.codec != codec:
                    raise CoreError("independ-invalid", reason="slice-invalid", id=it["sample"])
                snap = {**probe_mod.snapshot(wav, pr), "from": it["from"]}
                _check_output(wav, wav_identity, it["sample"])
                mid, ts = new_id(), now_iso()
                self.conn.execute(
                    "INSERT INTO media_file(id, path, location, file_snapshot, format, sample_rate, frames, created_at) VALUES (?, ?, 'library', ?, 'wav', ?, ?, ?)",
                    (mid, wav.relative_to(self.ws.root).as_posix(), dumps(snap), rate, frames, ts),
                )
                self.conn.execute(
                    "INSERT INTO asset_storage(asset_id, range_start, range_end, media_file_id, kind) VALUES (?, ?, ?, ?, 'materialized_slice')",
                    (it["asset"], it["local"][0], it["local"][1], mid),
                )
                vid = None
                if it.get("video"):
                    mp4 = d / f"{stem}__{it['sample'][:12]}.mp4"
                    _check_output(it["video"]["out"], written.get("video"), it["sample"])
                    video_identity = publish(it["video"]["out"], mp4)
                    vid = visuals.prepare(self.conn, "sample", it["sample"], str(mp4), mode="materialized_clip", offset=-float(it["video"]["s0"]),
                                          location="library", root=self.ws.root)
                    _check_output(mp4, video_identity, it["sample"])
                self.conn.execute(
                    "UPDATE sample SET independent = 1, visual_binding_id = COALESCE(?, visual_binding_id), updated_at = ? WHERE id = ?",
                    (vid, ts, it["sample"]),
                )
                cs.add("sample", it["sample"])
                cs.add("asset", it["asset"])
            if source:
                self.sources.release_slices(source, remove, cs)
        if self.on_change and cs.entities:
            self.on_change(cs)


def _bits(conn: sqlite3.Connection, asset: dict[str, Any]) -> int | None:
    if asset["origin"] != "stream":
        return None
    r = conn.execute("SELECT bit_depth FROM source_stream WHERE source_id = ? AND kind = 'audio' AND ordinal = ?", (asset["source_id"], asset["stream_ordinal"])).fetchone()
    return r[0] if r else None


def run_job(params: dict[str, Any], ctx: Any) -> dict[str, Any]:
    """（任务进程）解码切片写 WAV；需要时生成画面片段。不碰数据库。"""
    items = params["items"]
    cache = Path(params["cache"])
    outputs = []
    for i, it in enumerate(items):
        ctx.progress("slice", i, len(items))
        _check_files(it)
        f = it["file"]
        ref = dec.StreamRef(f["path"], int(f["ordinal"]), int(f["sample_rate"]), int(f["channels"]), f["codec"], f["format"])
        pcm = dec.decode_frames(ref, int(it["frames"][0]), int(it["frames"][1]), cache=cache)
        if it["fmt"] == "s24":
            wavfile.save_wav24(Path(it["wav"]), pcm, int(f["sample_rate"]))
        else:
            wavfile.save_wav_f32(Path(it["wav"]), pcm, int(f["sample_rate"]))
        written = {"wav": stamp(Path(it["wav"]))}
        v = it.get("video")
        if v:
            times = [math.nan if x is None else float(x) for x in v["times"]]
            video_mod.render(Path(v["out"]), frames=int(v["frames"]), fps=float(v["fps"]), size=(int(v["size"][0]), int(v["size"][1])),
                             picture=v["picture"], times=times, audio=None, duration=float(v["duration"]))
            written["video"] = stamp(Path(v["out"]))
        outputs.append(written)
    ctx.progress("slice", len(items), len(items))
    return {"n": len(items), "outputs": outputs}
