"""区间解码（规格 16 R20.2、R21.1、R21.5；ARCHITECTURE §10.3）：只读需要的区间，逐样本等于整段解码的对应样本。

时间口径：一条音频流的“文件秒” t 对应第 round(t × 采样率) 个样本，样本 0 = 从头解码得到的第一个样本
（MP3 的编码延迟已由解码器按 LAME/Xing 头去掉）。

定位策略（AAC 感知噪声重建差异见 ROADMAP L89）：
- WAV、FLAC：按时间基定位 → **直接定位**；
- MP3：从目标前 2 秒起解码再丢弃（预滚）后逐样本正确 → **预滚定位**；
- MKV（时间戳只到毫秒）里的 FLAC 偏 ±19 个样本、M4A/AAC 偏上百个样本 → **帧索引定位**：
  整条流解码一次，记下每一帧的时间戳与它在整段里的确切样本序号（缓存在 ``Data/Cache/FrameIndex``，可重建；
  文件大小或修改时间变了就失效）；读区间时从目标前 2 秒的那一帧起解码（不让 ffmpeg 修剪），
  从原生帧读出实际输出的第一帧时间戳，查索引得到它的确切样本序号，再精确裁切。
"""

from __future__ import annotations

import hashlib
import os
from contextlib import closing
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ottosmasher.core.errors import CoreError

from .native import av

PREROLL = 2.0
DIRECT_FORMATS = {"wav", "flac", "aiff", "w64", "caf"}


@dataclass(frozen=True)
class StreamRef:
    """要解码的一条音频流。"""

    path: str
    ordinal: int
    sample_rate: int
    channels: int
    codec: str | None
    format_name: str | None

    @property
    def method(self) -> str:
        fmts = set((self.format_name or "").split(","))
        codec = self.codec or ""
        if fmts & DIRECT_FORMATS and (codec.startswith("pcm_") or codec in ("flac", "alac")):
            return "direct"
        if "mp3" in fmts and codec == "mp3":
            return "preroll"
        return "indexed"


# ---------------------------------------------------------------- 帧索引


@dataclass(frozen=True)
class FrameIndex:
    pts_time: np.ndarray  # float64，每帧的时间戳（秒）
    start: np.ndarray  # int64，每帧第一个样本在整段里的序号
    total: int  # 整条流的样本数

    def frame_at_or_before(self, sample: int) -> int:
        return max(0, int(np.searchsorted(self.start, sample, side="right")) - 1)

    def sample_of_pts(self, pts: float, sample_rate: int, frame_samples: int) -> int:
        """首帧时间戳与长度 → 首个实际输出样本的序号。

        Opus 中途启动解码器会再次丢弃 pre-skip，首帧只剩后半段；索引来自整条解码，
        对应帧却是完整的。用帧长差恢复起点，不能把缩短后的首帧仍放在索引帧首。
        输出首帧的时间戳是“第一个保留样本”的时间：按每帧“帧首 + 丢掉的样本”比对找帧；
        只按帧首找时，pre-skip（常见 312 样本）大于半帧（10 ms 及更短的帧）会错到下一帧。
        """
        n = np.diff(self.start, append=self.total)
        kept = np.where(n >= frame_samples, self.pts_time + (n - frame_samples) / sample_rate, np.inf)  # 比首帧短的帧不可能是它
        k = int(np.argmin(np.abs(kept - pts)))
        nk = int(n[k])
        if abs(kept[k] - pts) > 0.5 * max(nk, 1) / sample_rate or not 0 < frame_samples <= nk:
            raise CoreError("decode-misaligned", pts=pts)
        return int(self.start[k]) + nk - frame_samples


def _index_path(cache: Path, ref: StreamRef) -> Path:
    st = os.stat(ref.path)
    key = hashlib.sha256(f"av9|{os.path.abspath(ref.path)}|{st.st_size}|{st.st_mtime_ns}|{ref.ordinal}".encode()).hexdigest()[:24]
    return cache / "FrameIndex" / f"{key}.npz"


def audio_frames(ref: StreamRef, seek: float = 0):
    """Yield stream PTS, first-stream PTS and packed float PCM. No rate change."""
    try:
        with av.open(ref.path, timeout=60) as f:
            stream = f.streams.audio[ref.ordinal]
            origin = float((stream.start_time or 0) * stream.time_base)
            if seek > 0:
                f.seek(int(seek / stream.time_base), stream=stream)
            converter = av.AudioResampler(format="flt")
            for frame in f.decode(stream):
                if frame.sample_rate != ref.sample_rate or frame.layout.nb_channels != ref.channels:
                    raise ValueError("audio stream parameters changed")
                pts = frame.time
                if pts is None:
                    raise ValueError("frame without timestamp")
                converted = converter.resample(frame)
                if len(converted) != 1 or converted[0].samples != frame.samples:
                    raise ValueError("unexpected resampling")
                yield pts, origin, converted[0].to_ndarray().reshape(-1, ref.channels)
    except (av.FFmpegError, OSError, ValueError, IndexError) as e:
        raise CoreError("decode-failed", path=ref.path, detail=str(e)[-300:]) from e


