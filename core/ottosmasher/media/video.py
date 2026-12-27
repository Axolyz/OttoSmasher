"""视频片段（规格 12 §12.5、16 R21.9、S7；ARCHITECTURE §10.3）：按“输出帧 → 源时间”的函数逐帧取**最近的源帧**，不插帧、不做光流。

- 源帧：libavcodec 按区间解码（原生帧时间戳），按时间顺序流式读取；
  输出帧需要的源时间单调不减时（原声、同映射变速）一边读一边选，内存只放两帧；循环动画先整段读进内存（很短）。
- 超出视频流范围的输出帧补黑帧（调用方在完成提示里说明，不移动音频）。
- 编码：默认 H.264（yuv420p，OpenH264）+ AAC 256k，MP4；可选高质量中间编码 ProRes 422 HQ + PCM 24-bit（MOV）。宽高补成偶数。
- 帧数 = ⌈时长 × 帧率⌉，输出按音频时长截断：时长与音频一致（不加 -shortest，避免截掉音频）。帧率写成分数（24000/1001）。
"""

from __future__ import annotations

import math
from contextlib import ExitStack, closing
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

import numpy as np

from ottosmasher.core.errors import CoreError

from .native import av, audio_layout, operation


@dataclass(frozen=True)
class VideoInfo:
    width: int
    height: int
    fps: float
    start: float  # 第一帧的时间（流时间，秒）
    end: float  # 最后一帧之后（start + 时长）


def info(path: str, ordinal: int = 0) -> VideoInfo:
    """视频流（或图片）的尺寸、帧率、起止。"""
    try:
        with av.open(path, timeout=60) as f:
            v = f.streams.video[ordinal]
            fps = next((float(r) for r in (v.average_rate, v.base_rate) if r and 0 < float(r) < 1000), 30.0)
            start = float((v.start_time or 0) * v.time_base)
            dur = float(v.duration * v.time_base) if v.duration is not None else (
                f.duration / av.time_base if f.duration is not None else 1 / fps)
            return VideoInfo(v.codec_context.width, v.codec_context.height, fps, start, start + dur)
    except (av.FFmpegError, OSError, IndexError, ValueError) as e:
        raise CoreError("video-probe-failed", path=path, detail=str(e)[:300]) from e


def _reader(path: str, ordinal: int, a: float, b: float, w: int, h: int, task) -> Iterator[tuple[float, np.ndarray]]:
    with av.open(path, timeout=60) as f:
        stream = f.streams.video[ordinal]
        if a > 0:
            f.seek(int(a / stream.time_base), stream=stream)
        for frame in f.decode(stream):
            task.check()
            if frame.time is None:
                raise ValueError("missing video timestamp")
            if frame.time < a:
                continue
            if frame.time >= b:
                break
            yield frame.time, frame.to_ndarray(format="rgb24", width=w, height=h, interpolation="BICUBIC")


def rate_text(fps: float) -> str:
    """帧率写成分数（23.976 → 24000/1001），容器里的帧率才干净。"""
    return str(Fraction(fps).limit_denominator(1001))


def frame_count(duration: float, fps: float) -> int:
    """要生成的画面帧数：向上取整，最后按音频时长截断。"""
    return max(1, int(math.ceil(duration * fps - 1e-6)))


def even(v: int) -> int:
    return v + (v % 2)


