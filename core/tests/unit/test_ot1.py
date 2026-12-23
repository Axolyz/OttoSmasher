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
    assert short_key(name) == "b"*12
    assert parse_ot1(name) == dict(sample="c"*8, source="a"*8, start=62.5, end=64.013, local=False, version="b"*12)
    assert not parse_ot1(name+".tmp")
    assert parse_ot1(ot1_filename(p, None))["sample"] is None
    assert short_key("202612240001__old__123456abcdef.wav") == "123456abcdef"
