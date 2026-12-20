"""Search identity, transitions, edits and composition share the production Core API."""

from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace

import msgspec
import numpy as np
import pytest

from analysis_helpers import add_analysis, add_segment
from ottosmasher.core.clock import now_iso
from ottosmasher.core.pronunciation import Frames, query, score
from ottosmasher.core.search_index import speech_keys
from ottosmasher.core.server import Core
from ottosmasher.core.voice_library_search import RESULT_DB, run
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


def test_same_engine_pages_with_independent_local_results(core):
    ids = [seed(core, i + 1.0, [("a", 0.05, 0.5 - i * 0.02)], pitch=40 if i < 6 else 56) for i in range(7)]
    rid = role(core, ids)
    local = search(core, rid, keys=["a"])
    same = search(core, rid, keys=["a", "k.a"], mode="pronunciations")
    assert get(core, rid, "a")["local"]["id"] == local
    assert get(core, rid, "a")["presearch"]["id"] == same
    original = results(core, rid, local, "a")
    assert original == results(core, rid, same, "a")
    assert original["count"] == 7 and len(original["items"]) == 5
    assert results(core, rid, local, "a", offset=5)["items"][-1]["sampleId"] == ids[-1]
    narrow = search(core, rid, keys=["a"], options={"minMidi": 55, "maxMidi": 57})
    assert results(core, rid, narrow, "a")["items"][0]["sampleId"] == ids[-1]

    candidate = {"jobId": same, "candidateId": original["items"][1]["id"]}
    edit(core, rid, "a", "exclude", candidate=candidate)
    fresh = search(core, rid, keys=["a"])
    assert results(core, rid, fresh, "a")["count"] == 6
    adopted = edit(core, rid, "a", "adopt", candidate={"jobId": same, "candidateId": original["items"][0]["id"]})
    assert adopted["takes"][0]["raw"]["sampleId"] == ids[0]
    assert results(core, rid, fresh, "a")["count"] == 5


def test_short_candidates_reappear_without_search_and_keep_review_decisions(core):
    short = seed(core, 1.0, [("a", 0.1, 0.155)], pitch=57)
    long = seed(core, 2.0, [("a", 0.1, 0.29)], pitch=57)
    rid = role(core, [short, long])
    jid = search(core, rid, mode="pronunciations", keys=["a"])
    assert [r["sampleId"] for r in results(core, rid, jid, "a")["items"]] == [long]
    low = {"minMs": 50}
    loose = results(core, rid, jid, "a", filter=low, previousFilter={})
    first, second = loose["items"]
    assert first["sampleId"] == long and second["sampleId"] == short
    assert loose["newlyVisible"] == [second["id"]] and not loose.get("needsRescan")
    strict = results(core, rid, jid, "a", filter={"minMs": 100}, selected=second["id"])
    assert strict["outsideFilter"] and strict["selected"] == second
    overview = call(core, "overview", id=rid, cellFilters={"a": low})
    assert overview["entries"][0]["suggestions"] == 2
    edit(core, rid, "a", "adopt", candidate={"jobId": jid, "candidateId": second["id"]}, marks={"fixed": second["onset"] + 0.012})
    assert results(core, rid, jid, "a", filter={"minMs": 100})["retainedMatching"] == 0
    assert results(core, rid, jid, "a", filter=low)["retainedMatching"] == 1
    unrelated = edit(core, rid, "a", "exclude", candidate={"jobId": jid, "candidateId": first["id"]})
    assert unrelated["takes"][0]["raw"]["fixed"] == pytest.approx(second["onset"] + 0.012)
    assert not results(core, rid, jid, "a", filter=low)["items"]


def test_kept_recording_survives_a_star_caption_retiming_and_retired_alignment(core):
    sid = seed(core, 1.0, [("a", 0.05, 0.4)], pitch=57)
    rid = role(core, [sid])
    jid = search(core, rid, keys=["a"])
    item = results(core, rid, jid, "a")["items"][0]
    edit(core, rid, "a", "adopt", candidate={"jobId": jid, "candidateId": item["id"]})
    core.edits.apply({"ops": [{"entity": "sample", "id": sid, "version": item["sampleVersion"], "fields": {"starred": True}}]})
    assert not get(core, rid, "a")["takes"][0]["stale"]
    core.conn.execute("UPDATE text_segment SET start=start+.1")
    assert not get(core, rid, "a")["takes"][0]["stale"]
    group = core.speech.groups(core.aid, 1, 1.5)[0]
    core.speech.archive(group["unitId"], group["version"])
    take = get(core, rid, "a")["takes"][0]
    assert not take["stale"]
    assert take["raw"]["runId"] == item["runId"]
    audition = dict(roleId=rid, key="a", takeId=take["id"])
    assert call(core, "audition", **audition)["audio"]["start"] == item["start"]
    revised = edit(core, rid, "a", "revise", takeId=take["id"], marks={"end": 1.35})
    assert revised["takes"][0]["raw"]["end"] == 1.35
    assert not revised["takes"][0]["stale"]
    call(core, "undo", roleId=rid, key="a", version=revised["version"])
    assert get(core, rid, "a")["takes"][0]["raw"]["end"] == item["end"]
    # An unadopted match from the old run must still be rejected.
    request = {"roleId": rid, "key": "a", "candidate": {"jobId": jid, "candidateId": item["id"]}}
    response = core.dispatch({"id": 2, "m": "voiceLibrary.audition", "p": request})
    assert response["e"]["code"] == "voice-library-stale"


def test_retained_assembly_survives_alignment_retirement_but_checks_audio(core):
    sid = seed(core, 1.0, [("a", 0.05, 0.4)], pitch=57)
    rid = role(core, [sid])
    jid = search(core, rid, keys=["a"])
    candidate = results(core, rid, jid, "a")["items"][0]
    a = edit(core, rid, "a", "adopt", candidate={"jobId": jid, "candidateId": candidate["id"]})["takes"][0]
    k = edit(core, rid, "k", "add", manual={"assetId": core.aid, "sourceVersion": 1, "start": 2, "end": 2.1})["takes"][0]
    parts = [{"key": key, "takeId": take["id"], "revision": take["revision"]} for key, take in (("k", k), ("a", a))]
    clip = edit(core, rid, "k.a", "assemble", parts=parts)["takes"][0]
    group, = core.speech.groups(core.aid, 1, 1.5)
    core.speech.archive(group["unitId"], group["version"])
    assert not get(core, rid, "k.a")["takes"][0]["stale"]
    assert call(core, "audition", roleId=rid, key="k.a", takeId=clip["id"])["render"]["duration"] > 0
    core.conn.execute("UPDATE sound_asset SET mapping='[[0,0],[10,11]]' WHERE id=?", (core.aid,))
    for key, take in (("a", a), ("k.a", clip)):
        assert get(core, rid, key)["takes"][0]["stale"]
        response = core.dispatch({"id": 3, "m": "voiceLibrary.audition",
                                  "p": {"roleId": rid, "key": key, "takeId": take["id"]}})
        assert response["e"]["code"] == "voice-library-stale"


def test_legacy_job_can_rescan_its_own_scope_and_keep_reviews(core):
    short = seed(core, 1.0, [("a", 0.1, 0.155)], pitch=57)
    longer = seed(core, 2.0, [("a", 0.1, 0.38)], pitch=57)
    outside = seed(core, 3.0, [("a", 0.1, 0.38)], pitch=57)
    rid = role(core, [outside])
    jid = search(core, rid, mode="pronunciations", keys=["a"], scope={"sampleIds": [short, longer]})
    with closing(sqlite3.connect(core.jobs.jobs_dir / jid / RESULT_DB)) as db:
        db.execute("DELETE FROM candidate WHERE json_extract(data,'$.sampleId')=?", (short,))
        db.commit()
    core.conn.execute("UPDATE job SET result=json_remove(result,'$.candidatePool') WHERE id=?", (jid,))
    baseline = results(core, rid, jid, "a")["items"][0]
    edit(core, rid, "a", "exclude", candidate={"jobId": jid, "candidateId": baseline["id"]})
    low = {"minMs": 50}
    assert results(core, rid, jid, "a", filter=low)["needsRescan"]
    redo = search(core, rid, fromJobId=jid)
    assert loads_job(core, redo)["keys"] == ["a"]
    assert [r["sampleId"] for r in results(core, rid, redo, "a", filter=low)["items"]] == [short]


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
        group = results(core, rid, jid, key)
        assert all(row["midi"] is None for row in group["items"])
        assert {r["sampleId"] for r in group["items"]} == ({good, gap, overlap} if key.startswith("i>") else {good})
        for candidate in group["items"]:
            assert ("possible-pause" in candidate["issues"]) == (candidate["sampleId"] == gap)
            assert ("boundary-overlap" in candidate["issues"]) == (candidate["sampleId"] == overlap)
    original = next(r for r in results(core, rid, jid, "i>k")["items"] if r["sampleId"] == good)
    assert original["start"] == pytest.approx(1.11)
    assert original["effectiveMs"] == pytest.approx(30)
    assert original["transition"]["kind"] == "vc"
    assert original["transition"]["alignedConsonantMs"] == pytest.approx(30)
    assert original["transition"]["consonantMs"] is None
    assert not results(core, rid, jid, "i>k", filter={"minConsonantMs": 5})["items"]
    assert results(core, rid, jid, "i>k", filter={"minConsonantMs": 0})["items"]
    assert not results(core, rid, jid, "i>k.a", filter={"minMs": 401})["items"]
    assert results(core, rid, jid, "i>k.a", filter={"minMs": 150})["items"]
    assert not results(core, rid, jid, "i>k.a", filter={"minTailMs": 30})["items"]
    assert not results(core, rid, jid, keys[-1])["items"]
    assert edit(core, rid, keys[-1], "list")["listed"]


