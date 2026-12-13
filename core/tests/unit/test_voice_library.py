"""Search identity, transitions, edits and composition share the production Core API."""

from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from types import SimpleNamespace

import msgspec
import numpy as np
import pytest

from analysis_helpers import add_analysis, add_segment
from ottosmasher.core.clock import now_iso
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


def test_presearch_recommendation_updates_after_review_without_moving_applied_bands(core):
    phones = [("a", 0.05, 0.21), ("i", 0.21, 0.36), ("a", 0.36, 0.53)]
    ids = [seed(core, i + 1.0, phones, pitch=pitch) for i, pitch in enumerate([57, 58, 63, 64, 65])]
    rid = role(core, ids)
    jid = search(core, rid, mode="pronunciations", keys=["a", "i"])
    base = call(core, "recommend", roleId=rid)
    assert base["jobId"] == jid
    assert len(base["cuts"]) == 1
    assert [b["reserved"] for b in base["bands"]] == [2, 2]
    role_row = call(core, "roles")[0]
    spec = {"mode": "pronunciations", "color": "main", "cuts": [62]}
    updated = call(core, "updateRole", id=rid, version=role_row["version"], presearchBands=spec)
    assert updated["presearchBands"] == [spec]

    low, high = results(core, rid, jid, "a")["groups"]
    assert (low["count"], high["count"], high["low"]) == (4, 6, 62)
    chosen = high["items"][0]
    focused = high["items"][-1]
    assert results(core, rid, jid, "a", focus=focused["id"], limit=1)["groups"][1]["items"] == [focused]
    kept = edit(core, rid, "a", "adopt", candidate={"jobId": jid, "candidateId": chosen["id"]})
    assert kept["regions"] == []
    for item in results(core, rid, jid, "a", limit=100)["groups"][1]["items"]:
        if item["runId"] != chosen["runId"]:
            edit(core, rid, "a", "exclude", candidate={"jobId": jid, "candidateId": item["id"]})
    latest = call(core, "recommend", roleId=rid, priorities=[{"key": "a", "midi": 66}])
    assert latest["cuts"] == [62]
    assert latest["gaps"][0]["priority"] and latest["gaps"][0]["target"] == 66
    gap = next(item for item in latest["gaps"] if item["key"] == "a" and not item["priority"])
    assert (gap["reviewed"], gap["strong"], gap["available"]) == (1, 1, 1)
    # The other occurrence in the retained utterance is not a new reserve.
    assert gap["candidate"]["jobId"] == jid
    local = search(core, rid, keys=["a"], options={"minMidi": 55, "maxMidi": 59})
    assert results(core, rid, local, "a")["groups"][0]["id"] == "48"
    current = call(core, "recommend", roleId=rid, recalculate=True)
    assert current["cuts"] != latest["cuts"]
    assert call(core, "roles")[0]["presearchBands"] == [spec]


def test_presearch_suggests_neighbor_audition_and_skips_invalidated_source(core):
    good = seed(core, 1., [("a", 0.05, 0.4)], pitch=61)
    high = seed(core, 2., [("i", 0.05, 0.4)], pitch=65)
    rid = role(core, [good, high])
    jid = search(core, rid, mode="pronunciations", keys=["a", "i"])
    recommendation = call(core, "recommend", roleId=rid, cuts=[63])
    gap = next(row for row in recommendation["gaps"] if row["key"] == "a" and row["band"] == 63)
    assert gap["outside"] and gap["available"] == 0 and gap["candidate"]["jobId"] == jid
    core.conn.execute("UPDATE sample SET version=version+1 WHERE id=?", (good,))
    updated = call(core, "recommend", roleId=rid, cuts=[63])
    gap = next(row for row in updated["gaps"] if row["key"] == "a" and row["band"] == 63)
    assert gap["candidate"] is None and gap["available"] == 0


