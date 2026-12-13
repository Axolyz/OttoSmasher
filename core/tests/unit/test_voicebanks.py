from __future__ import annotations

import json
from types import SimpleNamespace

import msgspec
import numpy as np
import pytest

from analysis_helpers import add_analysis, add_segment
from ottosmasher.core.clock import new_id, now_iso
from ottosmasher.core.search_index import speech_keys
from ottosmasher.core.server import Core
from ottosmasher.core.voicebank_search import run
from ottosmasher.media import peaks, wavfile


@pytest.fixture
def core(tmp_path, monkeypatch):
    # Child process priority is unrelated to creating the synthetic test recording.
    monkeypatch.setattr(peaks, "_low_priority", lambda: {})
    wav = tmp_path / "a.wav"
    t = np.arange(10 * 16000) / 16000
    wavfile.save_wav24(wav, (0.3 * np.sin(2 * np.pi * 220 * t))[:, None].astype(np.float32), 16000)
    c = Core(tmp_path / "ws", agent_link=False)
    c.open()
    src = c.sources.add([str(wav)])[0]
    c.aid = src["assets"][0]["assetId"]
    c.sid = c.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (c.aid,)).fetchone()[0]
    yield c
    c.close()


def rpc(core, method, actor=None, **params):
    response = core.dispatch({"id": 1, "m": "voicebanks." + method, "p": params, "actor": actor})
    assert response["ok"], response
    return response["r"]


def edit(core, project, **params):
    return rpc(core, "update", id=project["id"], version=project["version"], **params)


def search_takes(core, project):
    job = rpc(core, "search", id=project["id"], version=project["version"])
    record = dict(core.conn.execute("SELECT * FROM job WHERE id=?", (job["id"],)).fetchone())
    folder = core.jobs.jobs_dir / job["id"]
    folder.mkdir(exist_ok=True, parents=True)
    result = run(json.loads(record["params"]), SimpleNamespace(job_dir=folder, progress=lambda *args: None))
    core.voicebanks._adopt_search(record, result)
    return rpc(core, "get", id=project["id"])


def test_project_edit_archive_and_undo_preserve_version_history(core):
    original = rpc(core, "create", name="One", kind="utau")
    assert len(original["slots"]) == 5
    changed = edit(core, original, name="Two", aliases=[{"alias": "ka", "phones": ["k", "a"]}])
    stale = core.dispatch({"id": 1, "m": "voicebanks.update", "p": {"id": original["id"], "version": 1, "name": "Three"}})
    assert stale["e"]["code"] == "voicebank-changed"
    closed = rpc(core, "archive", id=changed["id"], version=changed["version"], archived=True)
    assert rpc(core, "list")[0]["archived"]
    reopened = rpc(core, "undo", id=closed["id"], version=closed["version"])
    assert not reopened["archived"] and reopened["version"] > closed["version"]
    reverted = rpc(core, "undo", id=reopened["id"], version=reopened["version"])
    assert reverted["slots"] == original["slots"] and reverted["name"] == "One"


def test_voicebank_edit_uses_shared_history_without_exposing_raw_state_writes(core):
    project = rpc(core, "create", name="Bank", kind="corpus")
    update = rpc(core, "update", actor={"kind": "agent", "session": "bank-edit"},
                 id=project["id"], version=project["version"], name="Reviewed bank")
    history = core.edits.history(session="bank-edit")
    assert len(history) == 1 and history[0]["label"]["code"] == "voicebank-project" and history[0]["undoable"]
    raw = core.dispatch({"id": 2, "m": "edits.apply", "p": {"batch": {"ops": [{
        "entity": "voicebank_project", "id": project["id"], "version": update["version"], "fields": {"state": {}},
    }]}}})
    assert raw["e"]["code"] == "edit-unknown-entity"
    assert core.edits.undo_session("bank-edit")["undone"] == 1
    saved = rpc(core, "get", id=project["id"])
    assert saved["version"] > update["version"] and saved["name"] == "Bank" and not saved["canUndo"]


