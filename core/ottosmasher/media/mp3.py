"""正式音轨的 MP3 存储（规格 13 §13.3.2）：LAME VBR V0，带 LAME/Xing 头（编码延迟与尾部填充信息，无缝解码）。

- 采样率是 32 / 44.1 / 48 kHz 时保持，否则重采样到 48 kHz；超过 2 声道拒绝；
- 编码后解码一遍核对长度：解码帧数 − 期望帧数 必须在 [0, 1152]（只允许 MP3 尾部填充），否则编码失败、保留原文件；
- 记录编码清单（原内容 SHA-256、帧数、采样率、修剪量）。不宣称与原 PCM 逐样本相等。
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from ottosmasher.core.errors import CoreError

from .native import av, audio_layout

KEEP_RATES = (32000, 44100, 48000)
MAX_TAIL = 1152


def _sha(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def decoded_frames(path: Path, channels: int) -> int:
    """用 ffmpeg 解码 MP3（按 LAME 头去掉编码延迟）数帧。"""
    try:
        with av.open(str(path), timeout=60) as f:
            stream = f.streams.audio[0]
            if stream.codec_context.channels != channels:
                raise ValueError("channel count changed")
            return sum(frame.samples for frame in f.decode(stream))
    except (av.FFmpegError, OSError, ValueError, IndexError) as e:
        raise CoreError("mp3-encode-failed", reason="decode", detail=str(e)[-300:]) from e


def encode_v0(src: Path, dst: Path, *, frames: int, rate: int, channels: int) -> dict[str, Any]:
    """WAV → MP3 V0；返回编码清单。``frames`` / ``rate`` 是源 PCM 的帧数与采样率。"""
    if channels > 2:
        raise CoreError("mp3-encode-failed", reason="too-many-channels", channels=channels)
    out_rate = rate if rate in KEEP_RATES else 48000
    expected = frames if out_rate == rate else round(frames * out_rate / rate)
    tmp = dst.with_suffix(".tmp.mp3")
    try:
        with av.open(str(src), timeout=60) as source, av.open(str(tmp), "w", container_options={"write_xing": "1"}) as target:
            audio = source.streams.audio[0]
            stream = target.add_stream("libmp3lame", rate=out_rate)
            stream.codec_context.layout = audio_layout(audio.codec_context)
            stream.codec_context.qscale = True
            stream.codec_context.global_quality = 0
            for frame in source.decode(audio):
                target.mux(stream.encode(frame))
            target.mux(stream.encode(None))
        got = decoded_frames(tmp, channels)
    except CoreError:
        tmp.unlink(missing_ok=True)
        raise
    except (av.FFmpegError, OSError, ValueError, IndexError) as e:
        tmp.unlink(missing_ok=True)
        raise CoreError("mp3-encode-failed", reason="encode", detail=str(e)[-300:]) from e
    tail = got - expected
    if not 0 <= tail <= MAX_TAIL:
        tmp.unlink(missing_ok=True)
        raise CoreError("mp3-encode-failed", reason="length", expected=expected, got=got)
    tmp.replace(dst)
    return {
        "codec": "mp3-lame-v0",
        "sourceSha256": _sha(src),
        "sourceFrames": frames,
        "sourceRate": rate,
        "rate": out_rate,
        "frames": expected,
        "decodedFrames": got,
        "tailPadding": tail,
        "channels": channels,
    }


def wav_info(path: Path) -> tuple[int, int, int]:
    """(帧数, 采样率, 声道)：libavformat 读 WAV（含浮点 WAV）。"""
    try:
        with av.open(str(path), timeout=60) as source:
            stream = source.streams.audio[0]
            rate, ch = stream.codec_context.sample_rate, stream.codec_context.channels
            n = round(stream.duration * stream.time_base * rate) if stream.duration is not None else sum(
                frame.samples for frame in source.decode(stream))
            return n, rate, ch
    except (av.FFmpegError, OSError, ValueError, IndexError) as e:
        raise CoreError("decode-failed", path=str(path), detail=str(e)[-300:]) from e
