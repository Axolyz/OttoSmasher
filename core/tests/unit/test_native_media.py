"""Runtime checks use in-memory fixtures or local files without command-line codecs."""
import os
from concurrent.futures import ThreadPoolExecutor
from fractions import Fraction
from threading import Barrier

import numpy as np
import pytest

from ottosmasher.media import decode, mp3, peaks, probe, stretch, thumbs, video, wavfile
from ottosmasher.media.native import av


def test_simultaneous_frame_index_writers(tmp_path, monkeypatch):
    """A background waveform build and a detail request can finish the same index together."""
    src = tmp_path / "media.mkv"
    src.touch()
    ref = decode.StreamRef(str(src), 0, 48000, 1, "flac", "matroska")
    idx = decode.FrameIndex(np.array([0., .01]), np.array([0, 480]), 960)
    ready = Barrier(2, timeout=10)
    replace = os.replace

    def together(staged, target):
        ready.wait()
        replace(staged, target)

    monkeypatch.setattr(os, "replace", together)
    with ThreadPoolExecutor(max_workers=2) as pool:
        writes = [pool.submit(decode.save_index, ref, tmp_path, idx) for _ in range(2)]
        for write in writes:
            write.result()
    got = decode.frame_index(ref, tmp_path)
    assert got.total == idx.total and np.array_equal(got.start, idx.start) and np.array_equal(got.pts_time, idx.pts_time)
    assert len(list((tmp_path / "FrameIndex").iterdir())) == 1


@pytest.mark.parametrize("cache", ["FrameIndex", "Peaks"])
def test_cache_publish_failure_preserves_previous_file(tmp_path, monkeypatch, cache):
    src = tmp_path / "audio.wav"
    wavfile.save_wav24(src, np.zeros((960, 1), dtype=np.float32), 48000)
    ref = decode.StreamRef(str(src), 0, 48000, 1, "pcm_s24le", "wav")

    def build():
        if cache == "Peaks":
            peaks.build(ref, tmp_path)
        else:
            decode.save_index(ref, tmp_path, decode.FrameIndex(np.array([0.]), np.array([0]), 960))

    build()
    folder = tmp_path / cache
    (previous,) = folder.iterdir()
    contents = previous.read_bytes()

    def fail(staged, target):
        raise OSError("injected")

    monkeypatch.setattr(os, "replace", fail)
    with pytest.raises(OSError, match="injected"):
        build()
    assert list(folder.iterdir()) == [previous] and previous.read_bytes() == contents


def test_media_linkage():
    for library in av._core.library_meta.values():
        assert library["license"].startswith("LGPL")
        assert "--enable-gpl" not in library["configuration"]
    assert not {"libx264", "libx265"} & av.codecs_available
    assert av.Codec("libdav1d", "r").name == "libdav1d"
    assert av.Codec("libopenh264", "w").name == "libopenh264"


@pytest.mark.parametrize("n,m", [(64, 91), (555, 121), (1201, 2523), (44100, 33219)])
def test_uniform_exact_nonempty_and_repeatable(n, m):
    x = np.sin(np.arange(n) * 0.08).astype(np.float32)
    pcm = np.stack([x, -x, x], axis=1)
    y = stretch.uniform(pcm, m, 44100)
    assert y.shape == (m, 3) and np.isfinite(y).all()
    assert np.max(np.abs(y)) > 0.05
    assert np.array_equal(y, stretch.uniform(pcm, m, 44100))


@pytest.mark.parametrize("frames", [24000, 40000])
def test_uniform_stereo_preserves_pitch(frames):
    rate = 16000
    tone = np.sin(2 * np.pi * 440 * np.arange(32000) / rate).astype(np.float32)
    y = stretch.uniform(np.stack([tone, tone], axis=1), frames, rate)
    assert y.shape == (frames, 2)
    # Check that the channels stay in phase. The DSP does not promise bit-identical channels.
    assert np.corrcoef(y.T)[0, 1] > 0.99999
    middle = y[4000:-4000, 0]
    peak = np.argmax(np.abs(np.fft.rfft(middle * np.hanning(len(middle)))))
    assert peak * rate / len(middle) == pytest.approx(440, abs=3)


@pytest.mark.parametrize("codec,ext,audio", [("h264", "mp4", "aac"), ("prores", "mov", "pcm_s24le")])
def test_native_roundtrip(tmp_path, monkeypatch, codec, ext, audio):
    monkeypatch.setenv("PATH", "")
    src = tmp_path / "audio.wav"
    pcm = np.sin(np.arange(24000) * 0.1).astype(np.float32)[:, None] * 0.3
    wavfile.save_wav24(src, pcm, 48000)
    ref = decode.StreamRef(str(src), 0, 48000, 1, "pcm_s24le", "wav")
    assert peaks.build(ref, tmp_path).frames == len(pcm)
    assert np.allclose(decode.decode_frames(ref, 123, 789, cache=tmp_path), pcm[123:789], atol=2e-7)
    mp3.encode_v0(src, tmp_path / "audio.mp3", frames=len(pcm), rate=48000, channels=1)
    image = tmp_path / "image.ppm"
    image.write_bytes(b"P6\n65 37\n255\n" + bytes([255, 60, 42]) * 65 * 37)
    target = tmp_path / ("video." + ext)
    video.render(target, frames=12, fps=24000/1001, size=(65, 37), times=[0.] * 12, duration=.5,
                 picture=dict(kind="image", path=str(image), start=0, end=1), audio=str(src), codec=codec)
    pr = probe.probe(target)
    assert pr.audio[0].codec == audio and pr.video[0].codec == ("prores" if codec == "prores" else codec)
    assert pr.audio[0].duration == pytest.approx(.5, abs=.025)
    with av.open(str(target)) as f:
        v = f.streams.video[0]
        assert v.average_rate == Fraction(24000, 1001)
        frames = list(f.decode(v))
        assert len(frames) == 12 and (frames[0].width, frames[0].height) == (66, 38)
        assert frames[0].to_ndarray(format="rgb24")[10, 10, 0] > 200
    thumbs.grab(str(target), 0, .2, tmp_path / "thumb.jpg")
    assert (tmp_path / "thumb.jpg").read_bytes().startswith(b"\xff\xd8")