@pytest.mark.parametrize("target", ["wav", "wav-text", "gpt-sovits", "so-vits-svc"])
def test_unaligned_corpus_selection_preview_and_package(core, target):
    from ottosmasher.jobs.voicebank_export import run_job
    seg = add_segment(core, 1., 2., text="First line", speakers=[])
    ids = [core.samples.create(core.aid, a, a+.6, name="Unaligned", nature="speech")["id"] for a in (1., 4.)]
    p = rpc(core, "create", name="Corpus", kind="corpus")
    p = rpc(core, "collect", id=p["id"], version=p["version"], sampleIds=ids)
    assert len(p["clips"]) == 2
    clip = next(c for c in p["clips"] if c["sampleId"] == ids[0])
    other = next(c for c in p["clips"] if c != clip)
    assert clip["text"] == "First line" and not other["text"]
    assert "phones" not in clip and "approvals" not in clip
    def preview(project):
        return rpc(core, "exportPreview", id=p["id"], version=project["version"], target=target)
    paired = target in ("wav-text", "gpt-sovits")
    assert bool(preview(p)["blockers"]) == paired
    assert preview(p)["count"] == (1 if paired else 2)
    p = edit(core, p, clip={"id": other["id"], "excluded": True})
    first = preview(p)
    assert not first["blockers"] and first["count"] == 1
    assert first["skipped"] == [{"id":other["id"],"reason":"excluded"}]
    assert first["items"][0]["start"] == 1 and first["items"][0]["end"] == 1.6
    core.conn.execute("UPDATE text_segment SET text='Other' WHERE id=?", (seg,))
    assert bool(preview(p)["blockers"]) == paired
    if not paired:
        assert preview(p)["token"] == first["token"]
    p = edit(core, p, clip={"id": clip["id"], "refresh": True})
    pre = preview(p)
    assert not pre["blockers"]
    job = rpc(core, "export", id=p["id"], version=p["version"], target=target, token=pre["token"])
    params = json.loads(core.conn.execute("SELECT params FROM job WHERE id=?", (job["id"],)).fetchone()[0])
    path = core.ws.jobs / job["id"]
    path.mkdir(exist_ok=True)
    result = run_job(params, SimpleNamespace(job_dir=path, progress=lambda *args:None, emit=lambda *_:None))
    core.voicebank_exports._adopt({"id":job["id"], "params":json.dumps(params)}, result)
    root = core.ws.library / "Exports" / "Voicebanks"
    wav, = root.rglob("*.wav")
    assert wavfile.info(wav)[3] == 26460
    if target == "wav-text":
        assert wav.with_suffix(".txt").read_text().strip() == "Other"
    if target == "gpt-sovits":
        assert "|ja|Other" in next(root.rglob("annotation.list")).read_text()
    if target == "so-vits-svc":
        assert "dataset_raw" in wav.parts
    assert json.loads(next(root.rglob("manifest.json")).read_text())["items"][0]["id"] == clip["id"]


def test_old_corpus_exclusions_and_selection_survive_metadata_edits(core):
    sid = core.samples.create(core.aid, .5, 1.2, name="Old", nature="speech")["id"]
    p = rpc(core, "create", name="Old", kind="corpus")
    p = rpc(core, "collect", id=p["id"], version=p["version"], sampleIds=[sid])
    state = json.loads(core.conn.execute("SELECT state FROM voicebank_project WHERE id=?", (p["id"],)).fetchone()[0])
    old = state["clips"][0]
    old.update(excluded=True, approvals={"diffsinger":None}, phones=[], spotCheck=True, issues=["missing-phones"])
    old["original"]["phones"] = []
    core.conn.execute("UPDATE voicebank_project SET state=? WHERE id=?", (json.dumps(state),p["id"]))
    p = edit(core,p,clip={"id":old["id"],"text":"metadata"})
    assert p["clips"][0]["excluded"] and "spotCheck" not in p["clips"][0]
    stored = json.loads(core.conn.execute("SELECT state FROM voicebank_project WHERE id=?", (p["id"],)).fetchone()[0])
    assert stored["clips"][0]["approvals"] == old["approvals"]
    assert stored["clips"][0]["original"] == old["original"]


def test_linked_corpus_sample_does_not_collect_the_neighbor_in_its_padding(core):
    seg = add_segment(core, 1.0, 2.0, text="First line", speakers=["Speaker 1"])
    neighbor = add_segment(core, 2.0, 2.8, text="Next line", speakers=["Speaker 2"])
    phones = [{"label": "a", "start": 1.08, "end": 1.96}]
    add_analysis(core, 1.0, 2.0, phones, segment_id=seg)
    add_analysis(core, 2.0, 2.8, [{"label": "e", "start": 2.01, "end": 2.45}], segment_id=neighbor)
    sample = core.samples.create(core.aid, 0.9, 2.1, name="First with padding", nature="speech")["id"]
    core.conn.execute("UPDATE sample SET origin=? WHERE id=?", (json.dumps({"kind": "segment", "segment": seg}), sample))

    project = rpc(core, "create", name="Corpus", kind="corpus")
    project = rpc(core, "collect", id=project["id"], version=project["version"], sampleIds=[sample])
    clip = project["clips"][0]
    assert clip["speaker"] == "Speaker 1"
    assert clip["text"] == "First line"
    assert [clip["start"], clip["end"]] == [0.9, 2.1]
    assert not clip["stale"] and "phones" not in clip
    project = edit(core, project, clip={"id": clip["id"], "refresh": True})
    assert project["clips"][0]["original"] == clip["original"]


