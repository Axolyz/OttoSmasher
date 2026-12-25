"""单集端点覆盖、证据有效性、复听和后台补查。"""

import queue
import wave

import numpy as np
import pytest

from ottosmasher.algo import subtitle_quality as qc
from ottosmasher.core.json_codec import dumps
from ottosmasher.core.errors import CoreError
from ottosmasher.core.subtitle_quality import SubtitleQuality
from test_text_layer import setup
from test_tracks import asset, set_default


@pytest.fixture
def service(db, tmp_path):
    callbacks = queue.Queue()
    q = SubtitleQuality(db, tmp_path, callbacks.put, lambda *args: None)
    yield q, lambda: callbacks.get(timeout=10)()
    q.shutdown()


def track(db, sid, tmp_path, vocal=False, bad=False):
    aid = asset(db, sid, origin="separation" if vocal else "stream", roles=["vocal"] if vocal else [])
    path = tmp_path / (aid + ".wav")
    if bad:
        path.write_bytes(b"bad")
    else:
        t = np.arange(qc.RATE * 12) / qc.RATE
        x = np.sin(2 * np.pi * 500 * t) * 12000 * (((t > 0.8) & (t < 2.2)) | ((t > 3.3) & (t < 3.9)))
        with wave.open(str(path), "wb") as f:
            f.setparams((1, 2, qc.RATE, 0, "NONE", ""))
            f.writeframes(x.astype("<i2").tobytes())
    st = path.stat()
    mid = db.execute("SELECT media_file_id FROM sound_asset WHERE id=?", (aid,)).fetchone()[0]
    db.execute("UPDATE media_file SET path=?,file_snapshot=? WHERE id=?",
               (path.name, dumps({"size": st.st_size, "mtime_ns": st.st_mtime_ns}), mid))
    db.execute("INSERT INTO asset_storage(asset_id,range_start,range_end,media_file_id,kind) VALUES(?,0,100,?,'primary')", (aid, mid))
    return aid, path


def test_mix_opt_in_measure_and_review(db, tmp_path, service, monkeypatch):
    sid, edits, _ = setup(db, tmp_path, [(1, 2, "a"), (3, 4, "b"), (5, 6, "c")])
    q, finish = service
    original = (tmp_path / "a.srt").read_bytes()
    mix, path = track(db, sid, tmp_path)
    q.schedule(None)
    waiting = q.scan(sid)
    assert (waiting["status"], waiting["timelineChecked"], waiting["audioChecked"]) == ("waiting", 6, 0)
    assert not q.pending and not any(r["token"] for r in waiting["rows"])
    q.configure(sid, mix)
    assert q.scan(sid)["status"] == "pending"
    finish()
    result = q.scan(sid, "wide")
    assert result["status"] == "ready" and result["audioChecked"] == 6
    a, b, c = result["rows"]
    assert a["head"]["reason"] == a["tail"]["reason"] == "cut"
    assert 180 <= a["tail"]["measurement"]["outsideMs"] <= 220
    assert b["head"]["reason"] == b["tail"]["reason"] == "padding"
    assert c["head"]["reason"] == "quiet"
    assert len(db.execute("SELECT energy FROM subtitle_quality").fetchone()[0]) == 1200 * 2
    monkeypatch.setattr(qc, "boundary", lambda *args: pytest.fail("filter recomputed audio"))
    assert q.scan(sid, "strong")["selected"] < result["selected"]
    monkeypatch.undo()
    q.listened(sid, [a["token"], b["token"]], True)
    assert q.scan(sid, "wide")["selectedListened"] == 2
    assert q.scan(sid, "strong")["remaining"] == 1
    edits.apply({"ops": [{"entity": "segment", "id": a["id"], "version": a["version"], "fields": {"end": 2.3}}]})
    now = q.scan(sid, "wide")
    assert now["selectedListened"] == 0 and now["rows"][1]["head"]["gapMs"] == 700
    assert now["rows"][2]["token"] == c["token"]
    assert now["rows"][0]["tail"]["reason"] == "padding"
    with pytest.raises(CoreError, match="subtitle-evidence-changed"):
        q.listened(sid, [c["token"], a["token"]], True)
    assert q.scan(sid)["remaining"] == 3
    edits.undo()
    assert q.scan(sid, "wide")["selectedListened"] == 2
    q.listened(sid, [a["token"]], False)
    assert q.scan(sid, "wide")["selectedListened"] == 1
    assert (tmp_path / "a.srt").read_bytes() == original
    path.unlink()
    assert q.scan(sid)["status"] == "failed" and q.scan(sid)["audioChecked"] == 0


