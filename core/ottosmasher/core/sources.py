"""原片：登记、查询、重新定位、删除（规格 05 §5.1、04 §4.2.1、§4.5、§4.6；16 R1）。

- 登记不复制、不转码、不分析、不建采样、不要求字幕；同一路径重复登记返回已有原片并保留用户设置；
  没有音频流 → ``source-no-audio``；推断作品/集数（设置里的规则）；关联同名字幕（只关联，不导入；.srt 优先）；
  默认分析音轨 = 语言与首选采样语言相同的第一条，否则第一条。
- 重新定位只改位置引用（不校验内容和时长），并换成新文件的快照；资产、映射、测量、OP/ED 不变。
- 删除原片：级联删除它的采样、资产、标注、字幕版本、测量、OP/ED、角色、画面绑定；原片文件与导出保留；有相关任务时拒绝。
"""

from __future__ import annotations

import hashlib
import os
import sqlite3
from contextlib import nullcontext
import unicodedata
from collections.abc import Callable, Iterable
from dataclasses import replace
from pathlib import Path
from typing import Any

from ottosmasher.domain import naming
from ottosmasher.domain.mapping import Mapping
from ottosmasher.media import peaks as peaks_mod
from ottosmasher.media import probe as probe_mod
from ottosmasher.media.decode import StreamRef
from ottosmasher.store.db import transaction
from ottosmasher.store.removal import checked, removal

from . import assets as assets_mod
from . import rootpaths
from . import settings as settings_mod
from .clock import new_id, now_iso
from .edits import ChangeSet
from .json_codec import dumps, loads
from .errors import CoreError
from .samples import delete_sample_rows, source_display_name

SUBTITLE_EXTS = (".srt", ".ass")
"""同名字幕的查找顺序：两种都有时取 .srt（所有者 2026-10-07）。"""

LANG_ALIASES = {"ja": {"ja", "jpn"}, "zh": {"zh", "chi", "zho"}, "en": {"en", "eng"}}
MEDIA_START_TOLERANCE = 0.020  # seconds; container timestamps may include encoder delay


def stream_rows(source_id: str, streams: Iterable[probe_mod.Stream]) -> list[tuple[Any, ...]]:
    return [(source_id, s.kind, s.ordinal, s.container_index, s.codec, s.sample_rate, s.channels, s.bit_depth,
             s.language, s.title, s.start_time, s.duration, int(s.is_attached_pic)) for s in streams]


INSERT_STREAM = (
    "INSERT INTO source_stream(source_id, kind, ordinal, container_index, codec, sample_rate, channels, bit_depth,"
    " language, title, start_time, duration, is_attached_pic) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
)


def path_key(path: str | os.PathLike[str]) -> str:
    return os.path.normcase(unicodedata.normalize("NFC", os.path.abspath(os.fspath(path))))


def pick_default_audio(streams: list[probe_mod.Stream], preferred: str) -> int:
    langs = LANG_ALIASES.get(preferred, {preferred})
    for s in streams:
        if s.language and s.language.lower() in langs:
            return s.ordinal
    return streams[0].ordinal


def exact_durations(path: str, pr: probe_mod.Probe, cache: Path) -> probe_mod.Probe:
    """每条音频流从头解码一次，用确切样本数作时长（容器里的时长标签不精确：YY2-07-A 标 110.001 秒，
    实际 110.000167 秒，差 40 个样本，超出一帧容差）。这次解码顺带生成波形峰值缓存（写进 cache）。约 0.5 秒 / 24 分钟 FLAC。"""
    streams = []
    for s in pr.streams:
        if s.kind == "audio":
            if not s.sample_rate or not s.channels:
                raise CoreError("media-probe-failed", path=path, detail="unknown-audio-format")
            pk = peaks_mod.build(StreamRef(path, s.ordinal, s.sample_rate, s.channels, s.codec, pr.format_name), cache)
            s = replace(s, duration=pk.frames / s.sample_rate if pk.frames else None)
        streams.append(s)
    return probe_mod.Probe(pr.format_name, pr.format_duration, tuple(streams))


def prepare(path: str, cache: Path, *, probe: Callable[[str], probe_mod.Probe] | None = None) -> probe_mod.Probe:
    """登记前的准备（不碰数据库，可以在任务进程里做）：探测 + 确切时长。没有音频流 → 报错。"""
    pr = probe(path) if probe is not None else probe_mod.probe(path, scan_audio_packets=False)
    if not pr.audio:
        raise CoreError("source-no-audio", path=path)
    return exact_durations(path, pr, cache)


SUBTITLE_DIRS = ("subs", "sub", "subtitles", "subtitle", "\u5b57\u5e55")  # 最后一个是中文“字幕”
JA_TAGS = ("ja", "jp", "jpn", "jap", "japanese")