def test_unedited_search_snapshots_get_a_fixed_end_but_retained_marks_stay(core):
    rid = role(core, [seed(core, 1, [("a", 0, .2)], pitch=60)])
    job = search(core, rid, keys=["a"])
    with closing(sqlite3.connect(core.jobs.jobs_dir / job / RESULT_DB)) as db:
        db.execute("UPDATE candidate SET data=json_set(data,'$.fixed',json_extract(data,'$.onset'))")
        db.commit()
    raw = results(core, rid, job, "a")["items"][0]
    assert raw["fixed"] == pytest.approx(raw["onset"] + .025)
    edit(core, rid, "a", "adopt", candidate={"jobId": job, "candidateId": raw["id"]}, marks={"fixed": raw["onset"]})
    assert get(core, rid, "a")["takes"][0]["raw"]["fixed"] == raw["onset"]


def test_fixed_region_seed_edit_and_undo(core):
    rid = role(core)
    manual = dict(assetId=core.aid, sourceVersion=1, start=1, onset=1.1, end=1.14)
    cell = edit(core, rid, "a", "add", manual=manual)
    take = cell["takes"][0]
    assert take["raw"]["fixed"] == pytest.approx(1.12)
    for fixed in (1.09, 1.14):
        response = core.dispatch({"id": 1, "m": "voiceLibrary.edit", "p": dict(
            roleId=rid, key="a", version=cell["version"], op="revise", takeId=take["id"], marks={"fixed": fixed})})
        assert not response["ok"]
    changed = edit(core, rid, "a", "revise", takeId=take["id"], marks={"fixed": 1.13})
    assert changed["takes"][0]["raw"] == take["raw"] | {"fixed": 1.13}
    restored = call(core, "undo", roleId=rid, key="a", version=changed["version"])
    assert restored["takes"][0]["raw"] == take["raw"]


def test_independent_versioned_markers_assembly_and_undo(core):
    rid = role(core)
    def manual(key, start, end):
        return edit(core, rid, key, "add", manual={"assetId": core.aid, "sourceVersion": 1, "start": start, "end": end})["takes"][-1]
    low, high, extra = manual("a", 1, 1.5), manual("a", 2, 2.5), manual("a", 3, 3.5)
    changed = get(core, rid, "a")
    modifier = {"kind": "agent", "session": "fixture"}
    touched = call(core, "edit", actor=modifier, roleId=rid, key="a", op="revise", version=changed["version"],
                   takeId=extra["id"], marks={"end": 3.4})
    assert touched["takes"][-1]["raw"]["end"] == 3.4
    other = manual("ts", 4, 4.2)
    response = core.dispatch({"id": 2, "m": "voiceLibrary.edit", "p": {"roleId": rid, "key": "a",
                             "version": changed["version"], "op": "remove", "takeId": low["id"]}})
    assert response["e"]["code"] == "voice-library-changed"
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
    candidate = results(core, rid, initial, "i")["items"][0]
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


def test_unrestricted_role_reads_multiple_speakers_and_filters_the_actual_match(core):
    phones = [("i", 0.04, 0.2), ("k", 0.2, 0.26), ("a", 0.26, 0.55)]
    one = seed(core, 1.0, phones, speaker="One")
    two = seed(core, 2.0, phones, speaker="Two")
    unknown = seed(core, 3.0, phones)
    core.conn.execute("UPDATE text_segment SET speakers='[]' WHERE start=3")
    segment = add_segment(core, 4.0, 4.65, speakers=["One", "Two"])
    add_analysis(core, 4.0, 4.65, [{"label": x, "start": 4+a, "end": 4+b} for x, a, b in phones], segment_id=segment)
    group = core.samples.create(core.aid, 4.0, 4.65, name="Group", nature="speech")["id"]
    # The sample spans three distinct aligned segments. Its coarse tags alone
    # cannot tell which of those segments produced a particular match.
    wide = core.samples.create(core.aid, 1.0, 3.65, name="Three segments", nature="speech")["id"]
    role_id = call(core, "create", name="Mixed library", scope={"sampleIds": [one, two, unknown, group, wide]})["id"]
    jid = search(core, role_id, keys=["i>k.a"])
    matches = results(core, role_id, jid, "i>k.a")["items"]
    assert {m["speaker"] for m in matches} == {"One", "Two", None}
    assert any(m["speaker"] is None and "speaker-uncertain" in m["issues"] for m in matches)
    assert group in {m["sampleId"] for m in matches}
    scoped = {"sampleIds": [one, two, unknown, group, wide], "filters": {"tags": {
        "facets": [{"facet": "person", "values": ["One"], "single": True}]}}}
    selected = pronounce(core, "i k a", scope=scoped)[1]
    assert {row["hits"][0]["sampleId"] for row in selected} == {one, wide, group}
    assert any("speaker-uncertain" in row["hits"][0]["issues"] for row in selected)
    core.conn.execute("INSERT OR IGNORE INTO sample_effective_tag(sample_id,tag) VALUES (?,?)", (wide, "character:One"))
    narrowed = search(core, role_id, keys=["k.a"], scope={"sampleIds": [wide], "filters": {"expr": "character:One"}})
    picks = results(core, role_id, narrowed, "k.a")["items"]
    assert "One" in {m["speaker"] for m in picks} and "Two" not in {m["speaker"] for m in picks}


def test_old_color_only_and_shared_takes_survive_flatten_edit_and_undo(core):
    rid = role(core)
    for start in [1, 2, 3]:
        edit(core, rid, "a", "add", manual={"assetId": core.aid, "sourceVersion": 1,
             "start": start, "onset": start + .1, "end": start + .4})
    cell = get(core, rid, "a")
    state = json.loads(core.conn.execute("SELECT state FROM voice_library_entry WHERE id=?", (cell["id"],)).fetchone()[0])
    ids = [t["id"] for t in state["takes"]]
    anchor = {"anchor": 54, "universal": False}
    state["takes"][0]["raw"].pop("fixed")
    state["takes"][1]["raw"]["fixed"] = 2.07
    state["takes"][2]["raw"]["fixed"] = 3.17
    state["takes"][0].update(anchor)
    state["takes"][1]["memberships"] = {"main": anchor, "soft": anchor}
    state["takes"][2]["memberships"] = {"soft": anchor}
    state["layouts"] = {"soft": {"listed": True, "excluded": [{"id": "old"}], "boundaries": {}}}
    core.conn.execute("UPDATE voice_library_entry SET state=? WHERE id=?", (json.dumps(state), cell["id"]))
    assert [t["id"] for t in get(core, rid, "a")["takes"]] == ids
    assert [t["raw"]["fixed"] for t in get(core, rid, "a")["takes"]] == pytest.approx([1.125, 2.125, 3.17])
    assert len(call(core, "components", id=rid)) == 3
    updated = edit(core, rid, "a", "revise", takeId=ids[-1], marks={"onset": 3.25})
    assert updated["takes"][-1]["raw"]["onset"] == updated["takes"][-1]["raw"]["fixed"] == 3.25
    assert updated["excluded"] == []
    after = json.loads(core.conn.execute("SELECT state FROM voice_library_entry WHERE id=?", (cell["id"],)).fetchone()[0])
    assert after["layouts"] == state["layouts"]
    assert after["takes"][1]["memberships"] == state["takes"][1]["memberships"]
    restored = call(core, "undo", roleId=rid, key="a", version=updated["version"])
    assert [t["id"] for t in restored["takes"]] == ids
    assert restored["takes"][-1]["raw"]["onset"] == 3.1