def test_vocals_late_result_partial_and_error(db, tmp_path, service):
    sid, edits, _ = setup(db, tmp_path, [(1, 2, "a"), (11, 14, "b")])
    q, finish = service
    vocal, _ = track(db, sid, tmp_path, True)
    mix, _ = track(db, sid, tmp_path, bad=True)
    with pytest.raises(CoreError):
        q.configure(sid, vocal)
    set_default(edits, db, sid, "vocal", vocal)
    q.schedule(None)
    assert q.pending.get(sid)
    q.configure(sid, mix)
    finish()  # 迟到的人声轨结果
    assert q.scan(sid)["status"] == "pending"
    finish()
    assert q.scan(sid)["status"] == "failed"
    assert q.scan(sid)["error"]["code"] == "decode-failed"
    q.configure(sid, None)
    finish()
    result = q.scan(sid)
    assert result["assetId"] == vocal and result["status"] == "partial"
    assert result["audioChecked"] == 3 and not result["rows"][1]["token"]
    assert result["rows"][1]["tail"]["reason"] == "unchecked"
    set_default(edits, db, sid, "vocal", None)
    assert q.scan(sid)["status"] == "waiting"


def test_shared_boundary_and_low_level_noise():
    db = np.full(800, -75.0)
    db[40:220] = -22
    edge = qc.boundary(db, 2, 1, False)
    assert qc.classify(edge, 0) == ("shared", 3)
    assert qc.classify(edge, 1000) == ("cut", 3)
    assert qc.classify(qc.boundary(db, 2.25, 1, False), None) == ("clear", 0)
    assert qc.boundary(db, 0, 1, True)["outsideDb"] is None
    assert qc.boundary(db, 9, 7, False) is None


def test_one_sided_energy_is_evidence_but_not_continuity():
    db = np.full(300, -90.0)
    db[70:100] = -24
    db[105:180] = -20
    head = qc.boundary(db, 1, 2, True)
    assert head["activeMs"] == 0 and head["outsideMs"] == 300
    assert qc.classify(head, 400) == ("outside", 2)
    assert qc.classify(head, 0) == ("clear", 0)


def test_nested_overlap_without_audio_and_live_split(db, tmp_path, service):
    sid, edits, layer = setup(db, tmp_path, [(1, 5, "abc"), (2, 3, "b"), (4, 6, "c")])
    q, finish = service
    q.schedule({sid})
    q.schedule({sid})
    assert q.queued == {sid}
    finish()
    scan = q.scan(sid, "all")
    assert scan["status"] == "waiting" and scan["timelineChecked"] == 6 and not scan["audioChecked"]
    assert scan["selected"] == scan["flagged"] == 3
    assert [r["head"]["gapMs"] for r in scan["rows"]] == [None, -3000, -1000]
    first = scan["rows"][0]
    layer.split(first["id"], first["version"], 1.5, "a", "bc")
    assert q.scan(sid)["totalEndpoints"] == 8
    edits.undo()
    assert q.scan(sid)["totalEndpoints"] == 6