class SubtitleLookup:
    """Index each folder once per registration or rescan batch."""

    def __init__(self) -> None:
        self._folders: dict[Path, tuple[dict[str, Path], list[Path]]] = {}

    def _index(self, directory: Path) -> tuple[dict[str, Path], list[Path]]:
        if directory not in self._folders:
            matches: dict[str, tuple[int, int, str, Path]] = {}
            subdirs: list[Path] = []

            def keep(stem: str, candidate: tuple[int, int, str, Path]) -> None:
                if stem not in matches or candidate < matches[stem]:
                    matches[stem] = candidate

            try:
                with os.scandir(directory) as entries:
                    for entry in entries:
                        name = unicodedata.normalize("NFC", entry.name).lower()
                        base, dot, suffix = name.rpartition(".")
                        ext = dot + suffix
                        if name in SUBTITLE_DIRS and entry.is_dir():
                            subdirs.append(directory / entry.name)
                        elif ext in SUBTITLE_EXTS and entry.is_file():
                            path = directory / entry.name
                            rank = SUBTITLE_EXTS.index(ext)
                            keep(base, (0, rank, "", path))
                            stem, dot, tag = base.rpartition(".")
                            if dot and 0 < len(tag) <= 12:
                                keep(stem, (1 if tag in JA_TAGS else 2, rank, tag, path))
            except OSError:
                matches.clear()
                subdirs.clear()
            self._folders[directory] = ({stem: candidate[3] for stem, candidate in matches.items()}, sorted(subdirs))
        return self._folders[directory]

    def find(self, path: Path) -> str | None:
        stem = unicodedata.normalize("NFC", path.stem).lower()
        matches, subdirs = self._index(path.parent)
        hit = matches.get(stem)
        if hit is None:
            for subdir in subdirs:
                hit = self._index(subdir)[0].get(stem)
                if hit is not None:
                    break
        return str(hit) if hit is not None else None


def find_subtitle(path: Path, lookup: SubtitleLookup | None = None) -> str | None:
    """自动关联字幕（规格 05 §5.1），查找顺序见 ARCHITECTURE §4.10。"""
    return (lookup or SubtitleLookup()).find(path)


def move_source(conn: sqlite3.Connection, source_id: str, path: str, snap: dict[str, Any] | None = None) -> None:
    """在调用方的事务里改原片位置（重新定位、扫描认出的移动/改名）：路径、原片文件夹位置；在原片文件夹里时作品跟着文件夹走；
    原片文件对应的 media_file 一起改；字幕文件不在了就按新位置重新找同名字幕。作品变了要重算派生采样的有效标签。"""
    path = os.path.abspath(path)
    cur = conn.execute("SELECT work, subtitle_path, file_snapshot FROM source WHERE id=?", (source_id,)).fetchone()
    snap_text = dumps(snap) if snap is not None else cur["file_snapshot"]
    where = rootpaths.locate(conn, path)
    work = where[2] if where is not None else cur["work"]
    sub = cur["subtitle_path"]
    if sub and not os.path.isfile(sub):
        sub = find_subtitle(Path(path))
    conn.execute(
        "UPDATE source SET path=?, path_key=?, file_snapshot=?, root_id=?, rel_path=?, work=?, subtitle_path=?, updated_at=?, version=version+1 WHERE id=?",
        (path, path_key(path), snap_text, where[0] if where else None, where[1] if where else None, work, sub, now_iso(), source_id),
    )
    for mid in assets_mod.source_media_files(conn, source_id):
        conn.execute("UPDATE media_file SET path=?, file_snapshot=? WHERE id=?", (path, snap_text, mid))
    if work != cur["work"]:
        from . import effective_tags  # 避免循环导入

        effective_tags.refresh(conn, [r[0] for r in conn.execute("SELECT s.id FROM sample s JOIN sound_asset a ON a.id=s.asset_id WHERE a.source_id=?", (source_id,))])