def test_transition_evidence_preserves_stop_closure_and_measures_consonant_tail():
    from ottosmasher.algo.rhythm import Pause
    from ottosmasher.core.voice_library_filters import passes
    from ottosmasher.core.voice_library_transitions import evidence

    times = np.arange(0.0025, 0.34, 0.005)
    energy = np.ones(len(times))
    energy[(times > 0.09) & (times < 0.185)] = 1e-5
    frames = SimpleNamespace(times=times, energy=energy, measured=np.ones(len(times), dtype=bool))
    phones = [{"label": k, "start": a, "end": b} for k, a, b in
              (("o", 0.0, 0.09), ("k", 0.09, 0.22), ("a", 0.22, 0.34))]
    info = evidence(phones, 0.01, True, [Pause(0.10, 0.17)], frames)
    assert set(info.issues) == {"possible-pause", "uncertain-consonant-start"}
    assert info.consonant_start == pytest.approx(0.185)
    assert info.consonant_ms == pytest.approx(35)
    assert info.leading_quiet_ms == pytest.approx(95)
    assert info.previous_tail_ms == pytest.approx(80)
    raw = {"effectiveMs": 130, "transition": {"consonantMs": info.consonant_ms, "previousTailMs": info.previous_tail_ms},
           "spread": 10, "issues": []}
    assert not passes(raw, "o>k", {"minConsonantMs": 40})
    assert passes(raw, "o>k", {"minConsonantMs": 30, "minTailMs": 75})
    assert not passes(raw, "o>k", {"minConsonantMs": 30, "minTailMs": 85})


def test_matrix_lists_rare_and_custom_combinations_without_duplicate_cells(core):
    rid = role(core)
    edit(core, rid, "k.a", "list")
    edit(core, rid, "ng.i", "list")
    layout = call(core, "overview", id=rid)["grid"]
    rows = layout["rows"] + layout["extendedRows"]
    keys = [key for row in rows for key in (row["head"], *row["cells"])]
    assert {"w.i", "d.u", "ts.i", "k.y.e", "ng.i", "ng.a", "k.a"} <= set(keys)
    assert not (set(keys) & set(layout["extras"]))
    assert layout["extras"] == ["N", "cl"]
    job = call(core, "search", roleId=rid)
    assert "cl" not in loads_job(core, job["id"])["keys"]


def test_candidate_refresh_does_not_retire_kept_sound_or_collected_clip(core):
    from test_subtitle_candidates import change, set_default
    from test_voicebanks import rpc

    seg = add_segment(core, 1, 1.65, speakers=["One"])
    add_analysis(core, 1, 1.65, [{"label": "a", "start": 1.05, "end": 1.45}], segment_id=seg)
    set_default(core.conn, core.edits, core.sid, "vocal", core.aid)
    change(core.conn, core.edits, "source", "source", core.sid, subtitle_candidates=True)
    sid = core.samples.list(sourceId=core.sid)["rows"][0]["id"]
    key, _ = speech_keys(core.conn, [sid])[sid]
    wire = {"id": sid, "pauses": [], "b": {"onset": [1.05], "vowel": ["a"], "sustain": [1.45],
                                          "midi": [57], "spread": [10], "coverage": [.9]}}
    core.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                      (sid, key, msgspec.msgpack.encode(wire), now_iso()))
    rid = role(core, [sid])
    jid = search(core, rid, keys=["a"])
    item = results(core, rid, jid, "a")["items"][0]
    edit(core, rid, "a", "adopt", candidate={"jobId": jid, "candidateId": item["id"]})
    project = rpc(core, "create", name="Test", kind="corpus")
    pid = project["id"]
    rpc(core, "collect", id=pid, version=project["version"], sampleIds=[sid])

    def stale():
        return get(core, rid, "a")["takes"][0]["stale"], rpc(core, "get", id=pid)["clips"][0]["stale"]

    assert stale() == (False, False)
    change(core.conn, core.edits, "segment", "text_segment", seg, end=1.70)
    assert not core.samples.rows_by_id([sid]) and stale() == (False, False)
    core.edits.undo()
    assert stale() == (False, False)
    clip = rpc(core, "get", id=pid)["clips"][0]
    rpc(core, "update", id=pid, version=rpc(core, "get", id=pid)["version"], clip={"id": clip["id"], "refresh": True})
    assert stale() == (False, False)
    change(core.conn, core.edits, "segment", "text_segment", seg, text="あ")
    assert stale() == (False, True)
    group, = core.speech.groups(core.aid, 1, 2)
    core.speech.archive(group["unitId"], group["version"])
    assert stale() == (False, True)


def test_utau_first_take_has_plain_alias_including_assembly(core):
    from ottosmasher.jobs.worker import HANDLERS

    rid = role(core)
    def add(key, start):
        return edit(core, rid, key, "add", manual=dict(assetId=core.aid, sourceVersion=1,
                    start=start, onset=start+.05, fixed=start+.09, end=start+.4))["takes"][-1]

    first, second = add("k.a", 3), add("k.a", 1)
    prev = add("i", 2)
    nasal = add("N", 5)
    pair = [{"key": "i", "takeId": prev["id"], "revision": 1},
            {"key": "k.a", "takeId": first["id"], "revision": 1, "joinMs": 10}]
    assembled = edit(core, rid, "i>k.a", "assemble", parts=pair)["takes"][0]
    job = call(core, "exportUtau", id=rid, version=1, name="テスト")
    # The submitted snapshot includes the saved splice and marks, independent of subsequent edits.
    edit(core, rid, "k.a", "revise", takeId=first["id"], marks={"fixed": 3.25})
    row = core.conn.execute("SELECT * FROM job WHERE id=?", (job["id"],)).fetchone()
    path = core.jobs.jobs_dir / job["id"]
    path.mkdir(parents=True, exist_ok=True)
    result = HANDLERS[job["kind"]](json.loads(row["params"]), SimpleNamespace(job_dir=path, progress=lambda *_: None))
    core.jobs.adopters[job["kind"]](dict(row), result)
    folder = Path(result["path"])
    assert result["count"] == 5 and not (folder / "prefix.map").exists()
    assert (folder / "character.txt").read_text("cp932") == "name=テスト\n"
    takes = json.loads((folder / "manifest.json").read_text("utf8"))["takes"]
    assert {t["alias"]: t["takeId"] for t in takes} == {
        "ka": first["id"], "ka2": second["id"], "i": prev["id"], "i ka": assembled["id"], "ん": nasal["id"]
    }
    lines = (folder / "oto.ini").read_text("cp932").splitlines()
    for line, take in zip(lines, takes, strict=True):
        file, oto = line.split("=")
        alias, *times = oto.split(",")
        assert file == take["file"] and alias == take["alias"]
        extra = 390 if alias == "i ka" else 0
        assert list(map(float, times)) == pytest.approx([0, extra+90, -400-extra, extra+50, 0])
        assert wavfile.info(folder / file) == (44100, 1, 16, round((400+extra)*44.1))


def test_utau_rejects_missing_takes_bad_names_and_stale_versions(core):
    rid = role(core)
    def attempt(**p):
        return core.dispatch({"id": 1, "m": "voiceLibrary.exportUtau", "p": {"id": rid, "version": 1, **p}})
    assert not attempt()["ok"]
    edit(core, rid, "a", "add", manual=dict(assetId=core.aid, sourceVersion=1, start=1, end=1.5))
    assert not attempt(version=2)["ok"]
    assert not attempt(name="bad\nname")["ok"]
    assert not attempt(name="🎤")["ok"]


def test_single_wav_export_cuts_reuse_and_reject_stale_selections(core):
    rid = role(core, [seed(core, 1, [("k", 0, .1), ("a", .1, .35)], pitch=60)])
    key = "k.a"
    job = search(core, rid, keys=[key])
    raw = results(core, rid, job, key)["items"][0]
    ref = dict(roleId=rid, key=key, candidate=dict(jobId=job, candidateId=raw["id"]))
    def export(recording):
        return call(core, "exportWav", recording=recording)
    draft = ref | dict(marks=dict(end=1.3))
    out = export(draft)
    path = Path(out["path"])
    assert path.name.startswith("ka_Character_300ms__")
    assert Path(export(ref)["path"]).name.startswith("ka_Character_C4_350ms__")
    assert wavfile.info(path) == (16000, 1, 24, 4800)
    assert export(draft) == out | dict(reused=True)
    assert export(ref)["path"] != out["path"]
    assert not get(core, rid, key)["takes"]
    refreshed = search(core, rid, keys=[key])
    stale = core.dispatch({"id": 1, "m": "voiceLibrary.exportWav", "p": {"recording": ref}})
    assert not stale["ok"] and stale["e"]["code"] == "voice-library-stale"
    ref["candidate"]["jobId"] = refreshed
    assert export(ref)["reused"]
    take = edit(core, rid, key, "adopt", candidate=ref["candidate"])["takes"][0]
    saved = dict(roleId=rid, key=key, takeId=take["id"], revision=take["revision"])
    region = saved | dict(marks=dict(start=1.2, onset=1.2, fixed=1.2, end=1.3))
    assert wavfile.info(Path(export(region)["path"]))[-1] == 1600
    assert get(core, rid, key)["takes"][0] == take
    for bad in (ref, saved | dict(revision=0), saved | dict(mode="context")):
        assert not core.dispatch({"id": 1, "m": "voiceLibrary.exportWav", "p": {"recording": bad}})["ok"]


