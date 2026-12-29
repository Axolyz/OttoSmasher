"""Keep the optional large-library benchmark usable without building 30,000 samples in CI."""

import sys

import msgspec
import numpy as np
import pytest

from ottosmasher.algo import rhythm as rh
from ottosmasher.algo import speech_search as ss
from tools import synth_library


def test_synthetic_index_is_searchable():
    start = 15.0
    phones, frames, _ = synth_library.synth_sample(np.random.default_rng(7), start)
    sid, data = synth_library.build_row(("sample", phones, frames, start, None, rh.DEFAULT_PENALTY))
    batch = ss.Batch.of_wires([msgspec.msgpack.decode(data)])
    assert batch.sample_ids == [sid]
    assert batch.row(0).plans[0].plan.window == (start, start + synth_library.SAMPLE_SECONDS)
    assert ss.search(batch, ss.parse_query({"blocks": [{}]}), None).hits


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
