"""媒体探测（规格 05 §5.1、ARCHITECTURE §4.1）：libavformat → 流列表 + 文件快照。

- 音频流按“第几条音频流”编号（``ordinal`` 从 0 起，与 ffmpeg ``-map 0:a:N`` 一致；mpv 的 ``aid`` = ordinal + 1）；
- 音频文件里的封面图（``disposition.attached_pic``）记为视频流但标 ``is_attached_pic``，不算视频；
- 流时长依次取 ``duration`` → ``duration_ts × time_base`` → Matroska 的 ``DURATION`` 标签 → 扫描该流的包时间戳（最后一包结束 − 第一包开始，
  只读容器、不解码；KF08 这类没有时长标签的片源）；都没有就是未知（None），不拿容器时长冒充；
- 文件快照（取代内容指纹，QUESTIONS D3）：大小 + 修改时间 + 流签名，不读内容、不算哈希。
"""

from __future__ import annotations

import os
import re
from dataclasses import asdict, dataclass, replace
from fractions import Fraction
from pathlib import Path
from typing import Any

from ottosmasher.core.errors import CoreError

from .native import av

PROBE_TIMEOUT = 60.0


@dataclass(frozen=True)
class Stream:
    kind: str  # "audio" / "video"
    ordinal: int  # 同类流里的序号（从 0 起；封面图也占视频序号）
    container_index: int
    codec: str | None
    sample_rate: int | None
    channels: int | None
    bit_depth: int | None
    language: str | None
    title: str | None
    start_time: float | None
    duration: float | None
    is_attached_pic: bool = False


@dataclass(frozen=True)
class Probe:
    format_name: str | None
    format_duration: float | None
    streams: tuple[Stream, ...]

    @property
    def audio(self) -> list[Stream]:
        return [s for s in self.streams if s.kind == "audio"]

    @property
    def video(self) -> list[Stream]:
        """真正的视频流（不含封面图）。"""
        return [s for s in self.streams if s.kind == "video" and not s.is_attached_pic]


def _num(v: Any) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if f == f else None  # NaN → None


def _int(v: Any) -> int | None:
    try:
        i = int(v)
    except (TypeError, ValueError):
        return None
    return i if i > 0 else None


_HMS = re.compile(r"^(\d+):(\d{2}):(\d{2}(?:\.\d+)?)$")


def _stream_duration(s: dict[str, Any]) -> float | None:
    d = _num(s.get("duration"))
    if d is not None:
        return d
    ts, tb = s.get("duration_ts"), s.get("time_base")
    if ts is not None and tb:
        try:
            return float(int(ts) * Fraction(tb))
        except (ValueError, ZeroDivisionError):
            pass
    tags = {k.upper(): v for k, v in (s.get("tags") or {}).items()}
    m = _HMS.match(str(tags.get("DURATION", "")).strip())
    if m:
        return int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))
    return None


def parse(data: dict[str, Any]) -> Probe:
    counters = {"audio": 0, "video": 0}
    streams: list[Stream] = []
    for s in data.get("streams", []):
        kind = s.get("codec_type")
        if kind not in counters:
            continue
        tags = {k.lower(): v for k, v in (s.get("tags") or {}).items()}
        lang = tags.get("language")
        streams.append(
            Stream(
                kind=kind,
                ordinal=counters[kind],
                container_index=int(s.get("index", 0)),
                codec=s.get("codec_name"),
                sample_rate=_int(s.get("sample_rate")),
                channels=_int(s.get("channels")),
                bit_depth=_int(s.get("bits_per_raw_sample")) or _int(s.get("bits_per_sample")),
                language=None if lang in (None, "", "und") else str(lang),
                title=tags.get("title") or None,
                start_time=_num(s.get("start_time")),
                duration=_stream_duration(s),
                is_attached_pic=bool((s.get("disposition") or {}).get("attached_pic")),
            )
        )
        counters[kind] += 1
    fmt = data.get("format") or {}
    return Probe(fmt.get("format_name"), _num(fmt.get("duration")), tuple(streams))