def test_utau_one_scan_keeps_five_per_capture_band_and_needs_review(core):
    phones = [{"label": "a", "start": 1.1, "end": 2.5}]
    add_analysis(core, 1.0, 2.6, phones)
    sid = core.samples.create(core.aid, 1.0, 2.6, name="Analyzed", nature="speech")["id"]
    key, has_analysis = speech_keys(core.conn, [sid])[sid]
    assert has_analysis
    onset = [1.1 + i * 0.17 for i in range(8)]
    size = len(onset)
    wire = {"id": sid, "window": [1.0, 2.6],
            "b": {"onset": onset, "lead": [x - 0.05 for x in onset], "end": [x + 0.15 for x in onset],
                  "vowel": ["a"] * size, "cons": [["k"]] * size, "midi": [57.0] * 7 + [72.0],
                  "spread": [12.0] * size, "coverage": [0.9] * size, "sustain": [x + 0.13 for x in onset],
                  "char": ["character:Speaker 1"] * size}}
    core.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                      (sid, key, msgspec.msgpack.encode(wire), now_iso()))
    alternate = new_id()
    core.conn.execute(
        "INSERT INTO sound_asset(id,source_id,origin,media_file_id,stream_ordinal,duration,mapping,created_at)"
        " SELECT ?,source_id,origin,media_file_id,stream_ordinal,9.5,'[[0,0.5],[9.5,10]]',created_at FROM sound_asset WHERE id=?",
        (alternate, core.aid),
    )
    core.conn.execute(
        "INSERT INTO asset_storage(asset_id,range_start,range_end,media_file_id,kind)"
        " SELECT ?,range_start,range_end,media_file_id,kind FROM asset_storage WHERE asset_id=?",
        (alternate, core.aid),
    )
    alt_sample = core.samples.create(alternate, 0.5, 2.1, name="Alternate", nature="speech")["id"]
    # The better duplicate is seen after the original candidate and uses a different asset clock.
    core.conn.execute("UPDATE sample SET created_at='2000-01-01T00:00:00Z' WHERE id=?", (alt_sample,))
    alt_key, alt_analyzed = speech_keys(core.conn, [alt_sample])[alt_sample]
    assert alt_analyzed
    alt_wire = {"id": alt_sample, "window": [0.5, 2.1], "b": {
        "onset": [0.6], "lead": [0.55], "end": [0.75], "vowel": ["a"], "cons": [["k"]],
        "midi": [57.0], "spread": [2.0], "coverage": [0.99], "sustain": [0.73], "char": ["character:Speaker 1"],
    }}
    core.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                      (alt_sample, alt_key, msgspec.msgpack.encode(alt_wire), now_iso()))
    p = rpc(core, "create", name="CV", kind="utau")
    p = edit(core, p, scope={"sampleIds": [sid, alt_sample, sid]}, registers=[{**p["registers"][0], "maxMidi": 64},
                                  {"id": "high", "name": "C5", "captureMinMidi": 69, "captureMidi": 72, "captureMaxMidi": 76,
                                   "minMidi": 65, "maxMidi": 127}])
    assert p["scope"]["sampleIds"] == [sid, alt_sample]
    p = search_takes(core, p)
    low, high = (next(s for s in p["slots"] if s["registerId"] == r and s["alias"] == "\u3042") for r in ("main", "high"))
    assert len(low["candidates"]) == 5 and len(high["candidates"]) == 1
    assert low["candidates"][0]["speaker"] == "Speaker 1"
    assert low["candidates"][0]["assetId"] == alternate
    assert low["candidates"][0]["sourceRange"] == pytest.approx([1.1, 1.23])
    assert low["candidates"][0]["contextRange"] == pytest.approx([0.5, 2.1])
    assert sum(c["sourceRange"] == pytest.approx([1.1, 1.23]) for c in low["candidates"]) == 1
    assert low["candidates"][0]["start"] == low["candidates"][0]["onset"]
    assert not low["approved"] and low["selected"] is None
    p = edit(core, p, slot={"id": low["id"], "selectedId": low["candidates"][0]["id"], "approve": True})
    assert p["slots"][0]["approved"] and p["slots"][0]["reviewer"] == {"actor": "user"}
    p = edit(core, p, scope={"sourceId": core.sid})
    assert p["slots"][0]["approved"] and p["slots"][0]["candidates"] == []


