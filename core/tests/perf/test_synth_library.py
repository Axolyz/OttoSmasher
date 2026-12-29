"""Keep the optional large-library benchmark usable without building 30,000 samples in CI."""

import sys

import msgspec
import numpy as np
import pytest

from ottosmasher.algo import rhythm as rh
from ottosmasher.algo import speech_search as ss
from ottosmasher.core.server import Core
from tools import synth_library


def test_synthetic_index_is_searchable():
    start = 15.0
    phones, frames, _ = synth_library.synth_sample(np.random.default_rng(7), start)
    sid, data = synth_library.build_row(("sample", phones, frames, start, None, rh.DEFAULT_PENALTY))
    batch = ss.Batch.of_wires([msgspec.msgpack.decode(data)])
    assert batch.sample_ids == [sid]
    assert batch.row(0).plans[0].plan.window == (start, start + synth_library.SAMPLE_SECONDS)
    assert ss.search(batch, ss.parse_query({"blocks": [{}]}), None).hits


def test_synthetic_library_can_be_listed_through_strict_api(tmp_path, monkeypatch):
    root = tmp_path.resolve()
    monkeypatch.setattr(synth_library, "ROOT", root)
    out = root / ".cache" / "ws"
    monkeypatch.setattr(sys, "argv", ["synth_library.py", "--out", str(out), "--samples", "3", "--workers", "1"])
    synth_library.main()
    core = Core(out)
    core.strict_api = True
    core.open()

    def read(method, **params):
        response = core.dispatch({"id": 1, "m": method, "p": params})
        assert response["ok"], response
        return response["r"]

    try:
        source, = read("sources.list")
        assert source["counts"]["speech"] == source["counts"]["analyzed"] == 3
        detail = read("sources.get", id=source["id"])
        stream, = detail["streams"]
        assert stream["kind"] == "audio"
        assert source["default_audio_stream"] == detail["default_audio_stream"] == stream["ordinal"] == 0
        track, = read("assets.listForSource", sourceId=source["id"])
        assert track["stream_ordinal"] == stream["ordinal"]
        assert track["duration"] == stream["duration"] == source["duration"]
        assert read("samples.list", limit=1)["total"] == 3
    finally:
        core.close()


@pytest.mark.parametrize("folder", [".cache", ".cache-other"])
def test_synth_output_must_be_below_cache(tmp_path, monkeypatch, folder):
    monkeypatch.setattr(synth_library, "ROOT", tmp_path)
    out = tmp_path / folder
    out.mkdir()
    original = out / "existing"
    original.touch()
    monkeypatch.setattr(sys, "argv", ["synth_library.py", "--out", str(out), "--samples", "1"])
    with pytest.raises(SystemExit, match="refusing"):
        synth_library.main()
    assert original.exists()


def test_failed_synthesis_keeps_previous_workspace(tmp_path, monkeypatch):
    monkeypatch.setattr(synth_library, "ROOT", tmp_path)
    out = tmp_path / ".cache" / "ws"
    out.mkdir(parents=True)
    original = out / "previous"
    original.write_bytes(b"good")
    monkeypatch.setattr(sys, "argv", ["synth_library.py", "--out", str(out), "--samples", "2"])

    def fail(*args):
        raise OSError("injected")

    monkeypatch.setattr(synth_library, "migrate", fail)
    with pytest.raises(OSError, match="injected"):
        synth_library.main()
    assert list(out.parent.iterdir()) == [out]
    assert list(out.iterdir()) == [original] and original.read_bytes() == b"good"


def test_synth_never_replaces_the_target_of_a_link(tmp_path, monkeypatch):
    monkeypatch.setattr(synth_library, "ROOT", tmp_path)
    folder = tmp_path / ".cache" / "keep"
    folder.mkdir(parents=True)
    original = folder / "previous"
    original.touch()
    out = tmp_path / ".cache" / "linked"
    try:
        out.symlink_to(folder, target_is_directory=True)
    except OSError:
        pytest.skip("creating a symlink is unavailable")
    monkeypatch.setattr(sys, "argv", ["synth_library.py", "--out", str(out), "--samples", "1", "--workers", "1"])
    with pytest.raises(SystemExit, match="refusing"):
        synth_library.main()
    assert original.exists() and out.is_symlink()


def test_failed_publish_restores_previous_workspace(tmp_path):
    out = tmp_path / "ws"
    out.mkdir()
    original = out / "previous"
    original.touch()
    with pytest.raises(FileNotFoundError):
        synth_library._publish(tmp_path / "missing", out, synth_library.stamp(out))
    assert original.exists() and list(tmp_path.iterdir()) == [out]


def test_synthetic_build_does_not_replace_a_late_arrival(tmp_path):
    staged, out = tmp_path / "new", tmp_path / "out"
    staged.mkdir()
    out.mkdir()
    original = out / "previous"
    original.touch()
    with pytest.raises(SystemExit, match="changed during generation"):
        synth_library._publish(staged, out, None)
    assert original.exists() and staged.is_dir()