def test_restart_reuses_track_and_listening(db, tmp_path, service):
    sid, _, _ = setup(db, tmp_path, [(1, 2, "a")])
    q, finish = service
    mix, path = track(db, sid, tmp_path)
    q.configure(sid, mix)
    finish()
    q.listened(sid, [q.scan(sid)["rows"][0]["token"]], True)
    fresh = SubtitleQuality(db, tmp_path, lambda fn: fn(), lambda *args: None)
    try:
        fresh.schedule(None)
        assert fresh.scan(sid)["selectedListened"] == 1 and not fresh.pending
        with path.open("ab") as f:
            f.write(b"x")
        result = fresh.scan(sid)
        assert result["status"] == "failed" and result["error"]["code"] == "source-changed"
        assert not result["audioChecked"] and not result["rows"][0]["listened"]
    finally:
        fresh.shutdown()


def test_oped_filters_only_wholly_contained_lines(db, tmp_path, service):
    from ottosmasher.core.clock import new_id, now_iso

    sid, _, _ = setup(db, tmp_path, [(1, 2, "a"), (3, 4, "b"), (5, 6, "c")])
    q, finish = service
    mix, _ = track(db, sid, tmp_path)
    q.configure(sid, mix)
    finish()
    q.listened(sid, [q.scan(sid)["rows"][0]["token"]], True)
    before = q.scan(sid, "all")
    for kind, start, end in [("OP", 1, 3.5), ("ED", 5, 6)]:
        db.execute("INSERT INTO oped(id,source_id,kind,start,end,origin,created_at,updated_at) VALUES(?,?,?,?,?,'manual',?,?)",
                   (new_id(), sid, kind, start, end, now_iso(), now_iso()))
    after = q.scan(sid, "all")
    assert [(r["oped"], r["selected"]) for r in after["rows"]] == [("OP", False), (None, True), ("ED", False)]
    assert (after["selected"], after["selectedListened"]) == (1, 0)
    for key in ("flagged", "remaining", "audioChecked", "timelineChecked", "totalEndpoints"):
        assert after[key] == before[key]
    shown = q.scan(sid, "all", include_oped=True)
    assert (shown["selected"], shown["selectedListened"]) == (3, 1)


@pytest.mark.parametrize("gap,ms,expected", [
    (-1, 20, ("shared", 1)), (-1, 60, ("shared", 2)),
    (0, 20, ("shared", 3)), (35, 20, ("shared", 3)), (39, 60, ("shared", 3)),
    (40, 60, ("cut", 2)), (20, 10, ("clear", 0)),
])
def test_shared_boundary_is_local_not_proof_of_a_turn(gap, ms, expected):
    edge = {"silent": False, "quietMs": 0, "outsideMs": ms, "activeMs": 120}
    assert qc.classify(edge, gap) == expected


def test_near_turn_prioritizes_both_lines_and_keeps_listening(db, tmp_path, service):
    sid, _, _ = setup(db, tmp_path, [(0.8, 1.5, "a"), (1.52, 2.2, "b")])
    q, finish = service
    mix, _ = track(db, sid, tmp_path)
    q.configure(sid, mix)
    finish()
    rows = q.scan(sid, "wide")["rows"]
    assert rows[0]["tail"]["reason"] == rows[1]["head"]["reason"] == "shared"
    q.listened(sid, [rows[0]["token"]], True)
    strong = q.scan(sid, "strong")
    assert (strong["selected"], strong["selectedListened"], strong["remaining"]) == (2, 1, 1)
    assert [r["token"] for r in strong["rows"]] == [r["token"] for r in rows]


@pytest.mark.parametrize("head", [True, False])
def test_suggest_only_isolated_clear_boundaries(head):
    def suggest(db):
        at, other = (1, 2) if head else (2, 1)
        if not head:
            db = db[::-1]
        edge = qc.boundary(db, at, other, head)
        reason, _ = qc.classify(edge, 1000)
        return qc.suggest(db, at, other, head, edge, reason)

    db = np.full(300, -80.)
    db[115:200] = -20
    assert suggest(db) == (1.10 if head else 1.90)
    db[114] = -20
    assert suggest(db) is None
    db[114] = -48  # 弱起音
    assert suggest(db) is None
    db[92:200] = -20
    assert suggest(db) == (0.87 if head else 2.13)
    db[92] = -49
    assert suggest(db) is None
    db[50:200] = -20
    assert suggest(db) is None


