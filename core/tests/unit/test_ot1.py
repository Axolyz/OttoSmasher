from ottosmasher.domain import ot1


def test_version_excludes_self_but_distinguishes_actual_payload():
    fields = {"sampleId": "s", "assetId": "a"}
    pcm = "00" * 32
    v = ot1.version(fields, pcm, b"")
    assert ot1.version(dict(exportId=v, assetId="a", sampleId="s"), pcm, b"") == v
    assert ot1.version(dict(fields, sampleId="t"), pcm, b"") != v
    assert ot1.version(fields, pcm, b"cue ") != v
    assert ot1.version(fields, "12"*32, b"") != v
    assert ot1.cache_key(v, "one") != ot1.cache_key(v, "two")


def test_compact_name_and_selection():
    from ottosmasher.domain.filename import ExportNameParts, ot1_filename, parse_ot1, short_key
    from ottosmasher.core.export_names import selection
    assert selection("parent", 1.32, 1.58, [1, 2], "") == "parent_0.32-0.58s"
    assert selection("parent", 1.32, 1.58, [1, 2], "ka") == "ka__parent"
    p = ExportNameParts("202612240001__が"*80, "A"*300, "source", "a"*32, 62.5, 64.013, "b"*64, "120_1.25x")
    name = ot1_filename(p, "c"*32, "京子", 12)
    assert len(name.encode()) <= 255 and name.startswith("202612240001__が")
    assert short_key(name) == short_key("E" + "b"*12) == "b"*12
    assert parse_ot1(name) == dict(sample="c"*8, source="a"*8, start=62.5, end=64.013, local=False, version="b"*12)
    assert not parse_ot1(name+".tmp")
    assert parse_ot1(ot1_filename(p, None))["sample"] is None
    assert short_key("202612240001__old__123456abcdef.wav") == "123456abcdef"


def test_published_ot1_vector():
    """Keep the exact vector from docs/protocols/ot1.md compatible."""
    import numpy as np
    from ottosmasher.media.otwav import prepare
    fields = dict(sourceId="a"*32, assetId="b"*32, sampleId="c"*32, segmentId=None,
                  sampleRange=[62.0, 64.0], mapping=[[0.0, 62.2], [0.3, 62.5]], phones=[], onsets=[])
    meta, parts = prepare(np.zeros((14400, 2)), 48000, fields, "off")
    assert meta["exportId"] == "285cf13a4f1cf26a5e0319cbf2d0cfdf058792f823c8006551807cc65d1db46d"
    assert sum(map(len, parts)) == 86846


def test_riff_round_trip(tmp_path):
    import wave
    import numpy as np
    import pytest
    from ottosmasher.media import otwav, wavfile
    fields = dict(sourceId="a"*32, assetId="b"*32, mapping=[[0, 2], [.001, 2.001]],
                  onsets=[dict(frame=2,label="ka")], phones=[dict(frame=1,label="k",end=3)])
    path = tmp_path / "test.wav"
    for channels in (1,2,6):
        pcm = np.linspace(-.5,.5,45*channels).reshape(45,channels)
        for mode in ("off", "onsets", "pronunciation", "phones"):
            meta, parts = otwav.prepare(pcm, 45000, fields, mode)
            data = b"".join(parts)
            path.write_bytes(data)
            assert otwav.read(path) == meta
            with wave.open(str(path)) as reader:
                assert reader.getnframes() == 45 and reader.readframes(45) == wavfile.to_int24_bytes(pcm)
            assert (b"cue " in data) == (mode != "off")
            assert (b"labl" in data) == (mode in ("phones","pronunciation"))
            for bad in (data[:-1], data.replace(b'"protocol":1',b'"protocol":9'),
                        data.replace(b'OTTO', b'OTTO\xff\xff\xff\xff',1), data[:80]+bytes([data[80]^1])+data[81:]):
                path.write_bytes(bad)
                with pytest.raises(ValueError):
                    otwav.read(path)


from test_rhythm_service import core, align, sample, set_setting, SR