def render(
    out: Path,
    *,
    frames: int,
    fps: float,
    size: tuple[int, int],
    picture: dict[str, Any],
    times: list[float],
    audio: str | None,
    codec: str = "h264",
    h264_bpp: float = 0.20,
    duration: float | None = None,
    on_proc: Callable[[Any], None] | None = None,
    progress: Callable[[int, int], None] | None = None,
) -> dict[str, Any]:
    """写视频文件。``times[k]`` = 第 k 个输出帧要取的画面时间（画面文件的流时间；NaN = 黑帧）。
    ``picture``：{"kind": "video"|"image"|"loop", "path", "ordinal", "start", "end"}；loop 的 times 已经取过模。返回黑帧数。"""
    w, h = size
    w2, h2 = even(w), even(h)
    frame_rate = Fraction(rate_text(fps))
    blank = np.zeros((h, w, 3), np.uint8)
    prores = codec == "prores"
    black = 0
    if duration is not None and frames != frame_count(duration, fps):
        raise CoreError("video-export-failed", detail="frame count differs from audio duration")
    try:
        with ExitStack() as stack:
            task = stack.enter_context(operation(on_proc))
            output = stack.enter_context(av.open(str(out), "w", format="mov" if prores else "mp4",
                                                 container_options={} if prores else {"movflags": "+faststart"}))
            v = output.add_stream("prores_ks" if prores else "libopenh264", rate=frame_rate,
                                  options={"profile": "3"} if prores else {"rc_mode": "quality", "allow_skip_frames": "0"})
            vc = v.codec_context
            vc.width, vc.height = w2, h2
            vc.pix_fmt = "yuv422p10le" if prores else "yuv420p"
            if not prores:
                vc.bit_rate = max(256000, round(w2 * h2 * fps * h264_bpp))
            if audio:
                af = stack.enter_context(av.open(audio, timeout=60))
                source = af.streams.audio[0]
                rate = source.codec_context.sample_rate
                if not prores:
                    rate = min(av.Codec("aac", "w").audio_rates, key=lambda hz: abs(hz - source.codec_context.sample_rate))
                ac = output.add_stream("pcm_s24le" if prores else "aac", rate=rate)
                ac.codec_context.layout = audio_layout(source.codec_context)
                if not prores:
                    ac.codec_context.bit_rate = 256000
                samples = iter(af.decode(source))
                count = 0
            written = 0

            def write(rgb):
                nonlocal written, count
                task.check()
                if w != w2 or h != h2:
                    rgb = np.pad(rgb, ((0, h2 - h), (0, w2 - w), (0, 0)))
                frame = av.VideoFrame.from_ndarray(rgb, format="rgb24")
                frame.pts = written
                frame.time_base = 1 / frame_rate
                output.mux(v.encode(frame))
                written += 1
                if audio:
                    while count < written * source.codec_context.sample_rate / fps:
                        chunk = next(samples, None)
                        if chunk is None:
                            break
                        output.mux(ac.encode(chunk))
                        count += chunk.samples

            kind = picture["kind"]
            if kind in ("image", "loop"):
                # 图片：重复同一帧；循环动画：整段读进内存，按取过模的时间取最近帧
                seq = list(_reader(picture["path"], int(picture.get("ordinal", 0)), picture["start"], picture["end"] + 1.0, w, h, task))
                if not seq:
                    raise CoreError("video-export-failed", detail="no frames in picture")
                ts = np.array([t for t, _ in seq])
                for k, t in enumerate(times):
                    if kind == "image" or not math.isfinite(t):
                        buf = seq[0][1] if kind == "image" else blank
                        black += 0 if kind == "image" else 1
                    else:
                        buf = seq[int(np.argmin(np.abs(ts - t)))][1]
                    write(buf)
                    if progress and k % 10 == 0:
                        progress(k, frames)
            else:
                finite = [t for t in times if math.isfinite(t)]
                # 每个输出帧取最近的源帧：源时间单调不减时流式读取（原声、同映射变速）
                if finite and any(b < a - 1e-9 for a, b in zip(finite, finite[1:], strict=False)):
                    raise CoreError("video-export-failed", detail="non-monotonic picture times")
                src = _reader(picture["path"], int(picture.get("ordinal", 0)), (min(finite) - 1.0) if finite else 0.0,
                              (max(finite) + 1.0) if finite else 0.0, w, h, task) if finite else iter(())
                if finite:
                    stack.enter_context(closing(src))
                cur: tuple[float, np.ndarray] | None = next(src, None)
                nxt: tuple[float, np.ndarray] | None = next(src, None)
                for k, t in enumerate(times):
                    if not math.isfinite(t) or t < picture["start"] - 0.5 / fps or t >= picture["end"] or cur is None:
                        write(blank)
                        black += 1
                        continue
                    while nxt is not None and abs(nxt[0] - t) <= abs(cur[0] - t):
                        cur, nxt = nxt, next(src, None)
                    write(cur[1])
                    if progress and k % 10 == 0:
                        progress(k, frames)
            if written != frames:
                raise ValueError("incomplete video")
            output.mux(v.encode(None))
            if audio:
                for chunk in samples:
                    output.mux(ac.encode(chunk))
                output.mux(ac.encode(None))
    except (av.FFmpegError, ValueError, OSError, IndexError) as e:
        raise CoreError("video-export-failed", detail=str(e)[-500:]) from e
    return {"black": black}