def test_mix_wav_is_persistent_and_matches_preview(core):
    rid = role(core)
    pair = ni_pair(core, rid)
    ref = dict(roleId=rid, key="n.i", parts=pair)
    plan = call(core, "audition", **ref)["render"]
    out = call(core, "exportWav", recording=ref)
    path = Path(out["path"])
    assert path.is_relative_to(core.ws.library / "Exports")
    preview = core.rhythm.render_dir / (plan["key"] + ".wav")
    assert path.read_bytes() == preview.read_bytes()
    preview.unlink()
    assert call(core, "exportWav", recording=ref) == out | dict(reused=True)
    assert call(core, "exportWav", recording=ref | dict(parts=[pair[0], pair[1] | dict(gainDb=-3)]))["path"] != str(path)
    path.write_bytes(b"external")
    error = core.dispatch({"id": 1, "m": "voiceLibrary.exportWav", "p": {"recording": ref}})
    assert not error["ok"] and path.read_bytes() == b"external"


def test_hifi_clip_and_native_takes(core, monkeypatch):
    sid = seed(core, 1, [("i", 0, .1), ("k", .1, .15), ("a", .15, .35)], pitch=60)
    rid = role(core, [sid])
    key = "i>k.a"
    jid = search(core, rid, keys=[key])
    candidate = results(core, rid, jid, key)["items"][0]
    entry = edit(core, rid, key, "adopt", candidate={"jobId": jid, "candidateId": candidate["id"]})
    for n in [2, 3]:
        entry = edit(core, rid, key, "add", manual={"assetId": core.aid, "sourceVersion": 1, "start": n, "end": n+.5, "onset": n+.2})
    refs = [{"takeId": t["id"], "revision": t["revision"]} for t in entry["takes"]]
    p = dict(roleId=rid, key=key, version=entry["version"])
    assert len(call(core, "retained", roleId=rid, key=key, filter={"minMs": 250})) == 2
    # Left-side material is not part of the target vowel.
    assert not call(core, "retained", roleId=rid, key=key, filter={"minMs": 350})
    one = call(core, "handoff", **p, takes=[refs[0]])
    assert one["clips"][0]["beat"] == pytest.approx(.13)
    assert one["clips"][0]["fixed"] == pytest.approx(.155)
    assert one["clips"][0]["phones"][2]["start"] == pytest.approx(.13)
    assert one["clips"][0]["original"] == one["files"][0]
    refs[0]["adjustMs"] = 10
    with monkeypatch.context() as patch:
        patch.setattr("sys.platform", "darwin")
        hand = call(core, "handoff", **p, takes=refs)
    lines = hand["clipboard"].split(chr(0))
    assert lines.count("TAKE") == 2 and lines.count("<ITEM") == 1
    assert not any(line.startswith("SM ") for line in lines)
    assert hand["clips"][0]["phones"][2]["start"] == pytest.approx(.19)
    assert not hand["clips"][1]["phones"]
    for clip in hand["clips"]:
        a, _ = wavfile.load_wav24(clip["original"])
        b, _ = wavfile.load_wav24(clip["file"])
        assert clip["beat"] == pytest.approx(.2)
        assert clip["savedFixed"] == pytest.approx(clip["savedBeat"] + .025)
        assert clip["fixed"] == pytest.approx(clip["savedFixed"] + clip["padFrames"] / clip["rate"])
        np.testing.assert_array_equal(a, b[clip["padFrames"]:clip["padFrames"] + len(a)])
    assert get(core, rid, key) == entry
    assert not core.dispatch({"id": 1, "m": "voiceLibrary.handoff", "p": dict(p, takes=refs, version=0)})["ok"]


def pronounce(core, phones, **opts):
    def invoke(name, **params):
        r = core.dispatch({"id": 1, "m": "search.pronunciation"+name, "p": params})
        assert r["ok"], r
        return r["r"]
    job = invoke("", phones=phones, **opts)["id"]
    params = json.loads(core.conn.execute("SELECT params FROM job WHERE id=?", (job,)).fetchone()[0])
    path = core.jobs.jobs_dir / job
    path.mkdir(parents=True, exist_ok=True)
    result = run(params, SimpleNamespace(job_dir=path, progress=lambda *args: None))
    core.search._adopt_pronunciation(dict(core.conn.execute("SELECT * FROM job WHERE id=?", (job,)).fetchone()), result)
    core.conn.execute("UPDATE job SET status='succeeded',result=? WHERE id=?", (json.dumps(result), job))
    return job, invoke("Results", jobId=job)["rows"]


def test_pronunciation_interior_zero_long_multiple_and_cut(core):
    seq = [(label, i*.08, (i+1)*.08) for i, label in enumerate("sakanaka")]
    sid = seed(core, 1., seq, pitch=60)
    scope = dict(sampleIds=[sid])
    job, rows = pronounce(core, "a k a", scope=scope)
    assert len(rows) == 1 and len(rows[0]["hits"]) == 2
    hit = rows[0]["hits"][0]
    assert hit["cuts"][0]["start"] == pytest.approx(1.08)
    assert hit["cuts"][1]["start"] == 1
    idx = next(i for i, c in enumerate(hit["cuts"]) if c["key"] == "a>k.a")
    ref = dict(jobId=job, hitId=hit["id"], cut=idx)
    clip = core.dispatch({"id":1,"m":"search.pronunciationClip","p":ref})
    assert clip["ok"] and clip["r"]["transition"]["kind"] == "vcv"
    assert pronounce(core, "- a", scope=scope)[1] == []
    assert pronounce(core, "s a k a n a k a", scope=scope)[1]
    assert not pronounce(core, "s a k a n a k a", conditions=[{}]*7+[{"minMs":81}], scope=scope)[1]
    assert pronounce(core, "s a k a n a k a", conditions=[{}]*7+[{"minMs":80}], scope=scope)[1]
    second = seed(core, 2, [("i",0,.05),("a",.05,.15),("pau",.15,.2),("k",.2,.25),("a",.25,.4)])
    assert len(pronounce(core, "- a", scope={"sampleIds":[second]})[1][0]["hits"]) == 1
    assert not pronounce(core, "a k a", scope={"sampleIds":[second]})[1]
    core.samples.create(core.aid, 1, 1.7, name="Same sound", nature="speech")
    assert len(pronounce(core, "s a k a")[1]) == 2
    group = core.speech.groups(core.aid, 1, 1.5)[0]
    core.speech.archive(group["unitId"], group["version"])
    stale = core.dispatch({"id": 2, "m": "search.pronunciationClip", "p": ref})
    assert stale["e"]["code"] == "voice-library-stale"


def test_pronunciation_wildcards_at_measured_boundaries(core):
    labels = ["a", "i", "N", "cl", "ky", "U", "pau", "v", "e", "br", "sh", "o", "spn"]
    sid = seed(core, 1., [(label, i*.05, (i+1)*.05) for i, label in enumerate(labels)])

    def matches(phones, **opts):
        _, rows = pronounce(core, phones, scope={"sampleIds": [sid]}, **opts)
        return sorted(" ".join(s["label"] for s in hit["sounds"]) for row in rows for hit in row["hits"])

    assert matches("V") == ["U", "a", "e", "i", "o"]
    assert matches("- V") == ["a", "i"]
    assert matches("C") == ["ky", "sh", "v"]
    assert matches("v") == ["v"]
    assert matches("C V") == ["ky U", "sh o", "v e"]
    assert matches("V C") == []  # No jumping over N, a pause or breath.
    assert matches("V - V") == ["a i"]
    assert matches("k y V") == matches("ky V") == ["ky U"]
    for phones in ("- C", "V -", "- - V"):
        assert not core.dispatch({"id": 1, "m": "search.pronunciation", "p": {"phones": phones}})["ok"]


