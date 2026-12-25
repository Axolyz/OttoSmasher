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
    core.output.clear_origins({})
    assert lookup(core, text=file.name)["rows"][0]["evidence"] == "interval"


def test_duplicate_origins_and_legacy_manifest(core):
    ids = [sample(core, name="same") for _ in range(2)]
    for sid in ids:
        out = core.handoff.export_original(sid, {}, core.exports)
    assert {r["sampleId"] for r in lookup(core, paths=[out["path"]])["rows"][0]["candidates"]} == {ids[-1]}
    core.output.clear_origins({})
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


@pytest.mark.parametrize("fmt", ["rpp", "json", "messagepack"])
def test_project_segments(core, tmp_path, fmt):
    sid = sample(core)
    out = core.handoff.export_original(sid, {}, core.exports)
    name = Path(out["path"]).name
    if fmt == "rpp":
        path = tmp_path / "song.rpp"
        items = "".join(f'<ITEM\nPOSITION {i}\nLENGTH 0.15\nSOFFS {a}\nPLAYRATE 2 1\n<SOURCE WAVE\nFILE "{name}"\n>\n>\n'
                        for i, a in enumerate([.2, .2, .6]))
        path.write_text("<REAPER_PROJECT\n<TRACK\n"+items+">\n>\n")
    else:
        path = tmp_path / "song.hshp"
        doc = {"timeline": {"clips": [dict(start_sec=i, length_sec=.15, takes=[
            dict(source_path=name, source_start_sec=a, playback_rate=2)]) for i, a in enumerate([.2, .2, .6])]}}
        path.write_bytes(json.dumps(doc).encode() if fmt == "json" else msgspec.msgpack.encode(doc))
    def segments():
        return lookup(core, paths=[str(path)])["rows"][0]["candidates"][0]["segments"]
    x, y = segments()
    assert x["precision"] == "exact" and x["localStart"] == pytest.approx(2.2) and x["localEnd"] == pytest.approx(2.5)
    assert [u["position"] for u in x["uses"]] == [0, 1]
    assert y["start"] == pytest.approx(2.6) and y["uses"][0]["duration"] == .15
    core.conn.execute("UPDATE export_origin SET file_mapping=NULL")
    fallback, = segments()
    assert fallback["precision"] == "export" and len(fallback["uses"]) == 3
    assert fallback["uses"][0]["reason"] == "mapping"


def test_stretched_project_and_unsupported_markers(core, tmp_path):
    from test_rhythm_service import align
    sid = sample(core)
    align(core, sid)
    core.rhythm.set_bpm(120)
    out = core.handoff.export_stretched(sid, {})
    t, expected = out["mapping"][1]
    p = tmp_path / "cuts.rpp"
    single = f'<ITEM\nLENGTH {t}\n<SOURCE WAVE\nFILE "{out["path"]}"\n>\n'
    p.write_text("<REAPER_PROJECT\n"+single+">\n"+single+"SM 0 0 + 1 2\n>\n>\n")
    exact, fallback = lookup(core, paths=[str(p)])["rows"][0]["candidates"][0]["segments"]
    assert exact["precision"] == "exact" and exact["end"] == pytest.approx(expected)
    assert fallback["precision"] == "export" and fallback["uses"][0]["reason"] == "markers"


def test_many_takes_across_track_and_clip_rates(core, tmp_path):
    sid = sample(core)
    name = Path(core.handoff.export_original(sid, {}, core.exports)["path"]).name
    path = tmp_path / "takes.hshp"
    clips = [dict(id=str(i), track_id="t", start_sec=i, length_sec=.1, clip_playback_rate=2,
                  takes=[dict(id=str(j), source_path=name, playback_rate=1.5, source_start_sec=.2)
                         for j in range(2)]) for i in range(40)]
    path.write_bytes(msgspec.msgpack.encode(dict(timeline=dict(clips=clips))))
    x, = lookup(core, paths=[str(path)])["rows"][0]["candidates"][0]["segments"]
    assert x["end"] == pytest.approx(2.5)
    assert len({(u["item"], u["take"]) for u in x["uses"]}) == 80


