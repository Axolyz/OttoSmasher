"""Search identity, transitions, edits and composition share the production Core API."""

from __future__ import annotations

import json
from types import SimpleNamespace

import msgspec
import numpy as np
import pytest

from analysis_helpers import add_analysis, add_segment
from ottosmasher.core.clock import now_iso
from ottosmasher.core.search_index import speech_keys
from ottosmasher.core.server import Core
from ottosmasher.core.voice_library_search import run
from ottosmasher.media import wavfile


@pytest.fixture
def core(tmp_path, monkeypatch):
    monkeypatch.setenv("OTTO_STRICT_API", "1")
    audio = tmp_path / "speech.wav"
    wave = np.sin(2 * np.pi * 220 * np.arange(160_000) / 16_000).astype(np.float32) / 4
    wavfile.save_wav24(audio, wave[:, None], 16_000)
    c = Core(tmp_path / "workspace", agent_link=False)
    c.open()
    c.aid = c.sources.add([str(audio)])[0]["assets"][0]["assetId"]
    c.conn.execute("INSERT INTO asset_role(asset_id,role,state) VALUES (?,?,?)", (c.aid, "vocal", "on"))
    c.sid = c.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (c.aid,)).fetchone()[0]
    yield c
    c.close()


def call(c, action, actor=None, **p):
    response = c.dispatch({"id": 1, "m": "voiceLibrary." + action, "p": p, "actor": actor})
    assert response["ok"], response
    return response["r"]


def role(c, ids=None):
    scope = {"sampleIds": ids} if ids is not None else {}
    return call(c, "create", name="Character", character="character:One", scope=scope)["id"]


def seed(c, start, phones, speaker="One", pitch=None, end=None):
    end = end or start + 0.65
    sg = add_segment(c, start, end, speakers=[speaker])
    timing = [{"label": label, "start": start + a, "end": start + b} for label, a, b in phones]
    add_analysis(c, start, end, timing, segment_id=sg)
    sample = c.samples.create(c.aid, start, end, name="Speech", nature="speech")["id"]
    if pitch is not None:
        key, _ = speech_keys(c.conn, [sample])[sample]
        vowels = [p for p in timing if p["label"] in ("a", "i")]
        count = len(vowels)
        wire = {"id": sample, "pauses": [], "b": {
            "onset": [p["start"] for p in vowels], "vowel": [p["label"] for p in vowels], "sustain": [p["end"] for p in vowels],
            "midi": [pitch] * count, "spread": [10] * count, "coverage": [0.9] * count,
        }}
        c.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                       (sample, key, msgspec.msgpack.encode(wire), now_iso()))
    return sample


def search(c, rid, **p):
    job = call(c, "search", roleId=rid, **p)
    record = c.conn.execute("SELECT params FROM job WHERE id=?", (job["id"],)).fetchone()
    path = c.jobs.jobs_dir / job["id"]
    path.mkdir(parents=True, exist_ok=True)
    result = run(json.loads(record["params"]), SimpleNamespace(job_dir=path, progress=lambda *args: None))
    c.conn.execute("UPDATE job SET status='succeeded',result=? WHERE id=?", (json.dumps(result), job["id"]))
    return job["id"]


def results(c, rid, jid, key, **page):
    return call(c, "results", roleId=rid, jobId=jid, key=key, **page)


def get(c, rid, key):
    return call(c, "entry", roleId=rid, key=key)


def edit(c, rid, key, op, **patch):
    entry = get(c, rid, key)
    return call(c, "edit", roleId=rid, key=key, version=entry["version"], op=op, **patch)


def test_same_engine_groups_and_pages_with_independent_local_results(core):
    ids = [seed(core, i + 1.0, [("a", 0.05, 0.5 - i * 0.02)], pitch=52 if i < 6 else 56) for i in range(7)]
    rid = role(core, ids)
    local = search(core, rid, keys=["a"])
    same = search(core, rid, keys=["a", "k.a"], mode="pronunciations")
    assert get(core, rid, "a")["local"]["id"] == local
    assert get(core, rid, "a")["presearch"]["id"] == same
    original = results(core, rid, local, "a")
    assert original == results(core, rid, same, "a")
    group = original["groups"][0]
    assert group["id"] == "48" and group["count"] == 7 and len(group["items"]) == 5
    assert results(core, rid, local, "a", group="48", offset=5)["groups"][0]["items"][-1]["sampleId"] == ids[-1]
    narrow = search(core, rid, keys=["a"], options={"minMidi": 55, "maxMidi": 57})
    assert results(core, rid, narrow, "a")["groups"][0]["items"][0]["sampleId"] == ids[-1]

    candidate = {"jobId": same, "candidateId": group["items"][1]["id"]}
    edit(core, rid, "a", "exclude", candidate=candidate)
    fresh = search(core, rid, keys=["a"])
    assert results(core, rid, fresh, "a")["groups"][0]["count"] == 6
    adopted = edit(core, rid, "a", "adopt", candidate={"jobId": same, "candidateId": group["items"][0]["id"]})
    assert adopted["takes"][0]["raw"]["sampleId"] == ids[0]
    assert results(core, rid, fresh, "a")["groups"][0]["count"] == 5