def test_nested_dialogue_never_suggests_extending_inner_tail(db, tmp_path, service):
    sid, _, _ = setup(db, tmp_path, [(0.5, 3, "outer"), (1, 2, "inner")])
    q, finish = service
    mix, _ = track(db, sid, tmp_path)
    q.configure(sid, mix)
    finish()
    outer, inner = q.scan(sid)["rows"]
    assert inner["tail"]["reason"] == "cut" and inner["tail"]["gapMs"] is None
    assert all(row[side]["suggestedAt"] is None for row in (outer, inner) for side in ("head", "tail"))


def draft(r, **times):
    return {k: r[k] for k in ("id", "version", "token", "start", "end")} | times


def test_timing_preview_neighbours_conflicts_apply_and_undo(db, tmp_path, service):
    sid, edits, _ = setup(db, tmp_path, [(1, 2, "a"), (3, 4, "b"), (5, 6, "c")])
    q, finish = service
    mix, _ = track(db, sid, tmp_path)
    q.configure(sid, mix)
    finish()
    a, b, c = q.scan(sid)["rows"]
    assert a["head"]["suggestedAt"] == pytest.approx(0.75, abs=0.02)
    assert b["head"]["suggestedAt"] == pytest.approx(3.25, abs=0.02)
    q.listened(sid, [a["token"]], True)
    changes = [draft(a, end=2.25), draft(b, start=3.25, end=5.1)]
    p = q.preview(edits, sid, changes)
    assert len(p["changes"]) == 2
    assert [x["id"] for x in p["affected"]] == [a["id"], b["id"], c["id"]]
    assert p["affected"][2]["head"]["gapMs"] == -100
    assert p["newOverlaps"] == [sorted([b["id"], c["id"]])]
    assert q.scan(sid)["rows"][0]["end"] == 2
    with pytest.raises(CoreError, match="subtitle-evidence-changed"):
        q.apply(edits, sid, changes[:1], p["previewToken"])
    with pytest.raises(CoreError, match="bad-request"):
        q.preview(edits, sid, changes * 2)
    with pytest.raises(CoreError, match="edit-invalid"):
        q.preview(edits, sid, [draft(a, end=1000)])
    result = q.apply(edits, sid, changes, p["previewToken"])
    current = q.scan(sid)["rows"]
    assert not current[0]["listened"] and current[0]["end"] == 2.25 and current[1]["start"] == 3.25
    with pytest.raises(CoreError, match="subtitle-evidence-changed"):
        q.apply(edits, sid, changes, p["previewToken"])
    edits.undo_one(result["editId"])
    after = q.scan(sid)["rows"]
    assert after[0]["listened"] and after[0]["end"] == 2 and after[1]["start"] == 3


def test_timing_changed_neighbour_rejects_entire_batch(db, tmp_path, service):
    sid, edits, _ = setup(db, tmp_path, [(1, 2, "a"), (3, 4, "b"), (5, 6, "c")])
    q, finish = service
    mix, _ = track(db, sid, tmp_path)
    q.configure(sid, mix)
    finish()
    a, b, c = q.scan(sid)["rows"]
    changes = [draft(a, start=.75), draft(b, end=4.1)]
    p = q.preview(edits, sid, changes)
    edits.apply({"ops": [{"entity": "segment", "id": c["id"], "version": c["version"], "fields": {"start": 4.8}}]})
    with pytest.raises(CoreError, match="subtitle-evidence-changed"):
        q.apply(edits, sid, changes, p["previewToken"])
    assert q.scan(sid)["rows"][0]["start"] == 1
