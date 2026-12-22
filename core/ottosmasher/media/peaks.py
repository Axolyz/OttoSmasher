"""波形峰值（规格 05 §5.3.2、16 R22.10；ARCHITECTURE §10.2）。

- 生成：整条流从头解码一次（流式读取，不在内存里放整段 PCM），每 ``BUCKET`` 个样本记一对 (最小, 最大)（各声道合并）；
  缓存存 8 位整数（最小值向下、最大值向上取整，画出来的包络不会比真实的小）：24 分钟一条音轨约 0.54 MB（所有者 2026-10-07：每条 ≈0.5 MB）；
  结果缓存在 ``Data/Cache/Peaks``（可清理、可重建），键 = 文件路径 + 大小 + 修改时间 + 第几条音频流，同一文件的资产共用。
- 查询：任意区间、按请求的点数（上限 ``MAX_POINTS``）把桶合并成不多于该点数的 (最小, 最大) 序列。
  峰值只做显示，不参与任何计算。
"""

from __future__ import annotations

import hashlib
import os
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from ottosmasher.core.errors import CoreError

from .native import operation
from .decode import audio_frames, FrameIndex, StreamRef, save_index

BUCKET = 256
MAX_POINTS = 32000


@dataclass(frozen=True)
class Peaks:
    sample_rate: int
    bucket: int
    frames: int  # 整条流的样本数（帧数）
    mins: np.ndarray  # float32，每桶最小值
    maxs: np.ndarray  # float32，每桶最大值

    def query(self, start: float, end: float, points: int) -> dict[str, object]:
        """[start, end) 秒 → 不多于 points 个 (最小, 最大)；越界报错。"""
        dur = self.frames / self.sample_rate
        if not (0 <= start < end) or end > dur + 1.0 / self.sample_rate:
            raise CoreError("range-invalid", reason="out-of-bounds", start=start, end=end, duration=dur)
        points = max(1, min(int(points), MAX_POINTS))
        b0 = int(start * self.sample_rate) // self.bucket
        b1 = min(len(self.mins), -(-int(round(end * self.sample_rate)) // self.bucket))
        n = max(1, b1 - b0)
        group = -(-n // points)  # 每个输出点合并几个桶
        edges = np.arange(b0, b1, group)
        mins = np.minimum.reduceat(self.mins[b0:b1], edges - b0) if n else np.zeros(0, np.float32)
        maxs = np.maximum.reduceat(self.maxs[b0:b1], edges - b0) if n else np.zeros(0, np.float32)
        return {
            "start": b0 * self.bucket / self.sample_rate,
            "step": group * self.bucket / self.sample_rate,
            "min": mins.astype("<f4").tobytes(),
            "max": maxs.astype("<f4").tobytes(),
            "count": int(len(mins)),
        }


def cache_path(cache: Path, ref: StreamRef) -> Path:
    st = os.stat(ref.path)
    key = hashlib.sha256(
        f"peaks3|{os.path.abspath(ref.path)}|{st.st_size}|{st.st_mtime_ns}|{ref.ordinal}|{BUCKET}".encode()
    ).hexdigest()[:24]
    return cache / "Peaks" / f"{key}.npz"


def load(cache: Path, ref: StreamRef) -> Peaks | None:
    p = cache_path(cache, ref)
    if not p.is_file():
        return None
    with np.load(p) as z:
        return Peaks(int(z["sample_rate"]), int(z["bucket"]), int(z["frames"]), _dequant(z["mins"]), _dequant(z["maxs"]))


Q = 127.0


def _quant(x: np.ndarray, up: bool) -> np.ndarray:
    q = np.ceil(x * Q) if up else np.floor(x * Q)
    return np.clip(q, -128, 127).astype(np.int8)


def _dequant(q: np.ndarray) -> np.ndarray:
    return (q.astype(np.float32) / Q) if q.dtype == np.int8 else q.astype(np.float32)


def build(ref: StreamRef, cache: Path, *, on_proc: Callable | None = None) -> Peaks:
    """One streaming pass over native frames for peaks and exact sample offsets."""
    indexed = ref.method == "indexed"
    pts, counts = [], []
    mins: list[np.ndarray] = []
    maxs: list[np.ndarray] = []
    carry = np.zeros((0, ref.channels), dtype=np.float32)
    frames = 0
    with operation(on_proc) as task:
        for t, _, x in audio_frames(ref):
            task.check()
            if indexed:
                pts.append(t)
                counts.append(len(x))
            frames += len(x)
            x = np.concatenate([carry, x]) if len(carry) else x
            whole = len(x) - len(x) % BUCKET
            if whole:
                blocks = x[:whole].reshape(-1, BUCKET * ref.channels)
                mins.append(blocks.min(axis=1))
                maxs.append(blocks.max(axis=1))
            carry = x[whole:]
    if indexed and counts and sum(counts) == frames and all(x == x for x in pts):
        c = np.asarray(counts, dtype=np.int64)
        save_index(ref, cache, FrameIndex(np.asarray(pts), np.concatenate([[0], np.cumsum(c)[:-1]]).astype(np.int64), frames))
    if len(carry):
        mins.append(carry.min(keepdims=True).reshape(1))
        maxs.append(carry.max(keepdims=True).reshape(1))
    pk = Peaks(
        ref.sample_rate,
        BUCKET,
        frames,
        np.concatenate(mins).astype(np.float32) if mins else np.zeros(0, np.float32),
        np.concatenate(maxs).astype(np.float32) if maxs else np.zeros(0, np.float32),
    )
    out = cache_path(cache, ref)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + f".{os.getpid()}.tmp.npz")
    qmin, qmax = _quant(pk.mins, up=False), _quant(pk.maxs, up=True)
    np.savez(tmp, sample_rate=pk.sample_rate, bucket=pk.bucket, frames=pk.frames, mins=qmin, maxs=qmax)
    os.replace(tmp, out)
    return Peaks(pk.sample_rate, pk.bucket, pk.frames, _dequant(qmin), _dequant(qmax))
