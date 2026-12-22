"""单集台词端点筛查（DECISIONS §3）。数值是听审线索，不能据此直接移动边界。"""

from __future__ import annotations

from itertools import chain
from collections.abc import Callable
from typing import Any

import numpy as np

from ..media.native import av, audio_layout, operation

RATE = 16000
HOP = 160
WINDOW = 400
PROFILE = "speech-250-4500-rms25-hop10-v1"
LEVEL = {"all": 0, "wide": 1, "normal": 2, "strong": 3}


def measure(path: str, ordinal: int, register: Callable[[Any], None]) -> bytes:
    """顺序解码一条完整音频流。每 10 ms 一个居中 25 ms 窗，存为 0.1 dBFS 小端 int16。"""
    def blocks():
        with operation(register) as task, av.open(path, timeout=60) as f:
            stream = f.streams.audio[ordinal]
            c = stream.codec_context
            graph = av.filter.Graph()
            graph.link_nodes(
                graph.add_abuffer(sample_rate=c.sample_rate, format=c.format, layout=audio_layout(c), time_base=stream.time_base),
                graph.add("highpass", "f=250"), graph.add("lowpass", "f=4500"),
                graph.add("aformat", f"sample_fmts=flt:sample_rates={RATE}:channel_layouts=mono"),
                graph.add("abuffersink"))
            graph.configure()
            for frame in chain(f.decode(stream), [None]):
                task.check()
                graph.push(frame)
                while True:
                    try:
                        yield graph.pull().to_ndarray().tobytes()
                    except (av.error.BlockingIOError, av.error.EOFError):
                        break

    frames = bytearray()
    pad = (WINDOW - HOP) // 2
    rest = bytes(pad * 4)
    for block in chain(blocks(), [b""]):
        data = rest + (block or bytes((pad + HOP - 1) * 4))
        samples = np.frombuffer(data, "<f4")
        if len(samples) >= WINDOW:
            windows = np.lib.stride_tricks.sliding_window_view(samples, WINDOW)[::HOP]
            db = 10 * np.log10(np.maximum(1e-12, np.mean(np.square(windows), axis=1)))
            if not np.isfinite(db).all():
                raise ValueError("non-finite waveform")
            frames.extend(np.rint(db * 10).astype("<i2").tobytes())
            rest = data[len(windows) * HOP * 4:]
    if not frames:
        raise ValueError("empty waveform")
    return bytes(frames)


def _run(mask: np.ndarray) -> int:
    """从端点起连续成立的帧数。"""
    return int(np.argmin(mask)) if mask.size and not mask.all() else len(mask)


def boundary(db: np.ndarray, at: float, other: float, head: bool) -> dict[str, Any] | None:
    """两个参数都是文件秒。向句内量空白，向句外量连续过界的声音（最多 500 ms）。"""
    if at < 0 or at > len(db) / 100:
        return None
    i = round(at * 100)
    j = min(len(db), max(0, round(other * 100)))
    local = db[max(0, i - 500): i + 500]
    floor = float(np.partition(local, int(len(local) * 0.15))[int(len(local) * 0.15)])
    threshold = max(-46.0, min(-34.0, floor + 14.0))
    inside = db[i:j] if head else db[j:i][::-1]
    if not len(inside):
        return None
    outside = db[max(0, i - 50):i][::-1] if head else db[i:i + 50]
    quiet = _run(inside < threshold)
    active = _run(inside >= threshold - 4)
    spill = _run(outside >= threshold - 4)
    return {"floorDb": round(floor, 1), "thresholdDb": round(threshold, 1),
            "insideDb": round(float(inside[:5].max()), 1),
            "outsideDb": round(float(outside[:5].max()), 1) if len(outside) else None,
            "quietMs": 10 * quiet, "outsideMs": 10 * spill, "activeMs": 10 * active,
            "silent": quiet == len(inside)}


def classify(edge: dict[str, Any] | None, gap: int | None) -> tuple[str, int]:
    """按最强证据分档。相邻句的声音也可能越过边界，保留原始证据。"""
    if edge is None:
        return "unchecked", 0
    if edge["silent"]:
        return "quiet", 3
    pad = edge["quietMs"]
    spill = min(edge["outsideMs"], edge["activeMs"])
    if spill >= 20:
        if gap is not None and gap < 40:
            # 非重叠的接话可能把一句的尾音划给下一句，优先复听。实际重叠沿用原分档。
            if gap >= 0:
                return "shared", 3
            return "shared", 2 if spill >= 60 else 1
        return "cut", 3 if spill >= 80 else 2 if spill >= 40 else 1
    # 爆破、音节间的短暂低谷可能刚好压在边界上。单侧证据不足以认定连续截音。
    if edge["outsideMs"] >= 40 and (gap is None or gap >= 80):
        return "outside", 3 if pad >= 300 else 2
    if pad >= 80:
        return "padding", 3 if pad >= 300 else 2 if pad >= 150 else 1
    return "clear", 0


def suggest(db: np.ndarray, at: float, other: float, head: bool, edge: dict[str, Any], reason: str) -> float | None:
    """给孤立端点建议文件秒。只认连续的强信号和完整静音，保留 50 ms 余量（DECISIONS §3）。"""
    i, j = round(at * 100), round(other * 100)
    inside = db[i:j] if head else db[j:i][::-1]
    outside = db[:i][::-1] if head else db[i:]
    threshold = edge["thresholdDb"]
    if reason == "padding" and edge["quietMs"] >= 150:
        n = edge["quietMs"] // 10
        # 微弱起音在连续有声门槛以上时也不能剪。声音要在本句内真正开始。
        quiet = inside[:n]
        voice = inside[n:n + 8]
        if len(outside) < 5 or np.any(outside[:5] >= threshold - 4):
            return None
        delta = n - 5
    elif reason == "cut" and min(edge["activeMs"], edge["outsideMs"]) >= 80 and edge["outsideMs"] < 500:
        n = edge["outsideMs"] // 10
        quiet = outside[n:n + 5]
        voice = outside[:n]
        if np.any(inside[:8] < threshold):
            return None
        delta = -n - 5
    else:
        return None
    if len(quiet) < 5 or np.any(quiet >= threshold - 4) or len(voice) < 8 or np.any(voice < threshold):
        return None
    return (i + (delta if head else -delta)) / 100
