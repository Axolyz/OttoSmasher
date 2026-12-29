"""F0 测量存储（规格 10 §10.1）：60 秒分段、只测用到的段、逐帧无损、没测的帧为 NaN。"""

from __future__ import annotations

import numpy as np
import pytest

from ottosmasher.models import f0store


def test_chunks_and_plan():
    assert f0store.chunks_for(1.0, 2.0, 1436.4) == [0]
    assert f0store.chunks_for(59.5, 60.5, 1436.4) == [0, 1]
    assert f0store.chunks_for(1430.0, 1436.4, 1436.4) == [23]
    p0 = f0store.chunk_plan(0, 1436.4)
    assert p0 == {"decode": [0.0, 61.0], "skip": 0, "frames": 6000}
    p1 = f0store.chunk_plan(1, 1436.4)
    assert p1["decode"] == [59.0, 121.0] and p1["skip"] == 100 and p1["frames"] == 6000
    last = f0store.chunk_plan(23, 1436.4)
    assert last["frames"] == f0store.total_frames(1436.4) - 23 * 6000 and last["decode"][1] == 1436.4


def test_identity_depends_on_audio_and_model():
    a = {"asset": "x", "snapshot": {"size": 1, "mtime_ns": 2}}
    assert f0store.identity(a, "m") == f0store.identity(dict(a), "m")
    assert f0store.identity({**a, "snapshot": {"size": 2, "mtime_ns": 2}}, "m") != f0store.identity(a, "m")
    assert f0store.identity(a, "n") != f0store.identity(a, "m")


def test_adopt_and_read(tmp_path):
    root = tmp_path / "f0"
    src = tmp_path / "1.npy"
    arr = np.arange(6000 * 3, dtype=np.float32).reshape(6000, 3)
    np.save(src, arr)
    f0store.adopt_chunk(root, "A", "id1", 1, src, {"m": 1})
    assert f0store.present(root, "A", "id1") == {1}
    i0, frames, have = f0store.read(root, "A", "id1", 59.99, 60.03, 200.0)
    assert i0 == 5999 and len(frames) == 4
    assert not have[0] and np.isnan(frames[0]).all()
    assert have[1:].all() and frames[1].tolist() == arr[0].tolist() and frames[3].tolist() == arr[2].tolist()
    # 再次放入同一段不覆盖
    np.save(src, arr * 0)
    f0store.adopt_chunk(root, "A", "id1", 1, src, {"m": 1})
    assert f0store.read(root, "A", "id1", 60.0, 60.01, 200.0)[1][0].tolist() == pytest.approx(arr[0].tolist())


@pytest.mark.parametrize("when", ["last-chunk", "manifest", "transaction"])
def test_batch_failure_preserves_existing_measurements_and_allows_retry(tmp_path, monkeypatch, when):
    root, src = tmp_path / "measurements", tmp_path / "source.npy"
    np.save(src, np.ones((6000, 3), dtype=np.float32))
    f0store.adopt_chunk(root, "track", "id", 0, src, {"model": "old"})
    folder = f0store.asset_dir(root, "track", "id")
    original = {f.name: f.read_bytes() for f in folder.iterdir()}
    np.save(src, np.zeros((6000, 3), dtype=np.float32))
    paths = {0: src, 1: src, 2: src}
    replace = f0store.os.replace

    def fail_manifest(source, target):
        if target == folder / "manifest.json":
            raise OSError("injected")
        replace(source, target)

    with monkeypatch.context() as patch, pytest.raises(OSError):
        if when == "last-chunk":
            paths[2] = tmp_path / "missing.npy"
        elif when == "manifest":
            patch.setattr(f0store.os, "replace", fail_manifest)
        with f0store.publishing(root, "track", "id", paths, {}, duration=180.):
            assert when == "transaction"
            assert f0store.present(root, "track", "id") == {0, 1, 2}
            raise OSError("injected")
    assert {f.name: f.read_bytes() for f in folder.iterdir()} == original
    paths[2] = src
    with f0store.publishing(root, "track", "id", paths, {}, duration=180.):
        pass
    assert f0store.present(root, "track", "id") == {0, 1, 2}
    assert (folder / "0.npy").read_bytes() == original["0.npy"]
    assert (folder / "2.npy").read_bytes() == src.read_bytes()


@pytest.mark.parametrize("bad", [b'{"chunks":', b'[]', b'{"identity":"other","chunks":{"0":{}}}',
                                 b'{"identity":"id","chunks":{"bad":{}}}'])
def test_bad_manifest_is_not_silently_reset(tmp_path, bad):
    folder = f0store.asset_dir(tmp_path, "track", "id")
    folder.mkdir(parents=True)
    manifest = folder / "manifest.json"
    manifest.write_bytes(bad)
    (folder / "0.npy").write_bytes(b"original")
    assert f0store.present(tmp_path, "track", "id") == set()
    src = tmp_path / "input.npy"
    np.save(src, np.zeros((7, 3), dtype=np.float32))
    with pytest.raises(ValueError):
        f0store.adopt_chunk(tmp_path, "track", "id", 1, src, {})
    assert manifest.read_bytes() == bad
    assert (folder / "0.npy").read_bytes() == b"original"
    assert not (folder / "1.npy").exists()


def test_invalid_frame_array_cannot_broadcast_pitch_into_confidence_and_energy(tmp_path):
    src = tmp_path / "valid.npy"
    np.save(src, np.ones((100, 3), dtype=np.float32))
    f0store.adopt_chunk(tmp_path, "track", "id", 0, src, {})
    path = f0store.asset_dir(tmp_path, "track", "id") / "0.npy"
    np.save(path, np.full((100, 1), 440., dtype=np.float32))
    with pytest.raises(ValueError, match="Invalid F0 chunk"):
        f0store.read(tmp_path, "track", "id", 0., 1., 1.)


def test_rollback_preserves_another_writers_replacement(tmp_path):
    folder = f0store.asset_dir(tmp_path, "track", "id")
    src = tmp_path / "input.npy"
    np.save(src, np.ones((30, 3), dtype=np.float32))
    with pytest.raises(OSError, match="injected"):
        with f0store.publishing(tmp_path, "track", "id", {0: src}, {}):
            replacement = tmp_path / "other.npy"
            replacement.write_bytes(b"changed")
            replacement.replace(folder / "0.npy")
            raise OSError("injected")
    assert (folder / "0.npy").read_bytes() == b"changed"
    assert not (folder / "manifest.json").exists()