def test_delivery_identity_and_marker_time(core):
    from pathlib import Path
    from ottosmasher.media.otwav import read
    from ottosmasher.domain.mapping import Mapping
    sid = sample(core)
    def export():
        return core.handoff.export_original(sid, {}, core.drag_exports)
    raw = export()
    assert not read(raw["path"])["phones"]
    align(core, sid)
    aligned = export()
    assert aligned["key"] != raw["key"]
    data = read(aligned["path"])
    assert data["onsets"][0]["frame"] == round(.1 * SR)
    core.conn.execute("UPDATE sample SET name='new' WHERE id=?", (sid,))
    renamed = export()
    assert renamed["key"] == aligned["key"] and renamed["path"] != aligned["path"]
    assert Path(renamed["path"]).read_bytes() == Path(aligned["path"]).read_bytes()
    set_setting(core, "export.wav_markers", "pronunciation")
    assert export()["key"] != renamed["key"]
    core.rhythm.set_bpm(120)
    out = core.handoff.export_stretched(sid, {}, exports=core.drag_exports)
    meta = read(out["path"])
    assert abs(meta["onsets"][0]["frame"]-Mapping.of(out["mapping"]).to_local(2.1)*SR) <= 1
    r = core.dispatch({"id":1,"m":"audio.render","p":{"target":{"kind":"sample","id":sid,"version":"stretched"}}})
    assert r["ok"], r
    again = core.output.export_render({"key":r["r"]["key"],"content":"unused","dragOut": True})
    assert again["path"] == out["path"]


def test_formal_destination_policies_and_batch(core, tmp_path):
    from pathlib import Path
    from ottosmasher.domain.filename import parse_ot1
    sid = sample(core)
    def export(directory, policy="error"):
        return core.dispatch({"id": 1, "m": "audio.export", "p": {
            "target": {"kind": "sample","id":sid,"version":"original"},
            "directory": str(tmp_path / directory), "onConflict": policy}})
    a = Path(export("A")["r"]["path"])
    b = Path(export("B")["r"]["path"])
    assert a != b and a.name == b.name and a.read_bytes() == b.read_bytes()
    a.write_bytes(b"keep")
    assert export("A")["e"]["code"] == "export-exists"
    assert export("A","skip")["r"]["skipped"]
    numbered = Path(export("A","number")["r"]["path"])
    assert "(2)__OT1" in numbered.name and parse_ot1(numbered.name) == parse_ot1(a.name)
    assert a.read_bytes() == b"keep"
    assert export("A","replace")["r"]["path"] == str(a)
    assert a.read_bytes() == b.read_bytes()
    result = core.dispatch({"id": 2, "m":"exports.batch", "p":{
        "ids":[sid, sample(core),"missing"],"directory":str(a.parent),"onConflict":"skip"}})
    assert [i["status"] for i in result["r"]] == ["skipped","written","failed"]


def test_original_frame_boundaries_identical_across_routes(core):
    from pathlib import Path
    from ottosmasher.core.materials import Lookup
    from ottosmasher.media.otwav import read

    sid = sample(core, 2.000007, 5.599991)
    align(core, sid)
    direct = core.handoff.export_original(sid, {}, core.drag_exports)
    path = Path(direct["path"])
    result = core.dispatch({"id": 1, "m": "audio.render", "p": {
        "target": {"kind": "sample", "id": sid, "version": "original"}}})
    assert result["ok"], result
    again = core.output.export_render({"key": result["r"]["key"], "content": "ignored", "dragOut": True})
    assert again["path"] == str(path) and again["reused"]
    [item], _ = core.handoff._items([sid], {}, "near_fast", False, False, "original")
    assert Path(item.path).name == path.name
    assert Path(item.path).read_bytes() == path.read_bytes()
    version = read(path)["exportId"]
    [row] = Lookup(core.conn, core.ws).run({"text": "E" + version[:12]})["rows"]
    assert row["candidates"][0]["sampleId"] == sid


def test_exclusive_publish_preserves_concurrent_file(tmp_path):
    import pytest
    from ottosmasher.core.delivery import publish_new
    src, target = tmp_path / "src", tmp_path / "target"
    src.write_bytes(b"new")
    target.write_bytes(b"external")
    with pytest.raises(FileExistsError):
        publish_new(src, target)
    assert target.read_bytes() == b"external"