def test_wildcard_lead_search_and_role_adoption(core, monkeypatch):
    a = seed(core, 1., [("a", 0, .6)], pitch=60)
    i = seed(core, 2., [("a", 0, .1), ("k", .1, .16), ("i", .16, .56)], pitch=62)
    seed(core, 3., [("a", 0, .25)], pitch=60)
    seed(core, 4., [("a", 0, .55)])
    monkeypatch.setattr(Frames, "voiced_run", lambda self, start, end:
                        dict(start=start, end=min(start + .12, end) if start < 2 else end))
    opts = dict(conditions=[dict(minMs=300, maxSpread=50)], rank="voiced", saveResult=True)
    _, rows = pronounce(core, "V", **opts)
    assert [r["hits"][0]["sampleId"] for r in rows] == [i, a]
    header, = core.search.results()
    assert header["query"]["phones"] == "V"
    assert core.hits.resolve(header["id"], 0, 0)["start"] == pytest.approx(2.16)
    assert not pronounce(core, "V", conditions=[dict(maxSpread=5)])[1]
    assert pronounce(core, "k V")[1] == pronounce(core, "k i")[1]
    rid = role(core, [i])
    job, rows = pronounce(core, "V k V", roleId=rid, conditions=[{}, {}, {"minMs": 300}])
    hit, = rows[0]["hits"]
    cut = next(n for n, c in enumerate(hit["cuts"]) if c["key"] == "a>k.i")
    ref = dict(jobId=job, hitId=hit["id"], cut=cut)
    assert edit(core, rid, "a>k.i", "adopt", pronunciation=ref)["takes"]


def test_consonant_wildcard_keeps_following_condition_on_vowel(core):
    seed(core, 1., [("ky", 0, .08), ("a", .08, .48)], pitch=60)
    opts = dict(conditions=[dict(maxMs=100), dict(minMs=300, targetMidi=60)], rank="target")
    _, groups = pronounce(core, "C V", **opts)
    assert groups and groups == pronounce(core, "ky a", **opts)[1]
    assert not pronounce(core, "C V", conditions=[dict(minMs=100), {}])[1]


def test_pronunciation_rank_missing_and_role(core):
    a = seed(core, 1., [("a",0,.1),("k",.16,.23),("a",.23,.47)], pitch=68)
    b = seed(core, 2., [("a",0,.2),("k",.2,.24),("a",.24,.45)], pitch=57)
    seed(core, 3., [("a",0,.3)], speaker="")
    assert pronounce(core, "a k a")[1][0]["hits"][0]["sampleId"] == b
    _, rows = pronounce(core, "a k a", rank="pitch", conditions=[{"targetMidi":68},{},{"targetMidi":67}])
    assert rows[0]["hits"][0]["sampleId"] == a
    assert "possible-pause" in rows[0]["hits"][0]["issues"]
    assert not pronounce(core, "a", character="character:Two")[1]
    assert not pronounce(core, "a", conditions=[{"maxSpread":5}])[1]


def test_role_sequence_saves_only_selected_targets_and_validates_identity(core):
    phones = [(x, i*.09, (i+1)*.09) for i,x in enumerate("dakara")]
    sid = seed(core, 1., phones, pitch=62)
    wide = core.samples.create(core.aid, .9, 1.9, name="Second copy", nature="speech")["id"]
    rid = role(core, [sid,wide])
    job, rows = pronounce(core, "d a k a r a", roleId=rid)
    assert len(rows) == 1
    hit = rows[0]["hits"][0]
    for key in ["k.a", "a>k.a"]:
        cut = next(i for i,c in enumerate(hit["cuts"]) if c["key"] == key)
        ref = dict(jobId=job, hitId=hit["id"], cut=cut)
        cell = edit(core, rid, key, "adopt", pronunciation=ref)
        take = cell["takes"][0]
        assert take["raw"]["onset"] == pytest.approx(1.27)
        assert take["raw"]["start"] == pytest.approx(1.18 if key == "k.a" else 1.10)
        result = call(core, "handoff", roleId=rid, key=key, version=cell["version"],
                      takes=[dict(takeId=take["id"],revision=take["revision"])])
        assert len(result["clips"][0]["phones"]) == (2 if key == "k.a" else 3)
        assert not results(core, rid, search(core,rid,keys=[key]), key)["items"]
    for key, selected in [("k.a.r.a",ref), ("r.a",ref), ("d.a",dict(ref,cut=0))]:
        rejected = core.dispatch({"id":1,"m":"voiceLibrary.edit","p":dict(roleId=rid,key=key,version=0,op="adopt",pronunciation=selected)})
        assert not rejected["ok"]
    sid = seed(core, 3, [("i",0,.1),("ky",.1,.2),("a",.2,.5)])
    rid = role(core, [sid])
    job, rows = pronounce(core, "i k y a", roleId=rid)
    h = rows[0]["hits"][0]
    idx = next(i for i,v in enumerate(h["cuts"]) if v["key"]=="i>k.y.a")
    assert edit(core,rid,"i>k.y.a","adopt",pronunciation=dict(jobId=job,hitId=h["id"],cut=idx))["takes"]


def test_live_filters_and_ranking_reuse_one_snapshot(core):
    long = seed(core, 1, [("s", 0, .06), ("a", .06, .48), ("k", .48, .54)], pitch=55)
    near = seed(core, 2, [("k", 0, .08), ("a", .08, .23), ("n", .23, .28)], pitch=61)
    unknown = seed(core, 3, [("a", 0, .30)])
    rid = role(core, [long, near, unknown])
    job = search(core, rid, keys=["a"], options={"minMidi": 60, "previous": "k", "next": "n"})

    def ids(**params):
        page = results(core, rid, job, "a", **params)
        assert not page.get("needsRescan")
        return [r["sampleId"] for r in page["items"]]

    assert ids() == [near]
    assert ids(filter={}) == [long, unknown, near]
    pitch = {"ranking": "pitch", "targetMidi": 62}
    assert ids(filter=pitch) == [near, long, unknown]
    assert ids(filter=pitch, offset=1, limit=1) == [long]
    # Pitch is indexed but no frame data exists. Never silently use effective length as a steady run.
    assert ids(filter={"targetMs": 400, "targetMidi": 62}) == [near, long, unknown]
    assert ids(filter={"next": "k", "maxMidi": 59}) == [long]
    assert ids(filter={"previous": "k"}) == [near]
    assert ids(filter={"minMidi": 0}) == [long, near]
    assert ids(filter={"minMs": 200, "maxSpread": 12}) == [long]
    assert get(core, rid, "a")["local"]["id"] == job
    coverage = call(core, "overview", id=rid, filter={"previous": "k"}, cellFilters={"a": {"minMs": 200}})
    assert next(x for x in coverage["entries"] if x["key"] == "a")["suggestions"] == 2
    with closing(sqlite3.connect(core.jobs.jobs_dir / job / RESULT_DB)) as db:
        db.execute("CREATE TABLE filtered(entry TEXT PRIMARY KEY, count INTEGER NOT NULL)")
    core.conn.execute("UPDATE job SET result=json_remove(result,'$.contextPool') WHERE id=?", (job,))
    assert results(core, rid, job, "a", filter={})["needsRescan"]


def test_sequence_and_batch_share_cuts_context_and_order(core):
    phones = [("s", 0, .04), ("i", .04, .17), ("ky", .17, .24), ("a", .24, .48), ("t", .48, .52)]
    a = seed(core, 1, phones, pitch=55)
    b = seed(core, 2, phones, pitch=61)
    rid = role(core, [a, b])
    keys = ["i>k.y.a", "k.y.a"]
    bulk = search(core, rid, mode="transitions", keys=keys)
    seq, rows = pronounce(core, "i k y a", roleId=rid, rank="pitch", conditions=[{}, {}, {}, {"targetMidi": 62}])
    assert [row["hits"][0]["sampleId"] for row in rows] == [b, a]
    for key in keys:
        criteria = {"ranking": "pitch", "targetMidi": 62}
        local = search(core, rid, keys=[key])
        items = results(core, rid, bulk, key, filter=criteria)["items"]
        assert items == results(core, rid, local, key, filter=criteria)["items"]
        assert [row["sampleId"] for row in items] == [b, a]
        for item, row in zip(items, rows, strict=True):
            hit = row["hits"][0]
            cut = next(i for i, c in enumerate(hit["cuts"]) if c["key"] == key)
            resolved = core.dispatch({"id": 1, "m": "search.pronunciationClip", "p": {
                "jobId": seq, "hitId": hit["id"], "cut": cut,
            }})
            assert resolved["ok"] and resolved["r"] == item
            assert item["previous"] == ("s" if ">" in key else "i")
            assert item["next"] == "t"


