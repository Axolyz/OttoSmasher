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