def probe(path: str | Path, *, scan_audio_packets: bool = True) -> Probe:
    p = Path(path)
    if not p.is_file():
        raise CoreError("file-missing", path=str(p))
    try:
        with av.open(str(p), timeout=PROBE_TIMEOUT) as f:
            # Preserve the six decimal places used in existing ffprobe snapshots.
            records = []
            for stream in f.streams:
                if stream.type not in ("audio", "video"):
                    continue
                c = stream.codec_context
                codec = c.codec.canonical_name if c else None
                bits = c.bits_per_raw_sample if c else None
                if not bits and codec and (match := re.match(r"pcm_[suf](\d+)", codec)):
                    bits = int(match[1])
                records.append(dict(index=stream.index, codec_type=stream.type, codec_name=codec,
                                    sample_rate=getattr(c, "sample_rate", None), channels=getattr(c, "channels", None),
                                    bits_per_raw_sample=bits, tags=stream.metadata,
                                    start_time=None if stream.start_time is None else round(float(stream.start_time * stream.time_base), 6),
                                    duration=None if stream.duration is None else round(float(stream.duration * stream.time_base), 6),
                                    disposition={"attached_pic": bool(stream.disposition & av.stream.Disposition.attached_pic)}))
            pr = parse({"streams": records, "format": {"format_name": f.format.name,
                        "duration": None if f.duration is None else f.duration / av.time_base}})
    except (av.FFmpegError, OSError, ValueError, TypeError) as e:
        raise CoreError("media-probe-failed", path=str(p), detail=str(e)[-300:]) from e
    streams = tuple(
        replace(s, duration=packet_duration(p, s))
        if s.duration is None and not s.is_attached_pic and (s.kind != "audio" or scan_audio_packets)
        else s
        for s in pr.streams
    )
    return replace(pr, streams=streams)


def packet_duration(path: Path, s: Stream) -> float | None:
    """扫描一条流的包时间戳得到时长（最后一包结束 − 第一包开始）；读不出就是未知。"""
    first = end = None
    try:
        with av.open(str(path), timeout=PROBE_TIMEOUT) as f:
            for packet in f.demux(f.streams[s.container_index]):
                if packet.pts is None:
                    continue
                pts = float(packet.pts * packet.time_base)
                stop = pts + float((packet.duration or 0) * packet.time_base)
                first = pts if first is None else min(first, pts)
                end = stop if end is None else max(end, stop)
    except (av.FFmpegError, OSError, ValueError, IndexError):
        return None
    if first is None or end is None or end <= first:
        return None
    return end - first


# ---------------------------------------------------------------- 文件快照


def stream_signature(pr: Probe) -> list[list[Any]]:
    """各音频/视频流的编解码、采样率、声道、时长（毫秒取整，避免浮点噪声）。"""
    return [
        [s.kind, s.codec, s.sample_rate, s.channels, None if s.duration is None else round(s.duration * 1000)]
        for s in pr.streams
        if not s.is_attached_pic
    ]


def snapshot(path: str | Path, pr: Probe) -> dict[str, Any]:
    st = os.stat(path)
    return {"size": st.st_size, "mtime_ns": st.st_mtime_ns, "streams": stream_signature(pr)}


def check_unchanged(path: str | Path, snap: dict[str, Any]) -> None:
    """播放、导出、处理、测量前核对：文件缺失或大小/修改时间变了 → 报错（不替换、不回退）。

    只看 stat（不重新探测）；流签名用于重新定位时向用户说明差异。
    """
    try:
        st = os.stat(path)
    except FileNotFoundError:
        raise CoreError("file-missing", path=str(path)) from None
    changed = [k for k, v in (("size", st.st_size), ("mtime_ns", st.st_mtime_ns)) if snap.get(k) != v]
    if changed:
        raise CoreError("source-changed", path=str(path), what=",".join(changed))


def stream_dict(s: Stream) -> dict[str, Any]:
    return asdict(s)