def test_short_candidates_reappear_without_search_and_keep_review_decisions(core):
    short = seed(core, 1.0, [("a", 0.1, 0.155)], pitch=57)
    long = seed(core, 2.0, [("a", 0.1, 0.29)], pitch=57)
    rid = role(core, [short, long])
    jid = search(core, rid, mode="pronunciations", keys=["a"])
    assert [r["sampleId"] for r in results(core, rid, jid, "a")["groups"][0]["items"]] == [long]
    low = {"minMs": 50}
    loose = results(core, rid, jid, "a", filter=low, previousFilter={})
    first, second = loose["groups"][0]["items"]
    assert first["sampleId"] == long and second["sampleId"] == short
    assert loose["newlyVisible"] == [second["id"]] and not loose.get("needsRescan")
    strict = results(core, rid, jid, "a", filter={"minMs": 100}, selected=second["id"])
    assert strict["outsideFilter"] and strict["selected"] == second
    overview = call(core, "overview", id=rid, cellFilters={"a": low})
    assert overview["entries"][0]["suggestions"] == 2
    base = call(core, "recommend", roleId=rid, filter={"minMs": 100}, priorities=[{"key": "a", "midi": 57, "minMs": 50}])
    assert base["gaps"][0]["priority"] and base["gaps"][0]["strong"] == 2
    assert base["gaps"][0]["filter"] == low and base["gaps"][1]["strong"] == 1
    assert call(core, "recommend", roleId=rid, filter={"minMs": 100}, cellFilters={"a": low})["bands"][0]["reserved"] == 1
    edit(core, rid, "a", "adopt", candidate={"jobId": jid, "candidateId": second["id"]}, marks={"fixed": second["onset"] + 0.012})
    assert results(core, rid, jid, "a", filter={"minMs": 100})["retainedMatching"] == 0
    assert results(core, rid, jid, "a", filter=low)["retainedMatching"] == 1
    unrelated = edit(core, rid, "a", "exclude", candidate={"jobId": jid, "candidateId": first["id"]})
    assert unrelated["takes"][0]["raw"]["fixed"] == pytest.approx(second["onset"] + 0.012)
    assert not results(core, rid, jid, "a", filter=low)["groups"]
    after = call(core, "recommend", roleId=rid, filter={"minMs": 100})
    assert after["gaps"][0]["kept"] == 1 and after["gaps"][0]["reviewed"] == 0


def test_kept_recording_survives_a_star_caption_retiming_and_retired_alignment(core):
    sid = seed(core, 1.0, [("a", 0.05, 0.4)], pitch=57)
    rid = role(core, [sid])
    jid = search(core, rid, keys=["a"])
    item = results(core, rid, jid, "a")["groups"][0]["items"][0]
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
    candidate = results(core, rid, jid, "a")["groups"][0]["items"][0]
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
    baseline = results(core, rid, jid, "a")["groups"][0]["items"][0]
    edit(core, rid, "a", "exclude", candidate={"jobId": jid, "candidateId": baseline["id"]})
    low = {"minMs": 50}
    assert results(core, rid, jid, "a", filter=low)["needsRescan"]
    assert call(core, "recommend", roleId=rid, filter=low)["rescanJobId"] == jid
    redo = search(core, rid, fromJobId=jid)
    assert loads_job(core, redo)["keys"] == ["a"]
    assert [r["sampleId"] for r in results(core, rid, redo, "a", filter=low)["groups"][0]["items"]] == [short]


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
        assert group["id"] == "unknown"
        assert {r["sampleId"] for r in group["items"]} == ({good, overlap} if key.startswith("i>") else {good})
        for candidate in group["items"]:
            assert ("boundary-overlap" in candidate["issues"]) == (candidate["sampleId"] == overlap)
    original = next(r for r in results(core, rid, jid, "i>k")["groups"][0]["items"] if r["sampleId"] == good)
    assert original["start"] == pytest.approx(1.11)
    assert original["effectiveMs"] == pytest.approx(30)
    assert original["transition"]["kind"] == "vc"
    assert original["transition"]["alignedConsonantMs"] == pytest.approx(30)
    assert original["transition"]["consonantMs"] is None
    assert not results(core, rid, jid, "i>k", filter={"minConsonantMs": 5})["groups"]
    assert results(core, rid, jid, "i>k", filter={"minConsonantMs": 0})["groups"]
    assert not results(core, rid, jid, "i>k.a", filter={"minMs": 401})["groups"]
    assert results(core, rid, jid, "i>k.a", filter={"minMs": 150})["groups"]
    assert not results(core, rid, jid, "i>k.a", filter={"minTailMs": 30})["groups"]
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
    matches = results(core, role_id, jid, "i>k.a")["groups"][0]["items"]
    assert {m["speaker"] for m in matches} == {"One", "Two", None}
    assert any(m["speaker"] is None and "speaker-uncertain" in m["issues"] for m in matches)
    assert group not in {m["sampleId"] for m in matches}
    core.conn.execute("INSERT OR IGNORE INTO sample_effective_tag(sample_id,tag) VALUES (?,?)", (wide, "character:One"))
    narrowed = search(core, role_id, keys=["k.a"], scope={"sampleIds": [wide], "filters": {"expr": "character:One"}})
    picks = results(core, role_id, narrowed, "k.a")["groups"][0]["items"]
    assert "One" in {m["speaker"] for m in picks} and "Two" not in {m["speaker"] for m in picks}