def test_grid_distinguishes_phone_pairs_across_partial_presearches(core):
    pairs = [("sh", "i"), ("s", "i"), ("ts", "u"), ("t", "u")]
    samples = {f"{c}.{v}": seed(core, i+1, [(c, 0, .09), (v.upper(), .09, .36)])
               for i, (c, v) in enumerate(pairs)}
    rid = role(core, list(samples.values()))
    for keys in (["sh.i", "s.i"], ["ts.u", "t.u"]):
        job = search(core, rid, keys=keys, mode="pronunciations")
        for key in keys:
            items = results(core, rid, job, key)["items"]
            assert [r["sampleId"] for r in items] == [samples[key]]
            _, rows = pronounce(core, key.replace(".", " "), roleId=rid)
            assert [h["hits"][0]["sampleId"] for h in rows] == [samples[key]]
    counts = {r["key"]: r["suggestions"] for r in call(core, "overview", id=rid)["entries"]}
    assert counts == dict.fromkeys(samples, 1)


def test_scoped_refresh_and_initialization_share_the_current_results(core):
    a = seed(core, 1., [("a", .01, .44)], pitch=56)
    i = seed(core, 2., [("i", .05, .4)], pitch=59)
    rid = role(core, [a, i])
    local = search(core, rid, keys=["a", "u"], scope={"sampleIds": [a]}, options={"minMs": 120})
    batch = search(core, rid, mode="pronunciations")
    assert "a" not in loads_job(core, batch)["keys"]
    assert get(core, rid, "u")["current"]["id"] == local  # a successful zero-match search counts
    assert get(core, rid, "i")["current"]["id"] == batch
    assert not loads_job(core, search(core, rid, batch="initialize"))["keys"]
    job = call(core, "search", roleId=rid, keys=["a"])
    entry = get(core, rid, "a")
    assert entry["current"]["id"] == local and entry["pending"]["id"] == job["id"]
    assert call(core, "overview", id=rid)["pending"] == ["a"]
    skip = search(core, rid, keys=["a"], batch="refresh")
    assert loads_job(core, skip)["keys"] == []
    core.jobs.cancel(job["id"])
    assert get(core, rid, "a")["current"]["id"] == local
    grouped = search(core, rid, batch="refresh")
    assert len(loads_job(core, grouped)["groups"]) == 2
    assert get(core, rid, "a")["current"]["options"] == {"minMs": 120}
    assert get(core, rid, "i")["current"]["id"] == grouped
    assert results(core, rid, grouped, "a")["coverage"]["included"] == 1
    assert results(core, rid, grouped, "i")["coverage"]["included"] == 2
    redo = search(core, rid, fromJobId=grouped, keys=["a"])
    assert loads_job(core, redo)["scope"] == {"sampleIds": [a]}
    assert get(core, rid, "i")["current"]["id"] == grouped
    overview = call(core, "overview", id=rid)
    assert {"a", "i", "u"} <= set(overview["searched"]) and not overview["pending"]


def test_voiced_run_uses_level_changes_and_gaps_not_pitch_jumps():
    def frames(power):
        data = np.column_stack((np.full(len(power), 220.), np.full(len(power), .5), power))
        speech = SimpleNamespace(f0_frames=lambda *args: (0, data, np.ones(len(data), dtype=bool)))
        return Frames(speech, "asset", 0., len(data) / 100)

    flat = frames(np.ones(24))
    flat.frames[12:, 0] = 440
    assert flat.voiced_run(.003, .238) == pytest.approx({"start": .003, "end": .238})
    flat.frames[8, 1] = .49
    assert flat.voiced_run(0., .24) == pytest.approx({"start": .09, "end": .24})
    assert flat.voiced_run(0., .02) is None
    assert flat.voiced_run(0., .03) == pytest.approx({"start": 0., "end": .03})
    assert frames(np.zeros(12)).voiced_run(0., .12) is None
    spike = frames([1.] * 8 + [20.] + [1.] * 8)
    assert spike.voiced_run(0., .17)["end"] == pytest.approx(.17)
    step = frames([1.] * 15 + [.1] * 20)
    assert .15 <= step.voiced_run(0., .35)["start"] <= .18
    # Two rounded energy peaks with a clearly voiced valley in between.
    t = np.arange(46) * .01
    speech = frames(sum(np.exp(-.5 * ((t - center) / .038) ** 2) for center in (.14, .32)))
    run = speech.voiced_run(0., .46)
    assert run["start"] < .14 < run["end"] < .23


def test_target_cost_only_uses_requested_phones_and_measured_runs():
    k = dict(label="k", effectiveMs=50, midi=None, spread=None)
    vowel = dict(label="a", effectiveMs=600, midi=60, spread=22, voicedRun=dict(start=.12, end=.22))
    def cost(ms, pitch=60, consonant=None):
        return score([k, vowel], query(dict(phones="k a", rank="target", conditions=[
            {} if consonant is None else {"targetMs": consonant}, {"targetMs": ms, "targetMidi": pitch},
        ])))

    assert cost(200) == pytest.approx((0, 6))
    assert cost(50, 66) == pytest.approx((0, 6))
    assert cost(200, 63, 25) == pytest.approx((0, 15))
    assert cost(200, 63, 100) == pytest.approx((0, 15))
    assert cost(100) == pytest.approx((0, 0))
    assert score([k], query(dict(phones="k", rank="voiced"))) == (0, -50)
    assert score([k, vowel], query(dict(phones="k a", conditions=[{}, {"maxMs": 500, "targetMs": 100}]))) is None
    vowel.update(voicedRun=None, label="N")
    assert score([vowel], query(dict(phones="N", conditions=[{"targetMs": 100}]))) == (1, 0)
    assert score([vowel], query(dict(phones="N", rank="target", conditions=[{"targetMidi": 61}]))) == (0, 1)


@pytest.mark.parametrize("rule", [{}, {"targetMs": 0}, {"targetMs": -1}])
def test_invalid_target_rejected(core, rule):
    for method, params in [
        ("search.pronunciation", dict(phones="a", conditions=[rule], rank="target")),
        ("voiceLibrary.overview", dict(id=role(core, []), filter=dict(rule, ranking="target"))),
    ]:
        response = core.dispatch(dict(id=1, m=method, p=params))
        assert not response["ok"] and response["e"]["code"] == "voice-library-invalid", response


def test_voiced_sort_recut_unknown_and_old_snapshot(core, monkeypatch):
    ids = [seed(core, 1. + i, [("a", .0, d)], pitch=51 if i == 2 else 57) for i, d in enumerate((.60, .48, .39))]
    rid = role(core, ids)
    def measured(self, start, end):
        if start < 2:
            return None
        return {"start": start, "end": min(end, start + .16) if start < 3 else end}
    monkeypatch.setattr(Frames, "voiced_run", measured)
    job = search(core, rid, keys=["a", "k"])
    assert [r["sampleId"] for r in results(core, rid, job, "a")["items"]] == ids
    criteria = {"ranking": "voiced"}
    ranked = results(core, rid, job, "a", filter=criteria)
    assert [r["sampleId"] for r in ranked["items"]] == ids[::-1]
    assert results(core, rid, job, "a", filter=criteria, limit=1, offset=2)["items"][0]["voicedRun"] is None
    # The 160 ms run wins at 200 ms. For 400 ms, shifting the longer take by six semitones costs less.
    target = {"targetMs": 400, "targetMidi": 57}
    shorter = dict(target, targetMs=200)
    assert results(core, rid, job, "a", filter=shorter, limit=1)["items"][0]["sampleId"] == ids[1]
    assert results(core, rid, job, "a", filter=dict(target, ranking="pitch"))["items"][0]["midi"] == 57
    assert results(core, rid, job, "a", filter=target, limit=1)["items"][0]["sampleId"] == ids[-1]
    for rank, conditions in (("voiced", []), ("target", [target])):
        _, groups = pronounce(core, "a", rank=rank, conditions=conditions)
        assert pronounce(core, "V", rank=rank, conditions=conditions)[1] == groups
        assert [g["hits"][0]["sampleId"] for g in groups] == ids[::-1]
        assert groups[-1]["hits"][0]["sounds"][0]["voicedRun"] is None
    row = ranked["items"][0]
    take = edit(core, rid, "a", "adopt", candidate={"jobId": job, "candidateId": row["id"]},
                marks={"start": row["start"], "onset": row["onset"], "end": 3.22})["takes"][0]
    assert take["raw"]["voicedRun"]["end"] == 3.22
    core.conn.execute("UPDATE job SET result=json_remove(result,'$.voicedPool') WHERE id=?", (job,))
    assert results(core, rid, job, "a", filter=criteria)["needsRescan"]
    assert results(core, rid, job, "a", filter=target)["needsRescan"]
    assert not results(core, rid, job, "a", filter={"ranking": "target", "targetMidi": 62}).get("needsRescan")
    assert not results(core, rid, job, "k", filter=criteria).get("needsRescan")