def test_utau_ranks_trimmed_vowels_and_saves_search_preferences(core):
    phones = [
        {"label": label, "start": start, "end": end}
        for label, start, end in [("a", 1.1, 1.16), ("i", 1.16, 1.45), ("a", 1.5, 1.71), ("a", 2.0, 2.12), ("a", 2.4, 2.63)]
    ]
    add_analysis(core, 1.0, 2.8, phones)
    sid = core.samples.create(core.aid, 1.0, 2.8, name="Vowels", nature="speech")["id"]
    key, analyzed = speech_keys(core.conn, [sid])[sid]
    assert analyzed
    wire = {"id": sid, "window": [1.0, 2.8], "b": {
        "onset": [1.1, 1.5, 2.0, 2.4], "lead": [1.1, 1.5, 2.0, 2.4], "end": [1.45, 1.71, 2.12, 2.63],
        "vowel": ["a"] * 4, "cons": [[]] * 4, "members": [[0, 1], [2], [3], [4]], "midi": [57.0, 59.0, 57.0, 61.0],
        "spread": [2.0, 50.0, 5.0, 5.0], "coverage": [1.0] * 4, "sustain": [1.44, 1.71, 2.12, 2.63], "char": [None] * 4,
    }}
    core.conn.execute("INSERT INTO speech_index(sample_id,input_key,status,data,built_at) VALUES (?,?,'ok',?,?)",
                      (sid, key, msgspec.msgpack.encode(wire), now_iso()))
    project = rpc(core, "create", name="Search preferences", kind="utau")
    project = search_takes(core, project)
    default_options = {"minVowelMs": 80, "priority": "duration", "preferTargetPitch": False}
    assert project["searchOptions"] == default_options
    slot = project["slots"][0]
    assert [c["onset"] for c in slot["candidates"]] == [1.5, 2.0]
    chosen = slot["candidates"][0]["id"]
    project = edit(core, project, slot={"id": slot["id"], "selectedId": chosen, "approve": True})

    settings = {"minVowelMs": 60, "priority": "stability", "preferTargetPitch": True}
    project = edit(core, project, searchOptions=settings)
    assert project["searchOptions"] == settings and project["searchCoverage"] is None
    assert project["slots"][0]["candidates"] == []
    project = search_takes(core, project)
    slot = project["slots"][0]
    assert slot["approved"] and slot["selected"]["id"] == chosen
    assert [c["onset"] for c in slot["candidates"]] == [1.1, 2.0, 1.5]
    assert slot["candidates"][0]["end"] == pytest.approx(1.16)
    assert "short-vowel" in slot["candidates"][0]["issues"]


def test_frozen_selection_intersects_filters_and_rejects_missing_samples(core):
    add_analysis(core, 1.0, 2.6, [{"label": "a", "start": 1.1, "end": 2.5}])
    keep = core.samples.create(core.aid, 1.0, 2.0, name="Keep", nature="speech")["id"]
    hidden = core.samples.create(core.aid, 2.0, 2.6, name="Other", nature="speech")["id"]
    p = rpc(core, "create", name="Corpus", kind="corpus")
    p = edit(core, p, scope={"sampleIds": [keep, hidden], "text": "Keep"})
    p = rpc(core, "collect", id=p["id"], version=p["version"])
    assert [clip["sampleId"] for clip in p["clips"]] == [keep]
    assert p["collectionCoverage"]["attempted"] == 1
    p = rpc(core, "collect", id=p["id"], version=p["version"], sampleIds=[hidden])
    assert p["collectionCoverage"]["attempted"] == 0
    core.conn.execute("DELETE FROM sample WHERE id=?", (keep,))
    reply = core.dispatch({"id": 1, "m": "voicebanks.collect", "p": {"id": p["id"], "version": p["version"]}})
    assert reply["e"] == {"code": "sample-not-found", "args": {"id": keep}}
    p = edit(core, p, scope={"sampleIds": []})
    p = rpc(core, "collect", id=p["id"], version=p["version"])
    assert p["collectionCoverage"]["attempted"] == 0
