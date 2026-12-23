import json
from pathlib import Path

import msgspec
import pytest

from test_rhythm_service import core, sample  # noqa: F401


def lookup(core, **params):
    res = core.dispatch({"id": 1, "m": "materials.lookup", "p": params})
    assert res["ok"], res
    return res["r"]


def test_wav_identity_and_fallback(core, tmp_path):
    sid = sample(core, name="alpha")
    out = core.handoff.export_original(sid, {}, core.drag_exports)
    file = Path(out["path"])
    renamed = tmp_path / "moved.wav"
    renamed.write_bytes(file.read_bytes())
    file.unlink()
    rows = lookup(core, paths=[str(renamed)], text=file.name+"\n"+out["key"][:12]+"\nalph")["rows"]
    assert [r["evidence"] for r in rows] == ["digest", "filename", "key", "partial"]
    assert all(row["candidates"][0]["sampleId"] == sid for row in rows)
    file.write_bytes(b"changed")
    assert lookup(core, paths=[str(file)])["rows"][0]["evidence"] == "conflict"
    core.samples.delete([sid])
    candidate = lookup(core, paths=[str(renamed)])["rows"][0]["candidates"][0]
    assert candidate["sampleId"] is None and candidate["start"] == pytest.approx(2)
    core._clear_origins({})
    assert lookup(core, text=file.name)["rows"][0]["evidence"] == "interval"


def test_duplicate_origins_and_legacy_manifest(core):
    ids = [sample(core, name="same") for _ in range(2)]
    for sid in ids:
        out = core.handoff.export_original(sid, {}, core.exports)
    assert {r["sampleId"] for r in lookup(core, paths=[out["path"]])["rows"][0]["candidates"]} == set(ids)
    core._clear_origins({})
    folder = core.ws.library / "REAPER" / "test"
    folder.mkdir(parents=True)
    (folder / "handoff-old.json").write_text(json.dumps({"items": [{"file": "a/old.wav", "sample": ids[0]}]}))
    assert lookup(core, text="old.wav")["rows"][0]["evidence"] == "manifest"


@pytest.mark.parametrize("fmt", ["rpp", "msgpack", "json"])
def test_projects_all_takes_and_dedup(core, tmp_path, fmt):
    tmp_path = tmp_path / "project"
    tmp_path.mkdir()
    if fmt == "rpp":
        p = tmp_path / "demo.RPP"
        data = b'''<REAPER_PROJECT 0.1
  <TRACK
    MUTE 1
    <ITEM
      <SOURCE SECTION
        <SOURCE WAVE
          FILE "audio one/t.wav" 1
        >
      >
      TAKE
      <SOURCE WAVE
        FILE "audio two/t.wav"
      >
      <SOURCE WAVE
        FILE "audio one/./t.wav"
      >
    >
  >
>
'''
    else:
        p = tmp_path / "demo.hshp"
        clip = {"source_path": "audio one/t.wav", "takes": [
            {"source_path": "audio one/t.wav", "source_path_relative": "audio one/t.wav"},
            {"source_path": "audio two/t.wav"}]}
        obj = {"timeline": {"clips": [clip, {"source_path": "audio one/./t.wav"}]}}
        data = msgspec.msgpack.encode(obj) if fmt == "msgpack" else json.dumps(obj).encode()
    p.write_bytes(data)
    bad = tmp_path / "bad.hshp"
    bad.write_bytes(b"oops")
    report = lookup(core, paths=[str(tmp_path)])
    assert report["errors"] == [str(bad)]
    assert [Path(r["input"]).parent.name for r in report["rows"]] == ["audio one", "audio two"]
    assert p.read_bytes() == data