def test_delete_archived_role_is_scoped_and_versioned(core):
    sid = seed(core, 1., [("a", .05, .4)])
    rid, other = role(core, [sid]), role(core, [sid])
    for target in (rid, other):
        edit(core, target, "a", "add", manual=dict(assetId=core.aid, sourceVersion=1,
             start=1., onset=1.05, fixed=1.09, end=1.4))
    entry = edit(core, rid, "a", "list")
    call(core, "undo", roleId=rid, key="a", version=entry["version"])
    eid = core.conn.execute("SELECT id FROM voice_library_entry WHERE role_id=?", (rid,)).fetchone()[0]

    def rejected(version):
        return core.dispatch({"id": 1, "m": "voiceLibrary.deleteRole", "p": {"id": rid, "version": version}})["e"]["code"]

    assert rejected(1) == "voice-library-invalid"
    job = call(core, "search", roleId=rid, keys=["a"])
    archived = call(core, "updateRole", id=rid, version=1, archived=True)
    assert rejected(1) == "voice-library-changed"
    assert rejected(archived["version"]) == "voice-library-busy"
    core.conn.execute("UPDATE job SET status='cancelled' WHERE id=?", (job["id"],))
    assert call(core, "deleteRole", id=rid, version=archived["version"]) == {"deleted": 1}
    assert [r["id"] for r in call(core, "roles")] == [other]
    assert not core.conn.execute("SELECT 1 FROM edit_change WHERE entity_id IN (?,?)", (rid, eid)).fetchone()
    assert not core.conn.execute("SELECT 1 FROM voice_library_entry WHERE role_id=?", (rid,)).fetchone()
    assert sid in core.samples.rows_by_id([sid])
    remaining = get(core, other, "a")
    assert len(remaining["takes"]) == 1
    assert not call(core, "undo", roleId=other, key="a", version=remaining["version"])["takes"]
    assert not core.conn.execute("PRAGMA foreign_key_check").fetchall()


def ni_pair(core, rid):
    def raw(key, start, onset, fixed, end):
        take = edit(core, rid, key, "add", manual=dict(assetId=core.aid, sourceVersion=1,
                    start=start, onset=onset, fixed=fixed, end=end))["takes"][-1]
        return dict(key=key, takeId=take["id"], revision=take["revision"])
    return [raw("n.i", 1., 1.054, 1.079, 1.234), raw("i", 2., 2., 2.018, 2.8) | dict(joinMs=34)]


def utau_files(core, job):
    from ottosmasher.jobs.worker import HANDLERS

    path = core.jobs.jobs_dir / job["id"]
    path.mkdir(parents=True, exist_ok=True)
    HANDLERS[job["kind"]](loads_job(core, job["id"]), SimpleNamespace(job_dir=path, progress=lambda *_: None))
    folder = path / "voicebank"
    manifest = json.loads((folder / "manifest.json").read_text("utf8"))["takes"]
    lines = (folder / "oto.ini").read_text("cp932").splitlines()
    return {t["alias"]: (t, list(map(float, line.split(",")[1:])), wavfile.info(folder / t["file"]))
            for t, line in zip(manifest, lines, strict=True)}


def test_legacy_ni_last_part(core):
    rid = role(core)
    pair = ni_pair(core, rid)
    other = edit(core, rid, "i", "add", manual=dict(assetId=core.aid, sourceVersion=1, start=3., end=3.8))
    donors = call(core, "components", id=rid)
    assert len({(d["key"], d["take"]["raw"]["name"]) for d in donors}) == 2
    assert len(donors) == 3 and not any(d["key"] == "n" for d in donors)
    assert other["takes"][0]["raw"]["sourceStart"] != other["takes"][1]["raw"]["sourceStart"]
    cell = edit(core, rid, "n.i", "assemble", parts=pair)
    take = cell["takes"][-1]
    clip, = call(core, "handoff", roleId=rid, key="n.i", version=cell["version"],
                 takes=[dict(takeId=take["id"], revision=1)])["clips"]
    assert clip["savedBeat"] == pytest.approx(.2, abs=1/44100)
    assert clip["savedFixed"] == pytest.approx(.218, abs=1/44100)
    _, oto, info = utau_files(core, call(core, "exportUtau", id=rid, version=1))["ni2"]
    assert oto == pytest.approx([0, 218, -1000, 200, 0], abs=1000/44100 + 1e-6)
    assert info[-1] == clip["frames"] == pytest.approx(44100, abs=1)


def test_regions_recut_filter_version_and_undo(core):
    rid = role(core)
    head, vowel = ni_pair(core, rid)
    ref = dict(roleId=rid, key="n.i")
    regions = [dict(id="a", use="lead", vowel="a", start=.95, end=1.),
               dict(id="ni", use="head", start=1., end=1.15),
               dict(id="i", use="vowel", vowel="i", start=1.11, end=1.225),
               dict(id="end", use="tail", start=1.2, end=1.234)]
    def revise(**patch):
        return edit(core, rid, "n.i", "revise", takeId=head["takeId"], **patch)["takes"][0]
    original = get(core, rid, "n.i")["takes"][0]
    assert call(core, "retained", **ref, whole="unknown") == [original]
    for bad in [regions[:1]*2, [regions[0] | dict(start=-.01)], [regions[1] | dict(end=1.)],
                [regions[2] | dict(end=1.3)], [dict(id="v", use="vowel", start=1., end=1.1)]]:
        assert not core.dispatch({"id": 1, "m": "voiceLibrary.edit", "p": dict(
            **ref, version=get(core, rid, "n.i")["version"], op="revise", takeId=head["takeId"], regions=bad)})["ok"]
    raw = revise(regions=regions, whole="no")
    assert raw["raw"] == original["raw"]
    assert raw["regionMarks"]["ni"]["fixed"] == 1.079
    assert raw["regionMarks"]["i"]["onset"] == 1.11
    assert raw["regionMarks"]["end"]["fixed"] < 1.234
    assert call(core, "components", id=rid, use="vowel", vowel="i", whole="no") == [dict(key="n.i", take=raw)]
    assert not call(core, "retained", **ref, use="lead", vowel="i")
    assert call(core, "retained", **ref, use="lead", vowel="a") == [raw]
    assert call(core, "audition", **ref, takeId=raw["id"], regionId="a")["audio"]["start"] == .95
    assert call(core, "audition", **ref, takeId=raw["id"])["audio"]["start"] == 1.
    def attempt(part):
        return core.dispatch({"id": 1, "m": "voiceLibrary.audition", "p": dict(**ref, parts=[part, vowel])})
    assert attempt(head)["e"]["code"] == "voice-library-changed"
    cut = revise(marks={"end": 1.18})
    assert cut["regions"] == regions and cut["whole"] == "no"
    assert set(cut["regionMarks"]) == {"a", "ni"}
    assert not attempt(head | dict(revision=cut["revision"], regionId="i"))["ok"]
    assert not revise(regions=[], whole="unknown").get("regions")
    restored = call(core, "undo", **ref, version=get(core, rid, "n.i")["version"])
    assert restored["takes"][0] == cut
    call(core, "updateRole", id=rid, version=1, archived=True)
    call(core, "updateRole", id=rid, version=2, archived=False)
    assert get(core, rid, "n.i")["takes"][0] == cut