def test_continuous_vv_vc_vcv_require_exact_phones_and_one_character(core):
    good = seed(core, 1.0, [("i", 0.03, 0.19), ("k", 0.19, 0.22), ("a", 0.22, 0.40), ("i", 0.405, 0.57)])
    gap = seed(core, 2.0, [("i", 0.03, 0.19), ("k", 0.221, 0.25), ("a", 0.25, 0.60)])
    overlap = seed(core, 3.0, [("i", 0.03, 0.19), ("k", 0.185, 0.22), ("a", 0.22, 0.60)])
    paused = seed(core, 4.0, [("i", 0.03, 0.19), ("pau", 0.19, 0.20), ("k", 0.20, 0.22), ("a", 0.22, 0.60)])
    other = seed(core, 5.0, [("i", 0.03, 0.19), ("k", 0.19, 0.22), ("a", 0.22, 0.60)], speaker="Two")
    adjacent = seed(core, 6.0, [("i", 0.02, 0.18)], end=6.18)
    seed(core, 6.18, [("k", 0.0, 0.04), ("a", 0.04, 0.40)], speaker="Two")
    spans_both = core.samples.create(core.aid, 6.0, 6.8, name="Both", nature="speech")["id"]
    keys = ["i>k", "i>k.a", "a>i", "a>ts.a"]
    rid = role(core, [good, gap, overlap, paused, other, adjacent, spans_both])
    jid = search(core, rid, keys=keys, mode="transitions")
    for key in keys[:3]:
        group = results(core, rid, jid, key)["groups"][0]
        assert group["id"] == "unknown" and group["count"] == 1
        assert group["items"][0]["sampleId"] == good
    assert results(core, rid, jid, "i>k")["groups"][0]["items"][0]["start"] == pytest.approx(1.11)
    assert not results(core, rid, jid, keys[-1])["groups"]
    assert edit(core, rid, keys[-1], "list")["listed"]


def test_independent_versioned_markers_anchors_assembly_and_undo(core):
    rid = role(core)
    def manual(key, start, end):
        return edit(core, rid, key, "add", manual={"assetId": core.aid, "sourceVersion": 1, "start": start, "end": end})["takes"][-1]
    low, high, extra = manual("a", 1, 1.5), manual("a", 2, 2.5), manual("a", 3, 3.5)
    edit(core, rid, "a", "anchor", takeId=low["id"], midi=48)
    a = edit(core, rid, "a", "anchor", takeId=high["id"], midi=72)
    assert [(p["low"], p["high"]) for p in a["regions"]] == [(0, 59), (60, 127)]
    changed = edit(core, rid, "a", "boundary", leftId=low["id"], rightId=high["id"], midi=58)
    assert changed["regions"][1]["low"] == 58
    modifier = {"kind": "agent", "session": "fixture"}
    touched = call(core, "edit", actor=modifier, roleId=rid, key="a", op="revise", version=changed["version"],
                   takeId=extra["id"], marks={"end": 3.4})
    assert touched["regions"][1]["low"] == 58
    other = manual("ts", 4, 4.2)
    response = core.dispatch({"id": 2, "m": "voiceLibrary.edit", "p": {"roleId": rid, "key": "a",
                             "version": changed["version"], "op": "remove", "takeId": low["id"]}})
    assert response["e"]["code"] == "voice-library-changed"
    anchored = edit(core, rid, "a", "anchor", takeId=extra["id"], midi=67)
    assert [(p["low"], p["high"]) for p in anchored["regions"]] == [(0,57),(58,69),(70,127)]
    pair = [{"key": "ts", "takeId": other["id"], "revision": 1}, {"key": "a", "takeId": low["id"], "revision": 1, "joinMs": 10}]
    a = edit(core, rid, "ts.a", "assemble", parts=pair)
    render = call(core, "audition", roleId=rid, key="ts.a", takeId=a["takes"][0]["id"])["render"]
    assert render["duration"] == pytest.approx(0.69)
    edit(core, rid, "ts", "revise", takeId=other["id"], marks={"end": 4.15})
    assert call(core, "audition", roleId=rid, key="ts.a", takeId=a["takes"][0]["id"])["render"] == render
    call(core, "undo", roleId=rid, key="ts.a", version=a["version"])
    assert not get(core, rid, "ts.a")["takes"]
    assert len(get(core, rid, "a")["takes"]) == 3


def test_freezes_full_alignment_and_keeps_edits_when_search_is_cancelled(core):
    first = seed(core, 1.0, [("a", 0.05, 0.45)], pitch=57)
    add_segment(core, 1.7, 2.1, speakers=["One"])
    add_analysis(core, 1.7, 2.1, [{"label": "i", "start": 1.71, "end": 2.05}])
    wide = core.samples.create(core.aid, 1.0, 2.2, name="Wide speech", nature="speech")["id"]
    core.conn.execute("UPDATE sample SET tag_judge_start=1.0,tag_judge_end=1.6 WHERE id=?", (wide,))
    rid = role(core, [first, wide])
    initial = search(core, rid, keys=["i"])
    candidate = results(core, rid, initial, "i")["groups"][0]["items"][0]
    assert candidate["sampleId"] == wide
    job = call(core, "search", roleId=rid, keys=["i"])
    frozen = loads_job(core, job["id"])
    add_analysis(core, 1.7, 2.1, [{"label": "i", "start": 1.72, "end": 2.03}])
    failed = core.dispatch({"id": 3, "m": "voiceLibrary.edit", "p": {
        "roleId": rid, "key": "i", "version": 0, "op": "adopt",
        "candidate": {"jobId": initial, "candidateId": candidate["id"]},
    }})
    assert failed["e"]["code"] == "voice-library-stale"
    folder = core.jobs.jobs_dir / job["id"]
    folder.mkdir()
    report = run(frozen, SimpleNamespace(job_dir=folder, progress=lambda *args: None))
    assert report["coverage"]["changed"] == 1
    assert core.jobs.cancel(job["id"])["status"] == "cancelled"
    assert get(core, rid, "i")["local"]["id"] == initial
    assert edit(core, rid, "u", "list")["listed"]


def loads_job(core, jid):
    return json.loads(core.conn.execute("SELECT params FROM job WHERE id=?", (jid,)).fetchone()[0])