class SourceService:
    def __init__(
        self,
        conn: sqlite3.Connection,
        *,
        on_change: Callable[[ChangeSet], None] | None = None,
        workspace_root: Path,
        probe: Callable[[str], probe_mod.Probe] | None = None,
    ) -> None:
        self.conn = conn
        self.workspace_root = workspace_root
        self.on_change = on_change
        self.probe = probe

    # ------------------------------------------------------------ 登记

    def add(self, paths: Iterable[str], *, import_root: str | None = None) -> list[dict[str, Any]]:
        """逐个登记；每个文件单独成败，结果按输入顺序返回。"""
        values = settings_mod.values(self.conn)
        rules, preferred = values["source.infer_rules"], values["source.sample_language"]
        cs = ChangeSet()
        subtitles = SubtitleLookup()
        out: list[dict[str, Any]] = []
        for raw in paths:
            try:
                out.append(self._add_one(str(raw), rules, preferred, import_root, cs, subtitles))
            except CoreError as e:
                out.append({"path": str(raw), "ok": False, "error": e.to_wire()})
        if cs.entities and self.on_change:
            self.on_change(cs)
        return out

    def _add_one(self, raw: str, rules: list[str], preferred: str, import_root: str | None, cs: ChangeSet, subtitles: SubtitleLookup) -> dict[str, Any]:
        path = os.path.abspath(raw)
        row = self.conn.execute("SELECT id FROM source WHERE path_key=?", (path_key(path),)).fetchone()
        if row is not None:
            return {"path": path, "ok": True, "sourceId": row[0], "existing": True}
        pr = prepare(path, self.workspace_root / "Data" / "Cache", probe=self.probe)
        return self.insert(path, pr, rules, preferred, import_root, cs, subtitles=subtitles)

    def insert(
        self,
        path: str,
        pr: probe_mod.Probe,
        rules: list[str],
        preferred: str,
        import_root: str | None,
        cs: ChangeSet,
        *,
        work: str | None = None,
        source_type: str | None = None,
        tx: bool = True,
        subtitles: SubtitleLookup | None = None,
    ) -> dict[str, Any]:
        """登记一个已经 ``prepare`` 过的文件（不再探测）。work 为 None = 按文件名推断作品与集数；给了（含空串 = 未指定作品）= 作品用它、集数仍推断。source_type 给了就用。
        tx=False：在调用方的事务里写（采样库导入把原片、整段采样、画面绑定放进同一个事务）。"""
        key = path_key(path)
        audio = pr.audio
        default = pick_default_audio(audio, preferred)
        # 原片时间以默认音轨的音频时钟为准；探测不出时长就拒绝登记，不拿容器时长冒充（P7）
        duration = next(s.duration for s in audio if s.ordinal == default)
        if duration is None or duration <= 0:
            raise CoreError("media-probe-failed", path=path, detail="no-duration")
        inferred = naming.infer_work_episode(path, rules)
        where = rootpaths.locate(self.conn, path)
        if where is not None:
            # 在原片文件夹里（阶段 3.13）：作品 = 第一层子文件夹名（不管导入框怎么选）；来源类型没给就沿用作品文件夹的设置
            work = where[2]
            wf = rootpaths.work_folder(self.conn, where[0], where[2])
            if source_type is None and wf is not None:
                source_type = wf["source_type"]
        if work is not None:  # 导入框“统一设为”（空 = 未指定作品）：作品用它，集数仍按文件名推断
            inferred = naming.WorkEpisode(work, inferred.episode, inferred.rule, inferred.timed_out)
        snap = probe_mod.snapshot(path, pr)
        sid, ts = new_id(), now_iso()
        with transaction(self.conn) if tx else nullcontext(self.conn):
            self.conn.execute(
                "INSERT INTO source(id, path, path_key, import_root, file_snapshot, duration, work, episode, source_type, subtitle_path,"
                " default_audio_stream, root_id, rel_path, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    sid,
                    path,
                    key,
                    import_root,
                    dumps(snap),
                    duration,
                    inferred.work or "",
                    inferred.episode or "",
                    source_type or "",
                    find_subtitle(Path(path), subtitles),
                    default,
                    where[0] if where else None,
                    where[1] if where else None,
                    ts,
                    ts,
                ),
            )
            self.conn.executemany(INSERT_STREAM, stream_rows(sid, pr.streams))
            created = assets_mod.create_stream_assets(self.conn, sid, path, snap, pr)
        cs.add("source", sid)
        return {
            "path": path,
            "ok": True,
            "sourceId": sid,
            "existing": False,
            "work": inferred.work,
            "episode": inferred.episode,
            "inferRule": inferred.rule,
            "inferTimedOut": list(inferred.timed_out),
            "assets": created,
        }

    # ------------------------------------------------------------ 查询

    def get(self, source_id: str) -> dict[str, Any]:
        row = self.conn.execute("SELECT * FROM source WHERE id=?", (source_id,)).fetchone()
        if row is None:
            raise CoreError("source-not-found", id=source_id)
        d = dict(row)
        d["file_snapshot"] = loads(d["file_snapshot"]) if d["file_snapshot"] else None
        d["subtitle_candidates"] = loads(d["subtitle_candidates"])
        d["streams"] = [
            dict(r) | {"is_attached_pic": bool(r["is_attached_pic"])}
            for r in self.conn.execute(
                "SELECT * FROM source_stream WHERE source_id=? ORDER BY kind, ordinal", (source_id,)
            )
        ]
        return d

    def list(self) -> list[dict[str, Any]]:
        """原片列表（按登记时间倒序；分组与计数在界面阶段 2.7 补齐）。"""
        rows = self.conn.execute(
            "SELECT s.id, s.path, s.work, s.episode, s.source_type, s.duration, s.media_state, s.subtitle_path,"
            " s.default_audio_stream, s.created_at, s.version, s.import_root, s.root_id, s.rel_path, s.visual_binding_id IS NOT NULL AS has_picture,"
            " (SELECT COUNT(*) FROM source_stream t WHERE t.source_id=s.id AND t.kind='audio') AS audio_streams,"
            " EXISTS(SELECT 1 FROM source_stream t WHERE t.source_id=s.id AND t.kind='video' AND t.is_attached_pic=0) AS has_video,"
            " (SELECT COUNT(*) FROM sample x JOIN sound_asset y ON y.id=x.asset_id WHERE y.source_id=s.id AND x.independent=1) AS independent_samples"
            " FROM source s ORDER BY s.created_at DESC, s.rowid DESC"
        )
        # 文件找不到（只看在不在，不核对快照；媒体已释放的另算）：列表里标出来（原型 st-w “文件找不到”）
        return [
            dict(r) | {"has_video": bool(r["has_video"]), "has_picture": bool(r["has_picture"]), "missing": r["media_state"] == "available" and not os.path.exists(r["path"])}
            for r in rows
        ]

    def check_file(self, source_id: str) -> None:
        """播放、导出、处理前核对原片文件（缺失或被替换 → 报错，不回退）。"""
        row = self.conn.execute("SELECT path, file_snapshot FROM source WHERE id=?", (source_id,)).fetchone()
        if row is None:
            raise CoreError("source-not-found", id=source_id)
        probe_mod.check_unchanged(row[0], loads(row[1]) if row[1] else {})

    # ------------------------------------------------------------ 重新定位

    def relocate(self, source_id: str, new_path: str) -> dict[str, Any]:
        """只改位置（R1.3）：换成新文件的快照；流签名与原来不同时如实返回，让界面提示，但不拒绝。"""
        cur = self.get(source_id)
        path = os.path.abspath(new_path)
        key = path_key(path)
        other = self.conn.execute("SELECT id FROM source WHERE path_key=? AND id<>?", (key, source_id)).fetchone()
        if other is not None:
            raise CoreError("source-path-taken", path=path, other=other[0])
        pr = (self.probe or probe_mod.probe)(path)
        snap = probe_mod.snapshot(path, pr)
        before = (cur["file_snapshot"] or {}).get("streams")
        with transaction(self.conn):
            move_source(self.conn, source_id, path, snap)
        cs = ChangeSet()
        cs.add("source", source_id)
        if self.on_change:
            self.on_change(cs)
        return {"sourceId": source_id, "path": path, "streamsChanged": before != snap["streams"]}

    def relocate_plan(self, ids: list[str], folder: str) -> list[dict[str, Any]]:
        """批量重新定位（ARCHITECTURE §4.10、UI_PLAN §8）：在新文件夹里按“相对导入根文件夹的路径”找，找不到再按文件名找（唯一才算）。
        原片文件夹里的原片不在这里处理（整个文件夹搬家用「更换位置…」）。只看不写。"""
        root = Path(os.path.abspath(folder))
        if not root.is_dir():
            raise CoreError("file-missing", path=str(root))
        by_name: dict[str, list[str]] = {}
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if not d.startswith(".")]
            for f in filenames:
                by_name.setdefault(unicodedata.normalize("NFC", f).casefold(), []).append(os.path.join(dirpath, f))
        out = []
        for sid in dict.fromkeys(ids):
            r = self.conn.execute("SELECT path, import_root, root_id, media_state FROM source WHERE id=?", (sid,)).fetchone()
            if r is None:
                raise CoreError("source-not-found", id=sid)
            item: dict[str, Any] = {"sourceId": sid, "oldPath": r["path"], "path": None, "how": None, "candidates": []}
            if r["root_id"] is not None:
                item["how"] = "in-root"
            elif r["media_state"] != "available":
                item["how"] = "released"
            else:
                rel = None
                if r["import_root"]:
                    try:
                        rel = os.path.relpath(r["path"], r["import_root"])
                    except ValueError:
                        rel = None
                if rel and not rel.startswith("..") and (root / rel).is_file():
                    item["path"], item["how"] = str(root / rel), "relative"
                else:
                    cands = by_name.get(unicodedata.normalize("NFC", Path(r["path"]).name).casefold(), [])
                    if len(cands) == 1:
                        item["path"], item["how"] = cands[0], "name"
                    else:
                        item["how"] = "ambiguous" if cands else "missing"
                        item["candidates"] = cands[:5]
            out.append(item)
        return out

    def relocate_many(self, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """按计划逐个重新定位（只改位置；流签名不同如实返回）。"""
        return [self.relocate(it["sourceId"], it["path"]) for it in items if it.get("path")]

    # ------------------------------------------------------------ 等价媒体

    def _prepare_media(self, path: str) -> tuple[probe_mod.Probe, dict[str, Any]]:
        probe = (self.probe or (lambda p: probe_mod.probe(p, scan_audio_packets=False)))(path)
        snapshot = probe_mod.snapshot(path, probe)
        probe = exact_durations(path, probe, self.workspace_root / "Data" / "Cache")
        probe_mod.check_unchanged(path, snapshot)
        snapshot["streams"] = probe_mod.stream_signature(probe)
        return probe, snapshot

    def add_external_track(self, source_id: str, path: str) -> dict[str, Any]:
        src = self.get(source_id)
        if src["media_state"] != "available":
            raise CoreError("source-media-unavailable", id=source_id)
        path = os.path.abspath(path)
        probe, snap = self._prepare_media(path)
        if len(probe.audio) != 1 or probe.video:
            raise CoreError("external-track-format", path=path)
        stream = probe.audio[0]
        expected, actual = src["duration"], stream.duration
        new_rate = stream.sample_rate
        # Both durations are decoded sample counts divided by the sample rate, without display rounding.
        if not new_rate or not actual or actual != expected:
            raise CoreError("external-track-duration", expected=expected, actual=actual)
        if abs(stream.start_time or 0) > MEDIA_START_TOLERANCE:
            raise CoreError("source-media-start", track=1)
        for aid, existing, stored in self.conn.execute(
            "SELECT a.id, m.path, m.file_snapshot FROM sound_asset a JOIN media_file m ON m.id=a.media_file_id"
            " WHERE a.source_id=? AND a.origin='external_track'", (source_id,)
        ):
            if path_key(existing) == path_key(path):
                probe_mod.check_unchanged(path, loads(stored))
                return {"assetId": aid, "existing": True}
        aid, mid, ts = new_id(), new_id(), now_iso()
        with transaction(self.conn):
            self.conn.execute(
                "INSERT INTO media_file(id,path,location,file_snapshot,format,sample_rate,frames,created_at)"
                " VALUES (?,?,'external',?,?,?,?,?)", (mid, path, dumps(snap), probe.format_name, new_rate, round(actual * new_rate), ts)
            )
            self.conn.execute(
                "INSERT INTO sound_asset(id,source_id,origin,media_file_id,duration,mapping,stem_name,language,created_at)"
                " VALUES (?,?,'external_track',?,?,?,?,?,?)", (aid, source_id, mid, expected, dumps(Mapping.identity(expected).to_list()), Path(path).name, stream.language, ts)
            )
            self.conn.execute(
                "INSERT INTO asset_storage(asset_id,range_start,range_end,media_file_id,kind) VALUES (?,0,?,?,'primary')", (aid, expected, mid)
            )
        if self.on_change:
            cs = ChangeSet()
            cs.add("asset", aid)
            self.on_change(cs)
        return {"assetId": aid, "existing": False}

    def _replacement(self, source_id: str, path: str) -> tuple[dict[str, Any], probe_mod.Probe, dict[str, Any], dict[str, Any]]:
        src = self.get(source_id)
        if src["media_state"] != "available":
            raise CoreError("source-media-unavailable", id=source_id)
        path = os.path.abspath(path)
        other = self.conn.execute("SELECT id FROM source WHERE path_key=? AND id<>?", (path_key(path), source_id)).fetchone()
        if other is not None:
            raise CoreError("source-path-taken", path=path, other=other[0])
        probe, snap = self._prepare_media(path)
        bound = {r[0] for r in self.conn.execute("SELECT stream_ordinal FROM sound_asset WHERE source_id=? AND origin='stream'", (source_id,))}
        old_tracks = [s for s in src["streams"] if s["kind"] == "audio" and s["ordinal"] in bound | {src["default_audio_stream"]}]
        audio = {s.ordinal: s for s in probe.audio}
        tracks = []
        for old in old_tracks:
            ordinal = old["ordinal"]
            new = audio.get(ordinal)
            if new is None:
                raise CoreError("source-media-missing-track", track=ordinal + 1)
            if abs((old["start_time"] or 0) - (new.start_time or 0)) > MEDIA_START_TOLERANCE:
                raise CoreError("source-media-start", track=ordinal + 1)
            if not old["duration"] or not new.duration or not new.sample_rate or abs(old["duration"] - new.duration) > 1 / new.sample_rate + 1e-9:
                raise CoreError("source-media-track-duration", track=ordinal + 1, expected=old["duration"], actual=new.duration)
            tracks.append({"ordinal": ordinal, "oldCodec": old["codec"], "newCodec": new.codec,
                           "oldLabel": old["title"] or old["language"], "newLabel": new.title or new.language})
        old_video = next((s for s in src["streams"] if s["kind"] == "video" and not s["is_attached_pic"]), None)
        video = probe.video[0] if probe.video else None
        if old_video and (video is None
                          or abs((old_video["start_time"] or 0) - (video.start_time or 0)) > MEDIA_START_TOLERANCE
                          or abs((old_video["duration"] or src["duration"]) - (video.duration or probe.format_duration or 0)) > MEDIA_START_TOLERANCE):
            raise CoreError("source-media-video-timing")
        token = hashlib.sha256(dumps([source_id, src["version"], path, snap]).encode()).hexdigest()
        plan = {"sourceId": source_id, "oldPath": src["path"], "path": path, "tracks": tracks, "token": token}
        return src, probe, snap, plan

    def replacement_preview(self, source_id: str, path: str) -> dict[str, Any]:
        return self._replacement(source_id, path)[3]

    def replace_media(self, source_id: str, path: str, token: str) -> dict[str, Any]:
        src, probe, snap, plan = self._replacement(source_id, path)
        if token != plan["token"]:
            raise CoreError("source-media-plan-stale")
        owned = self._owned(source_id)
        active = self._active_jobs(source_id, owned)
        if active:
            raise CoreError("source-media-active-jobs", n=len(active))
        path = plan["path"]
        where = rootpaths.locate(self.conn, path)
        snapshot = dumps(snap)
        with transaction(self.conn):
            self.conn.execute(
                "UPDATE source SET path=?, path_key=?, file_snapshot=?, root_id=?, rel_path=?, updated_at=?, version=version+1 WHERE id=?",
                (path, path_key(path), snapshot, where[0] if where else None, where[1] if where else None, now_iso(), source_id),
            )
            # The whole container may have extra tracks. Keep the old stream ordinals as asset bindings.
            self.conn.execute("DELETE FROM source_stream WHERE source_id=?", (source_id,))
            self.conn.executemany(INSERT_STREAM, stream_rows(source_id, probe.streams))
            for mid in assets_mod.source_media_files(self.conn, source_id):
                self.conn.execute(
                    "UPDATE media_file SET measurement_snapshot=COALESCE(measurement_snapshot, file_snapshot), path=?, file_snapshot=?, format=? WHERE id=?",
                    (path, snapshot, probe.format_name, mid),
                )
        if self.on_change:
            cs = ChangeSet()
            cs.add("source", source_id)
            for aid in owned["asset"]:
                cs.add("asset", aid)
            self.on_change(cs)
        return {"sourceId": source_id, "path": path, "streamsChanged": (src["file_snapshot"] or {}).get("streams") != snap["streams"]}

    # ------------------------------------------------------------ 删除

    def _owned(self, source_id: str) -> dict[str, list[str]]:
        q = self.conn.execute
        assets = [r[0] for r in q("SELECT id FROM sound_asset WHERE source_id=?", (source_id,))]
        samples = [r[0] for r in q("SELECT id FROM sample WHERE asset_id IN (SELECT id FROM sound_asset WHERE source_id=?)", (source_id,))]
        return {"asset": assets, "sample": samples}

    def _active_jobs(self, source_id: str, owned: dict[str, list[str]]) -> list[str]:
        hits = []
        targets = {k: set(v) for k, v in owned.items()}
        for jid, affects in self.conn.execute("SELECT id, affects FROM job WHERE status IN ('queued', 'running')"):
            a = loads(affects) if affects else {}
            if source_id in a.get("source", []) or any(not ids.isdisjoint(a.get(k, [])) for k, ids in targets.items()):
                hits.append(jid)
        return hits

    def deletion_key(self, source_id: str, *, keep: Iterable[str] | None = None) -> str:
        """冻结可能丢失的资料。释放媒体时保留的采样允许继续编辑，后台测量不改变清单。"""
        key = hashlib.sha256()
        retained = set(keep or ())
        for row in self.conn.execute("SELECT id, version FROM sound_asset WHERE source_id=? ORDER BY id", (source_id,)):
            key.update(dumps(("asset", *row)).encode())
        for sid, version, independent in self.conn.execute(
            "SELECT s.id, s.version, s.independent FROM sample s JOIN sound_asset a ON a.id=s.asset_id"
            " WHERE a.source_id=? AND s.candidate_state=0 ORDER BY s.id", (source_id,),
        ):
            if keep is not None and (independent or sid in retained):
                continue
            key.update(dumps(("sample", sid, version, independent)).encode())
        if keep is None:
            for table in ("text_segment", "sfx_hint", "range_tag", "oped"):
                for row in self.conn.execute(f"SELECT id, version FROM {table} WHERE source_id=? ORDER BY id", (source_id,)):
                    key.update(dumps((table, *row)).encode())
        return key.hexdigest()

    def delete_preview(self, source_id: str) -> dict[str, Any]:
        """确认框列明影响（规格 04 §4.5）。"""
        src = self.get(source_id)
        owned = self._owned(source_id)
        q = self.conn.execute
        count = lambda sql, args: q(sql, args).fetchone()[0]  # noqa: E731
        independent = count(
            "SELECT COUNT(*) FROM sample WHERE independent=1 AND asset_id IN (SELECT id FROM sound_asset WHERE source_id=?)",
            (source_id,))
        return {
            "sourceId": source_id,
            "rootId": src["root_id"],
            "path": src["path"],
            "mediaState": src["media_state"],
            "samples": len(owned["sample"]),
            "independentSamples": independent,
            "generatedAssets": count("SELECT COUNT(*) FROM sound_asset WHERE source_id=? AND origin<>'stream'", (source_id,)),
            "segments": count("SELECT COUNT(*) FROM text_segment WHERE source_id=? AND deleted=0", (source_id,)),
            "hints": count("SELECT COUNT(*) FROM sfx_hint WHERE source_id=? AND deleted=0", (source_id,)),
            "rangeTags": count("SELECT COUNT(*) FROM range_tag WHERE source_id=? AND deleted=0", (source_id,)),
            "oped": count("SELECT COUNT(*) FROM oped WHERE source_id=?", (source_id,)),
            "activeJobs": self._active_jobs(source_id, owned),
        }

    def release_blockers(self, source_id: str, *, adopting: str | None = None) -> tuple[str, ...]:
        """独立化提交时等已有的自动准备，登记前只豁免本任务。"""
        if self.get(source_id)["media_state"] != "available":
            raise CoreError("independ-invalid", reason="media-released", id=source_id)
        active = self._active_jobs(source_id, self._owned(source_id))
        if adopting is not None:
            active = [jid for jid in active if jid != adopting]
        if not active:
            return ()
        if adopting is None:
            background = {r[0] for r in self.conn.execute(
                "SELECT id FROM job WHERE status IN ('queued','running') AND background=1")}
            if all(jid in background for jid in active):
                return tuple(active)
        raise CoreError("source-has-active-jobs", id=source_id, jobs=",".join(active))

    def delete(self, source_id: str, *, release: bool = False, permanent: bool = False) -> dict[str, Any]:
        """删除原片（规格 04 §4.5）。有独立化采样且 ``release``：这些采样、它们的资产（只留独立化切片）、文本层的段、音效提示、区段标签、
        OP/ED、角色与测量都留下，原片记录变成“媒体已释放”（04 §4.8、ARCHITECTURE §4.9）；其余照常删除。
        没有 ``release`` 而有独立化采样 → 拒绝（不静默删掉独立化的采样）；媒体已释放的原片再删除 = 全部删除（确认框写明）。"""
        preview = self.delete_preview(source_id)
        active = preview["activeJobs"]
        if active:
            raise CoreError("source-has-active-jobs", id=source_id, jobs=",".join(active))
        src_state = self.conn.execute("SELECT media_state FROM source WHERE id=?", (source_id,)).fetchone()[0]
        if preview["independentSamples"] and src_state == "available":
            if not release:
                raise CoreError("source-has-independent-samples", id=source_id, n=preview["independentSamples"])
            cs = ChangeSet()
            with removal(self.conn, self.workspace_root, permanent) as remove:
                self.release_slices(source_id, remove, cs)
            if self.on_change:
                self.on_change(cs)
            return {**preview, "released": True, "keptSamples": preview["independentSamples"]}
        owned = self._owned(source_id)
        assets, samples = owned["asset"], owned["sample"]
        library_files: list[str] = []
        with removal(self.conn, self.workspace_root, permanent) as remove:
            x = self.conn.execute
            delete_sample_rows(self.conn, samples)
            x("DELETE FROM visual_binding WHERE owner_type='source' AND owner_id=?", (source_id,))
            media: set[str] = set()
            if assets:
                self._drop_assets(assets, media, deleting_source=True)
            x("DELETE FROM source WHERE id=?", (source_id,))
            # 不再被任何对象引用的媒体文件记录：库内文件（为它生成的音轨与成品）连同文件删除；外部文件只删记录
            self._collect_unreferenced(media, library_files)
            remove(self._library_paths(library_files))
        cs = ChangeSet()
        cs.add("source", source_id)
        for s in samples:
            cs.add("sample", s)
        if self.on_change:
            self.on_change(cs)
        return preview

    def release_slices(self, source_id: str, remove: Callable, cs: ChangeSet) -> None:
        """“媒体已释放”：留下独立化采样与它们的资产（只留切片）、文本层与音素（测音素用的音轨只留记录）、标签、OP/ED、测量；删其余采样与资产、库内整轨；原片文件不碰。"""
        x = self.conn.execute
        # 由调用方在同一个 removal 事务内登记切片、释放媒体，提交后再通知。
        owned = self._owned(source_id)
        keep_samples = dict(x(
            "SELECT s.id,s.asset_id FROM sample s JOIN sound_asset a ON a.id=s.asset_id WHERE s.independent=1 AND a.source_id=?", (source_id,)))
        if not keep_samples:
            raise CoreError("independ-invalid", reason="nothing", id=source_id)
        keep_assets = set(keep_samples.values())
        # 音素属于原素材时间线、和文本层一起留下（所有者 2026-10-12）：测它们用的音轨只留一条记录（和其他留下的一样去掉原存储）
        keep_assets.update(r[0] for r in x(
            "SELECT DISTINCT asset_id FROM measure_run WHERE owner_type='asset_text'"
            " AND asset_id IN (SELECT id FROM sound_asset WHERE source_id=?)", (source_id,)))
        # 轨道区段标签（含可撤销的软删除）依赖该轨的局部时间和映射，不依赖声音文件。
        tag_only = {r[0] for r in x(
            "SELECT DISTINCT t.scope_asset_id FROM range_tag t JOIN sound_asset a ON a.id=t.scope_asset_id"
            " WHERE a.source_id=? AND t.scope='asset'", (source_id,))} - keep_assets
        keep_assets.update(tag_only)
        drop_samples = [s for s in owned["sample"] if s not in keep_samples]
        drop_assets = [a for a in owned["asset"] if a not in keep_assets]
        library_files: list[str] = []
        delete_sample_rows(self.conn, drop_samples)
        # 标签单独引用的轨道只留记录，不能因此留下已删采样的旧切片。
        kept = (dumps(sorted(keep_assets)),)
        detach = "asset_id IN (SELECT value FROM json_each(?)) AND (kind='primary' OR asset_id IN (SELECT value FROM json_each(?)))"
        args = (*kept, dumps(sorted(tag_only)))
        media = {r[0] for r in x(f"SELECT media_file_id FROM asset_storage WHERE {detach}", args)}
        x(f"DELETE FROM asset_storage WHERE {detach}", args)
        # 主存储已在本事务中摘下，磁盘文件尚未动。按播放时的选择复查，失败可完整回滚。
        self._check_kept_slices(source_id)
        x("UPDATE sound_asset SET media_file_id=NULL WHERE id IN (SELECT value FROM json_each(?))", kept)
        if drop_assets:
            self._drop_assets(drop_assets, media, deleting_source=False)
        x("UPDATE source SET media_state='released', updated_at=? WHERE id=?", (now_iso(), source_id))
        self._collect_unreferenced(media, library_files)
        remove(self._library_paths(library_files))
        cs.add("source", source_id)
        for s in owned["sample"]:
            cs.add("sample", s)

    def _check_kept_slices(self, source_id: str) -> None:
        from . import visuals  # visuals imports source discovery through imports.py

        assets = {}
        for sid, aid, start, end, mode in self.conn.execute(
            'SELECT s.id, s.asset_id, s.start, s."end", v.mode FROM sample s JOIN sound_asset a ON a.id=s.asset_id'
            " LEFT JOIN visual_binding v ON v.id=s.visual_binding_id WHERE s.independent=1 AND a.source_id=?", (source_id,),
        ):
            if aid not in assets:
                assets[aid] = assets_mod.get(self.conn, aid)
            assets_mod.locate(self.conn, self.workspace_root, assets[aid], start, end)
            if mode == "materialized_clip":
                binding = visuals.resolve(self.conn, sample_id=sid, root=self.workspace_root)
                if not binding or binding["mode"] != mode:
                    raise CoreError("independ-invalid", reason="sample-changed", id=sid)
                visuals.check_ok(binding)

    # ---------- 删除单条音轨（所有者 2026-11-03：有采样在用的不让删，原混音不能删）

    def _asset_files(self, asset_id: str) -> list[tuple[Path, bool]]:
        """这条音轨的媒体文件：(路径, 是否在素材库里)。"""
        rows = self.conn.execute(
            "SELECT m.path, m.location FROM media_file m WHERE m.id IN"
            " (SELECT media_file_id FROM sound_asset WHERE id=? UNION SELECT media_file_id FROM asset_storage WHERE asset_id=?)",
            (asset_id, asset_id),
        ).fetchall()
        return [((self.workspace_root / r[0]) if r[1] == "library" else Path(r[0]), r[1] == "library") for r in rows]

    def _active_asset_jobs(self) -> set[str]:
        out: set[str] = set()
        for (affects,) in self.conn.execute("SELECT affects FROM job WHERE status IN ('queued', 'running')"):
            out |= set((loads(affects) if affects else {}).get("asset", []))
        return out

    def _phoneme_impact(self, asset_id: str) -> dict[str, int]:
        row = self.conn.execute(
            "SELECT count(DISTINCT r.owner_id),count(c.id),coalesce(sum(r.manual),0)"
            " FROM measure_run r LEFT JOIN phoneme_current c ON c.id=r.id AND c.enabled=1"
            " WHERE r.asset_id=? AND r.kind='alignment'", (asset_id,)).fetchone()
        return {"analyses": row[0], "activeGroups": row[1], "manualVersions": row[2]}

    def asset_delete_preview(self, asset_id: str) -> dict[str, Any]:
        """确认里要写清楚的东西：能不能删、为什么不能、是不是默认轨、会移除多少组语音分析、占多大。"""
        a = self.conn.execute("SELECT source_id, origin FROM sound_asset WHERE id=?", (asset_id,)).fetchone()
        if a is None:
            raise CoreError("asset-not-found", id=asset_id)
        samples = self.conn.execute("SELECT COUNT(*) FROM sample WHERE asset_id=?", (asset_id,)).fetchone()[0]
        reason = None
        if a["origin"] == "stream":
            reason = "asset-stream"
        elif samples:
            reason = "asset-samples"
        elif asset_id in self._active_asset_jobs():
            reason = "asset-jobs"
        return {
            "assetId": asset_id,
            "sourceId": a["source_id"],
            "deletable": reason is None,
            "reason": reason,
            "samples": samples,
            "defaults": [r[0] for r in self.conn.execute("SELECT role FROM default_track WHERE asset_id=? ORDER BY role", (asset_id,))],
            **self._phoneme_impact(asset_id),
            "bytes": sum(p.stat().st_size for p, lib in self._asset_files(asset_id) if lib and p.is_file()),
        }

    def unused_assets(self) -> list[dict[str, Any]]:
        """没有采样在用、也不是默认轨的音轨与成品（重复分离、删掉采样后留下的成品），给存储页清理。媒体已释放的原素材不列（它的音轨只留记录）。"""

        active = self._active_asset_jobs()
        out = []
        for r in self.conn.execute(
            "SELECT a.id, a.source_id, s.work, s.episode, s.path, s.duration FROM sound_asset a JOIN source s ON s.id=a.source_id"
            " WHERE a.origin<>'stream' AND s.media_state='available'"
            " AND NOT EXISTS (SELECT 1 FROM sample WHERE asset_id=a.id) AND NOT EXISTS (SELECT 1 FROM default_track WHERE asset_id=a.id)"
            " ORDER BY a.created_at"
        ).fetchall():
            if r["id"] in active:
                continue
            a = assets_mod.get(self.conn, r["id"])
            files = self._asset_files(r["id"])
            out.append({
                "assetId": r["id"], "sourceId": r["source_id"], "sourceName": source_display_name(r["work"], r["episode"], r["path"]),
                "origin": a["origin"], "model": (a["production"] or {}).get("model"), "stem": a["stem_name"], "createdAt": a["created_at"],
                "bytes": sum(p.stat().st_size for p, lib in files if lib and p.is_file()),
                **self._phoneme_impact(r["id"]),
                "fileMissing": any(not p.exists() for p, _lib in files),
            })
        return out

    def delete_assets(self, ids: list[str], *, permanent: bool = False) -> dict[str, Any]:
        """删除音轨（不可撤销，确认由调用方做）：连带该轨测量的版本与区段标签，其他轨上的历史不会自动采用；是默认轨就取消默认（不自动换一条）；
        素材库里的文件一起删，外部文件只删记录。其中一条不能删 → 整批不动。"""
        ids = list(dict.fromkeys(ids))
        if not ids:
            return {"deleted": 0, "bytes": 0, "filesLeft": 0}
        sources: set[str] = set()
        total = 0
        for aid in ids:
            pv = self.asset_delete_preview(aid)
            if not pv["deletable"]:
                raise CoreError("asset-not-deletable", id=aid, reason=pv["reason"])
            sources.add(pv["sourceId"])
            total += pv["bytes"]
        library_files: list[str] = []
        with removal(self.conn, self.workspace_root, permanent) as remove:
            media: set[str] = set()
            self._drop_assets(ids, media, deleting_source=False)
            self._collect_unreferenced(media, library_files)
            remove(self._library_paths(library_files))
        cs = ChangeSet()
        for aid in ids:
            cs.add("asset", aid)
        for sid in sources:
            cs.add("source", sid)
        if self.on_change:
            self.on_change(cs)
        return {"deleted": len(ids), "bytes": total, "filesLeft": 0}

    def _drop_assets(self, ids: list[str], media: set[str], *, deleting_source: bool) -> None:
        """只改事务内引用。整个原片删除时先断开待删资产自身的输入链。"""
        x = self.conn.execute
        selected = (dumps(ids),)
        assets = "(SELECT value FROM json_each(?))"
        link = "id" if deleting_source else "input_asset_id"
        media.update(r[0] for r in x(f"SELECT media_file_id FROM sound_asset WHERE id IN {assets} AND media_file_id IS NOT NULL", selected))
        media.update(r[0] for r in x(f"SELECT media_file_id FROM asset_storage WHERE asset_id IN {assets}", selected))
        x(f"DELETE FROM measure_head WHERE run_id IN (SELECT id FROM measure_run WHERE asset_id IN {assets})", selected)
        x(f"DELETE FROM measure_run WHERE asset_id IN {assets}", selected)
        x(f"DELETE FROM range_tag WHERE scope_asset_id IN {assets}", selected)
        x(f"DELETE FROM default_track WHERE asset_id IN {assets}", selected)
        x(f"UPDATE sound_asset SET input_asset_id=NULL WHERE {link} IN {assets}", selected)  # 拿它加工出来的成品留下，只断开来源
        x(f"DELETE FROM sound_asset WHERE id IN {assets}", selected)

    def _collect_unreferenced(self, media: set[str], library_files: list[str]) -> None:
        x = self.conn.execute
        for mid in media:
            still = x(
                "SELECT (SELECT COUNT(*) FROM sound_asset WHERE media_file_id=?) + (SELECT COUNT(*) FROM asset_storage WHERE media_file_id=?)"
                " + (SELECT COUNT(*) FROM visual_binding WHERE media_file_id=?)",
                (mid, mid, mid),
            ).fetchone()[0]
            if still:
                continue
            row = x("SELECT path, location FROM media_file WHERE id=?", (mid,)).fetchone()
            if row is not None and row[1] == "library":
                library_files.append(row[0])
            x("DELETE FROM media_file WHERE id=?", (mid,))

    def _library_paths(self, paths: list[str]) -> list[Path]:
        if not paths:
            return []
        from .storage_review import file_key, registered
        from ..store.workspace import Workspace
        protected = registered(self.conn, Workspace(self.workspace_root))
        return [checked(self.workspace_root / "Library", self.workspace_root / rel)
                for rel in paths if file_key(self.workspace_root / rel) not in protected]