def test_color_search_and_anchors_keep_shared_takes_and_legacy_main(core):
    sample = seed(core, 1.0, [("a", 0.05, 0.5)], pitch=57)
    rid = role(core, [sample])
    current = call(core, "roles")[0]
    soft = call(core, "updateRole", id=rid, version=current["version"], colorEdit={"name": "Soft"})["colors"][-1]["id"]
    main_job = search(core, rid, keys=["a"])
    soft_job = search(core, rid, color=soft, keys=["a"])
    assert get(core, rid, "a")["local"]["id"] == main_job
    assert call(core, "entry", roleId=rid, key="a", color=soft)["local"]["id"] == soft_job
    candidate = results(core, rid, main_job, "a")["groups"][0]["items"][0]
    retained = edit(core, rid, "a", "adopt", candidate={"jobId": main_job, "candidateId": candidate["id"]})
    take = retained["takes"][0]["id"]
    edit(core, rid, "a", "anchor", takeId=take, midi=48)
    shared = edit(core, rid, "a", "share", takeId=take, targetColor=soft)
    colored = call(core, "edit", roleId=rid, key="a", color=soft, version=shared["version"], op="anchor", takeId=take, midi=72)
    assert colored["takes"][0]["anchor"] == 72
    assert get(core, rid, "a")["takes"][0]["anchor"] == 48
    revised = call(core, "edit", roleId=rid, key="a", color=soft, version=colored["version"], op="revise", takeId=take, marks={"end": 1.45})
    assert get(core, rid, "a")["takes"][0]["raw"]["end"] == pytest.approx(1.45)
    disconnected = call(core, "edit", roleId=rid, key="a", color=soft, version=revised["version"], op="remove", takeId=take)
    assert not disconnected["takes"] and get(core, rid, "a")["takes"][0]["id"] == take
    old = core.conn.execute("SELECT state FROM voice_library_entry WHERE id=?", (revised["id"],)).fetchone()
    legacy = json.loads(old[0])
    legacy_take = legacy["takes"][0]
    legacy_take.update(legacy_take.pop("memberships")["main"])
    core.conn.execute("UPDATE voice_library_entry SET state=? WHERE id=?", (json.dumps(legacy), revised["id"]))
    assert get(core, rid, "a")["takes"][0]["anchor"] == 48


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
    assert not passes(raw, "o>k", {"minConsonantMs": 40}, {})
    assert passes(raw, "o>k", {"minConsonantMs": 30, "minTailMs": 75}, {})
    assert not passes(raw, "o>k", {"minConsonantMs": 30, "minTailMs": 85}, {})


def test_song_transition_prefers_observed_interval_when_coverage_is_similar():
    from ottosmasher.core.voice_library_recommendation import Evidence, recommend

    items = [
        Evidence(("line1",), 67, 1, "job", "first", True, -2),
        Evidence(("line2",), 67, 1, "job", "second", True, 2),
    ]
    for previous, expected in [(65, "second"), (69, "first")]:
        priority = {"key": "i>k.a", "midi": 67, "previousMidi": previous}
        _, _, gaps = recommend({"i>k.a": items}, ["i>k.a"], [], [(priority, items, {})])
        assert gaps[0]["candidate"]["candidateId"] == expected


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
    item = results(core, rid, jid, "a")["groups"][0]["items"][0]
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
