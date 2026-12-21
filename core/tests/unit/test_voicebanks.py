from __future__ import annotations

import json
from types import SimpleNamespace

import numpy as np
import pytest

from analysis_helpers import add_analysis, add_segment
from ottosmasher.core.clock import now_iso
from ottosmasher.core.server import Core
from ottosmasher.media import peaks, wavfile


@pytest.fixture
def core(tmp_path, monkeypatch):
    # Child process priority is unrelated to creating the synthetic test recording.
    monkeypatch.setattr(peaks, "_low_priority", lambda: {})
    wav = tmp_path / "a.wav"
    t = np.arange(10 * 16000) / 16000
    wavfile.save_wav24(wav, (0.3 * np.sin(2 * np.pi * 220 * t))[:, None].astype(np.float32), 16000)
    monkeypatch.setenv("OTTO_STRICT_API", "1")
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


def test_retired_projects_stay_in_storage_but_are_not_corpora(core):
    state = json.dumps({"slots": [{"id": "retained"}]})
    core.conn.execute("INSERT INTO voicebank_project(id,name,kind,state,updated_at) VALUES (?,?,?,?,?)",
                      ("old", "Old", "utau", state, now_iso()))
    assert not rpc(core, "list")
    for method, params in [
        ("get", {"id": "old"}), ("update", {"id": "old", "version": 1, "name": "Changed"}),
        ("create", {"name": "New", "kind": "utau"}), ("presets", {}), ("search", {"id": "old", "version": 1}),
    ]:
        assert not core.dispatch({"id": 1, "m": "voicebanks." + method, "p": params})["ok"]
    assert [tuple(r) for r in core.conn.execute("SELECT id,state FROM voicebank_project")] == [("old", state)]
    p = rpc(core, "create", name="New", kind="corpus")
    args = {"id": p["id"], "version": p["version"]}
    assert not core.dispatch({"id": 1, "m": "voicebanks.exportPreview", "p": {**args, "target": "utau"}})["ok"]
    assert not core.dispatch({"id": 1, "m": "voicebanks.update", "p": {**args, "slot": {"id": "a"}}})["ok"]


def test_project_edit_archive_and_undo_preserve_version_history(core):
    original = rpc(core, "create", name="One", kind="corpus")
    assert "slots" not in original
    changed = edit(core, original, name="Two", scope={"text": "ka"})
    stale = core.dispatch({"id": 1, "m": "voicebanks.update", "p": {"id": original["id"], "version": 1, "name": "Three"}})
    assert stale["e"]["code"] == "voicebank-changed"
    closed = rpc(core, "archive", id=changed["id"], version=changed["version"], archived=True)
    assert rpc(core, "list")[0]["archived"]
    reopened = rpc(core, "undo", id=closed["id"], version=closed["version"])
    assert not reopened["archived"] and reopened["version"] > closed["version"]
    reverted = rpc(core, "undo", id=reopened["id"], version=reopened["version"])
    assert reverted["scope"] == original["scope"] and reverted["name"] == "One"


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
    state.update(slots=[], aliases=[], registers=[], searchOptions={}, searchCoverage=None)
    old = state["clips"][0]
    old.update(excluded=True, approvals={"diffsinger":None}, phones=[], spotCheck=True, issues=["missing-phones"])
    old["original"]["phones"] = []
    core.conn.execute("UPDATE voicebank_project SET state=? WHERE id=?", (json.dumps(state),p["id"]))
    p = edit(core,p,clip={"id":old["id"],"text":"metadata"})
    assert not ({"slots", "aliases", "registers", "searchOptions", "searchCoverage"} & p.keys())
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


def test_direct_selection_is_temporary_and_checks_inputs(core):
    ids = [core.samples.create(core.aid, a, a+.6, name="Speech", nature="speech")["id"] for a in (1., 4.)]
    draft = rpc(core, "selection", ids=ids)
    assert [clip["id"] for clip in draft["clips"]] == ids
    params = dict(ids=ids, snapshot=draft["snapshot"], target="wav-text", edits=[])
    assert len(rpc(core, "previewSelection", **params)["blockers"]) == 2
    params["edits"] = [{"id": ids[0], "speaker": "A", "text": "Temporary"}, {"id": ids[1], "excluded": True}]
    preview = rpc(core, "previewSelection", **params)
    assert preview["count"] == 1 and preview["items"][0]["speaker"] == "A"
    assert preview["skipped"] == [{"id": ids[1], "reason": "excluded"}]
    submit = dict(params, token=preview["token"])
    def reject(p):
        reply = core.dispatch({"id": 1, "m": "voicebanks.exportSelection", "p": p})
        return reply["e"]["args"]["reason"]
    assert reject(dict(submit, target="wav")) == "stale-preview"
    job = rpc(core, "exportSelection", **submit)
    payload = json.loads(core.conn.execute("SELECT params FROM job WHERE id=?", (job["id"],)).fetchone()[0])
    assert [clip["text"] for clip in payload["items"]] == ["Temporary"]
    assert rpc(core, "selection", ids=ids) == draft
    assert not rpc(core, "list")
    add_segment(core, 1., 1.6, "new transcript")
    assert reject(submit) == "stale-selection"
