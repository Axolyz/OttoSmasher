"""列表缩略图取帧（ARCHITECTURE §10.2、规格 16 R22.11）。

libavcodec 在指定时间取一帧视频，缩放裁切成固定尺寸（铺满、居中裁），存 JPEG。
按关键帧跳转再解到目标时间，视频流序号与 probe 一致。
先写临时文件再改名，半成品不会被当成缓存。
"""

from __future__ import annotations

import os
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import Any

import numpy as np

from ottosmasher.core.errors import CoreError

from .native import av, operation

SIZES = {"list": (176, 100), "poster": (640, 360)}  # 列表 88×50 的两倍（Retina；原片行 56×32 缩着显示）；短音频查看器的画面 320×180 的两倍
WIDTH, HEIGHT = SIZES["list"]


def grab(path: str, ordinal: int, t: float, out: Path, *, size: str = "list", on_proc: Callable[[Any], None] | None = None) -> None:
    w, h = SIZES[size]
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + f".{os.getpid()}.tmp")
    try:
        with operation(on_proc) as task, av.open(path, timeout=60) as f:
            stream = f.streams.video[ordinal]
            target = max(0.0, t) + (f.start_time or 0) / av.time_base
            if t > 0:
                f.seek(int(target / stream.time_base), stream=stream)
            for frame in f.decode(stream):
                task.check()
                if frame.time is not None and frame.time + 1e-6 < target:
                    continue
                scale = max(w / frame.width, h / frame.height)
                width, height = round(frame.width * scale), round(frame.height * scale)
                rgb = frame.to_ndarray(format="rgb24", width=width, height=height)
                x, y = (width - w) // 2, (height - h) // 2
                crop = av.VideoFrame.from_ndarray(np.ascontiguousarray(rgb[y:y+h, x:x+w]), format="rgb24")
                enc = av.CodecContext.create("mjpeg", "w")
                enc.width, enc.height, enc.pix_fmt = w, h, "yuvj420p"
                enc.qscale = True
                enc.global_quality = 4
                enc.time_base = Fraction(1, 25)
                data = b"".join(bytes(p) for p in enc.encode(crop.reformat(format=enc.pix_fmt)) + enc.encode(None))
                if not data:
                    raise ValueError("empty JPEG")
                tmp.write_bytes(data)
                os.replace(tmp, out)
                return
            raise ValueError("no frame at requested time")
    except (av.FFmpegError, OSError, IndexError, ValueError) as e:
        tmp.unlink(missing_ok=True)
        raise CoreError("decode-failed", path=path, detail=str(e)[-400:]) from e