def test_ni_timing_frozen_regions_alignment_and_loops(core, monkeypatch):
    rid = role(core)
    pair = ni_pair(core, rid)
    head, vowel = pair
    timing = dict(part=0, takeId=head["takeId"])
    ref = dict(roleId=rid, key="n.i")
    old = edit(core, rid, "n.i", "assemble", parts=pair)["takes"][-1]
    ni = edit(core, rid, "n.i", "revise", takeId=head["takeId"], whole="no",
              regions=[dict(id="h", use="head", start=1., end=1.234)])["takes"][0]
    pair[0] = head | dict(revision=ni["revision"], regionId="h")
    cell = edit(core, rid, "n.i", "assemble", parts=pair, timing=timing)
    new = cell["takes"][-1]
    assert new["parts"][0]["region"]["use"] == "head"
    job = call(core, "exportUtau", id=rid, version=1)
    def preview(**kwargs):
        return call(core, "audition", **ref, **kwargs)["render"]
    assert preview(takeId=new["id"])["beat"] == pytest.approx(.054)
    assert preview(parts=pair, timing=timing)["fixed"] == pytest.approx(.079)
    alt = edit(core, rid, "m.i", "add", manual=dict(assetId=core.aid, sourceVersion=1, start=3., end=4.),
               regions=[dict(id="v", use="vowel", vowel="i", start=3.1, end=3.7)])["takes"][0]
    mi = dict(key="m.i", takeId=alt["id"], revision=1, regionId="v", joinMs=10)
    assert preview(parts=[pair[0], mi], timing=timing)["beat"] == pytest.approx(.054)
    triple = [vowel, pair[0], mi]
    middle = timing | dict(part=1, beatMs=5, fixedMs=1)
    plan = preview(parts=triple, timing=middle)
    assert plan["beat"] == pytest.approx(.859)
    assert plan["fixed"] == pytest.approx(.880)
    loop = preview(parts=triple, timing=middle, mode="loop", seam=2)
    assert loop["loopStart"] == pytest.approx(1.029 - .125, abs=2/44100)
    assert loop["key"] != preview(parts=triple, timing=middle, mode="loop", seam=1)["key"]
    for parts, bad in [([vowel, mi], timing), (pair, timing | dict(part=-1)), (pair, timing | dict(beatMs=50)),
                       (pair, timing | dict(fixedMs=1200)), (pair, timing | dict(part=4))]:
        assert not core.dispatch({"id": 1, "m": "voiceLibrary.edit", "p": dict(**ref,
            version=cell["version"], op="assemble", parts=parts, timing=bad)})["ok"]
    for part in [dict(key="n.i", takeId=new["id"], revision=1), ni_pair(core, role(core))[0]]:
        assert not core.dispatch({"id": 1, "m": "voiceLibrary.audition", "p": dict(**ref, parts=[part, mi])})["ok"]
    edit(core, rid, "n.i", "revise", takeId=ni["id"], marks={"end": 1.2})
    saved = get(core, rid, "n.i")
    with monkeypatch.context() as patch:
        patch.setattr("sys.platform", "darwin")
        a, b = call(core, "handoff", **ref, version=saved["version"], takes=[
            dict(takeId=old["id"], revision=1), dict(takeId=new["id"], revision=1, adjustMs=10)])["clips"]
    assert Path(a["original"]).read_bytes() == Path(b["original"]).read_bytes()
    assert b["savedBeat"] == pytest.approx(.054) and b["savedFixed"] == pytest.approx(.079)
    assert b["beat"] == a["beat"] == pytest.approx(.2, abs=1/44100)
    assert b["fixed"] == pytest.approx(.079 + b["padFrames"]/44100)
    assert b["padFrames"] / 44100 == pytest.approx(a["beat"] - .064, abs=1/44100)
    changed = edit(core, rid, "n.i", "revise", takeId=new["id"], timing=timing | dict(beatMs=2))
    assert changed["takes"][-1]["parts"] == new["parts"]
    assert preview(takeId=new["id"])["beat"] == pytest.approx(.056)
    files = utau_files(core, job)
    assert "ni" in files and files["ni2"][1][3] == pytest.approx(200, abs=.023)
    item, oto, info = files["ni3"]
    assert item["timing"] == timing
    assert oto == pytest.approx([0, 79, -1000, 54, 0], abs=.023)
    assert info[-1] == wavfile.info(a["original"])[-1]


def test_snapshot_copy_keeps_recut_donors_and_rejects_stale_or_broken_anchors(core):
    rid = role(core)
    head, vowel = ni_pair(core, rid)
    timing = dict(part=0, takeId=head["takeId"])
    ref = dict(roleId=rid, key="n.i")
    cell = edit(core, rid, "n.i", "assemble", parts=[head, vowel], timing=timing)
    source = cell["takes"][-1]
    saved = dict(takeId=source["id"], revision=1)
    parts = [part | dict(snapshot=saved | dict(part=i)) for i, part in enumerate((head, vowel))]
    edit(core, rid, "i", "revise", takeId=vowel["takeId"], marks={"end": 2.3})
    call_args = dict(**ref, parts=parts, timing=timing)
    def rejected(**p):
        return core.dispatch(dict(id=1, m="voiceLibrary.audition", p=call_args | p))
    assert rejected(parts=[head, vowel])["e"]["code"] == "voice-library-changed"
    assert rejected(parts=[parts[0], parts[1] | dict(snapshot=saved | dict(part=0))])["e"]["code"] == "voice-library-invalid"
    render = call(core, "audition", **call_args, waveform=True)["render"]
    assert render["tracks"][1]["offset"] == 8821
    assert render["tracks"][1]["frames"] == 35280
    assert render["frames"] == 44101
    assert call(core, "audition", **call_args, solo=1)["render"]["duration"] == pytest.approx(.8)
    alternate = call(core, "audition", **ref, parts=parts, timing=timing | dict(beatMs=1))["render"]
    assert alternate["key"] == render["key"] and alternate["beat"] == pytest.approx(.055)
    copied = edit(core, rid, "n.i", "assemble", parts=parts, timing=timing)
    assert copied["takes"][-1]["parts"] == source["parts"]
    assert get(core, rid, "i")["takes"][0]["raw"]["end"] == 2.3
    edit(core, rid, "n.i", "revise", takeId=source["id"], timing=timing | dict(beatMs=1))
    assert rejected()["e"]["code"] == "voice-library-changed"
    core.conn.execute("UPDATE voice_library_entry SET state=json_set(state,'$.takes[1].timing.part',7) WHERE id=?",
                      (cell["id"],))
    bad = core.dispatch(dict(id=1, m="voiceLibrary.audition", p=ref | dict(takeId=source["id"])))
    assert bad["e"]["args"]["reason"] == "anchor"


def test_fixed_pronunciation_groups_replay_and_invalidation(core):
    seq = [(label, i*.08, (i+1)*.08) for i, label in enumerate("sakanaka")]
    sid = seed(core, 1., seq, pitch=60)
    scope = dict(sampleIds=[sid])
    pronounce(core, "a", scope=scope)
    assert not core.search.results()
    job, rows = pronounce(core, "a k a", scope=scope, saveResult=True)
    header, = core.search.results()
    assert header["kind"] == "pronunciation"
    assert header["query"]["phones"] == "a k a" and header["query"]["scope"] == scope
    assert header["stats"]["hits"] == 2 and header["stats"]["samples"] == 1
    rid = header["id"]
    assert json.loads(core.conn.execute("SELECT result FROM job WHERE id=?", (job,)).fetchone()[0])["resultId"] == rid
    row, = core.search.page(rid)["rows"]
    assert row["state"] == "ok" and row["sampleId"] == sid
    assert [h["pronunciation"] for h in row["hits"]] == rows[0]["hits"]
    assert core.hits.resolve(rid, 0, 1)["start"] == rows[0]["hits"][1]["cuts"][0]["start"]
    assert not core.search.page(rid, 1)["rows"]
    core.conn.execute("UPDATE sample SET starred=1 WHERE id=?", (sid,))
    assert core.search.page(rid)["rows"][0]["state"] == "ok"
    core.conn.execute("UPDATE sample SET start=start+0.01 WHERE id=?", (sid,))
    assert core.search.page(rid)["rows"][0]["state"] == "changed"
    assert not core.dispatch({"id": 1, "m": "hits.resolve", "p": dict(resultId=rid, rank=0, index=0)})["ok"]
    core.search.close(rid)
    assert not core.search.results()
    pronounce(core, "z z z", scope=scope, saveResult=True)
    assert core.search.results()[0]["stats"]["samples"] == 0


def test_fixed_pronunciation_stale_after_disabling_alignment(core):
    sid = seed(core, 1., [("k", 0, .1), ("a", .1, .45)], pitch=60)
    job, _ = pronounce(core, "k a", scope={"sampleIds": [sid]}, saveResult=True)
    rid = core.search.results()[0]["id"]
    # An open result remains usable without the original task file.
    (core.jobs.jobs_dir / job / RESULT_DB).unlink()
    assert core.hits.resolve(rid, 0, 0)["start"] == 1.
    group = core.speech.groups(core.aid, 1, 1.45)[0]
    core.speech.archive(group["unitId"], group["version"])
    assert core.search.page(rid)["rows"][0]["state"] == "stale"
    failed = core.dispatch({"id": 1, "m": "hits.resolve", "p": dict(resultId=rid, rank=0, index=0)})
    assert failed["e"]["code"] == "hit-stale"