def test_ot1_rename_clear_and_crop(core, tmp_path):
    from ottosmasher.media import wavfile
    sid = sample(core)
    wav = core.handoff.export_original(sid, {}, core.drag_exports)
    file = Path(wav["path"])
    renamed = tmp_path / "collected.wav"
    renamed.write_bytes(file.read_bytes())
    pcm, sr = wavfile.load_wav24(file)
    wavfile.save_wav24(file, pcm, sr)
    stripped = lookup(core, paths=[str(file)])["rows"][0]
    assert stripped["evidence"] == "interval" and stripped["candidates"][0]["sampleId"] == sid
    assert "exportId" not in stripped["candidates"][0]
    segment, = stripped["candidates"][0]["segments"]
    assert segment["precision"] == "sample" and segment["localStart"] is None
    core.output.clear_origins({})
    project = tmp_path / "demo.rpp"
    project.write_text('<REAPER_PROJECT\n<TRACK\n<ITEM\nLENGTH 0.3\nSOFFS 0.5\n<SOURCE WAVE\nFILE "collected.wav"\n>\n>\n>\n>')
    row, = lookup(core, paths=[str(project)])["rows"]
    assert row["evidence"] == "embedded"
    found, = row["candidates"]
    assert found["sampleRange"] == [2,5.6] and found["exportId"] == wav["key"]
    hit, = found["segments"]
    assert hit["precision"] == "exact" and hit["localStart"] == 2.5 and hit["localEnd"] == 2.8
    core.samples.delete([sid])
    found, = lookup(core, paths=[str(renamed)])["rows"][0]["candidates"]
    assert not found["sampleId"] and found["originalSampleId"] == sid
    data = renamed.read_bytes()
    renamed.write_bytes(data[:64] + bytes([data[64]^1]) + data[65:])
    assert lookup(core, paths=[str(renamed)])["rows"][0]["evidence"] == "conflict"


def test_ot1_reaper_uses_unstretched_master(core):
    from test_rhythm_service import align
    from ottosmasher.media.otwav import read
    sid = sample(core)
    align(core, sid)
    core.rhythm.set_bpm(120)
    file = Path(core.handoff.reaper_handoff([sid], {}, kind="fitted")["files"][0])
    assert not core.conn.execute("SELECT * FROM sample_usage").fetchall()
    ordinary = Path(core.handoff.export_original(sid, {}, core.drag_exports)["path"])
    assert file.name == ordinary.name and file.read_bytes() == ordinary.read_bytes()
    assert read(file)["mapping"] == [[0, 2],[pytest.approx(3.6),5.6]]


def test_lookup_budget_changes_evidence_not_time_mapping(core, tmp_path):
    from ottosmasher.core.materials import Lookup

    sid = sample(core)
    path = Path(core.handoff.export_original(sid, {}, core.drag_exports)["path"])
    local = tmp_path / path.name
    local.write_bytes(path.read_bytes())
    project = tmp_path / "budget.rpp"
    project.write_text(f'<REAPER_PROJECT\n<TRACK\n<ITEM\nLENGTH 0.3\nSOFFS 0.5\n<SOURCE WAVE\nFILE "{local.name}"\n>\n>\n>\n>')
    query = {"paths": [str(project)]}
    row, = lookup(core, **query)["rows"]
    assert row["evidence"] == "digest"
    local.write_bytes(b"replaced")
    assert lookup(core, **query)["rows"][0]["evidence"] == "conflict"
    limited = Lookup(core.conn, core.ws)
    assert limited.budget == 256 * 1024**2
    limited.budget = 0
    row, = limited.run(query)["rows"]
    assert row["evidence"] == "filename"
    cut, = row["candidates"][0]["segments"]
    assert cut["precision"] == "exact" and cut["localStart"] == pytest.approx(2.5)


def test_project_directory_alias(tmp_path):
    from ottosmasher.core.materials import Lookup

    root = tmp_path / "project"
    root.mkdir()
    alias = tmp_path / "alias"
    outside = tmp_path / "outside.wav"
    outside.touch()
    (root / "inside.wav").touch()
    try:
        alias.symlink_to(root, target_is_directory=True)
        (root / "link.wav").symlink_to(outside)
    except OSError as exc:
        pytest.skip(f"symlinks unavailable: {exc}")
    project = alias / "cuts.rpp"
    paths = [alias / "inside.wav", alias / "link.wav", outside]
    items = "".join(f'<ITEM\nLENGTH 1\n<SOURCE WAVE\nFILE "{p}"\n>\n>\n' for p in paths)
    project.write_text(f"<REAPER_PROJECT\n<TRACK\n{items}>\n>", encoding="utf-8")
    scan = Lookup(None, None)
    scan.project(project)
    assert [file for _, file in scan.inputs.values()] == [root.resolve() / "inside.wav", None, None]