def build_index(ref: StreamRef) -> FrameIndex:
    pts, counts = [], []
    for t, _, chunk in audio_frames(ref):
        pts.append(t)
        counts.append(len(chunk))
    if not pts:
        raise CoreError("decode-failed", path=ref.path, detail="no-frames")
    c = np.asarray(counts, dtype=np.int64)
    start = np.concatenate([[0], np.cumsum(c)[:-1]]).astype(np.int64)
    return FrameIndex(np.asarray(pts, dtype=np.float64), start, int(c.sum()))


def frame_index(ref: StreamRef, cache: Path) -> FrameIndex:
    p = _index_path(cache, ref)
    if p.is_file():
        with np.load(p) as z:
            return FrameIndex(z["pts_time"], z["start"], int(z["total"]))
    idx = build_index(ref)
    save_index(ref, cache, idx)
    return idx


def save_index(ref: StreamRef, cache: Path, idx: FrameIndex) -> None:
    """原子写入（并发构建时后写的覆盖先写的，读者只会看到完整文件）。峰值生成时顺带建的索引也走这里。"""
    p = _index_path(cache, ref)
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_name(p.name + f".{os.getpid()}.tmp.npz")
    np.savez_compressed(tmp, pts_time=idx.pts_time, start=idx.start, total=np.int64(idx.total))  # 帧大小几乎都一样，压缩后很小
    os.replace(tmp, p)


# ---------------------------------------------------------------- 解码


def _read(ref: StreamRef, seek: float, end: int | None, idx: FrameIndex | None = None) -> tuple[np.ndarray, int]:
    chunks = []
    first = None
    count = 0
    with closing(audio_frames(ref, seek)) as frames:
        for pts, origin, x in frames:
            if first is None:
                first = (idx.sample_of_pts(pts, ref.sample_rate, len(x)) if idx is not None
                         else round((pts - origin) * ref.sample_rate))
            chunks.append(x)
            count += len(x)
            if end is not None and first + count >= end:
                break
    if first is None:
        raise CoreError("decode-failed", path=ref.path, detail="no-frames")
    return np.concatenate(chunks), first


def decode_frames(ref: StreamRef, a: int, b: int, *, cache: Path) -> np.ndarray:
    """样本区间 [a, b) → float32 数组 (帧数, 声道)。越出流尾报错，不补零。"""
    if not (0 <= a < b):
        raise CoreError("range-invalid", reason="empty", start=a, end=b, duration=None)
    sr = ref.sample_rate
    need = b - a
    method = ref.method
    if method in ("direct", "preroll"):
        pre = 0 if method == "direct" else int(round(PREROLL * sr))
        s0 = max(0, a - pre)
        seek = s0 / sr
        pcm, first = _read(ref, seek, b)
    else:
        idx = frame_index(ref, cache)
        if b > idx.total:
            raise CoreError("range-invalid", reason="out-of-bounds", start=a / sr, end=b / sr, duration=idx.total / sr)
        k = idx.frame_at_or_before(max(0, a - int(round(PREROLL * sr))))
        pcm, first = _read(ref, float(idx.pts_time[k]), b, idx)
        if first > a:
            # 容器把定位放到了目标之后（极少见）：从头解码，不猜
            pcm, first = _read(ref, 0.0, b, idx)
    off = a - first
    seg = pcm[off : off + need]
    if off < 0 or len(seg) != need:
        raise CoreError("range-invalid", reason="out-of-bounds", start=a / sr, end=b / sr, duration=None)
    return np.ascontiguousarray(seg)


def decode_range(ref: StreamRef, start: float, end: float, *, cache: Path) -> np.ndarray:
    """文件秒区间 [start, end) → 样本 [round(start·sr), round(end·sr))。"""
    sr = ref.sample_rate
    return decode_frames(ref, int(round(start * sr)), int(round(end * sr)), cache=cache)


def decode_all(ref: StreamRef) -> np.ndarray:
    """从头解码整条流（测试的对照、峰值生成）。"""
    return _read(ref, 0, None)[0]
