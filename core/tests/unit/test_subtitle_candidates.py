import pytest

from ottosmasher.core import actor
from ottosmasher.core.errors import CoreError
from ottosmasher.core.samples import SampleService
from ottosmasher.core.subtitle_candidates import collect
from ottosmasher.core.text_layer import prep
from test_sample_plan import env, set_default
from test_tracks import asset


def change(db, edits, entity, table, ident, **fields):
    version = db.execute(f"SELECT version FROM {table} WHERE id=?", (ident,)).fetchone()[0]
    return edits.apply({"ops": [{"entity": entity, "id": ident, "version": version, "fields": fields}]})


def test_candidates_promote_undo_and_reappear(db, env):
    sid, edits, _ = env
    samples = SampleService(db)
    with pytest.raises(CoreError, match="default-track-missing"):
        change(db, edits, "source", "source", sid, subtitle_candidates=True)
    vocal = asset(db, sid, origin="separation", stem="vocals", snapshot="v", roles=["vocal"])
    set_default(db, edits, sid, "vocal", vocal)
    change(db, edits, "source", "source", sid, subtitle_candidates=True)
    assert prep(db, sid)["subtitleCandidates"]["ok"]
    rows = samples.list(sourceId=sid)["rows"]
    clip = next(r for r in rows if r["name"] == "アッカリ～ン")
    ident = clip["id"]
    assert clip["subtitle_candidate"] and clip["asset_id"] == vocal
    assert clip["people"] == ["京子たち"]
    change(db, edits, "sample", "sample", ident, local_tags=["project:test"])
    assert not samples.get(ident)["subtitle_candidate"]
    assert len(samples.ids(sourceId=sid)) == len(rows)
    edits.undo()
    assert samples.get(ident)["subtitle_candidate"]
    change(db, edits, "sample", "sample", ident, candidate_state=0)
    samples.delete([ident])
    assert len(samples.ids(sourceId=sid)) == len(rows)
    assert ident not in samples.ids(sourceId=sid)
    change(db, edits, "source", "source", sid, subtitle_candidates=False)
    assert not samples.ids(sourceId=sid)
    assert not prep(db, sid)["subtitleCandidates"]["ok"]
    edits.undo()
    assert prep(db, sid)["subtitleCandidates"]["ok"]
    assert len(samples.ids(sourceId=sid)) == len(rows)
    collect(db)


def test_segment_geometry_change_leaves_saved_clip(db, env):
    sid, edits, _ = env
    vocal = asset(db, sid, origin="separation", stem="vocals", snapshot="v", roles=["vocal"])
    set_default(db, edits, sid, "vocal", vocal)
    change(db, edits, "source", "source", sid, subtitle_candidates=True)
    samples = SampleService(db)
    clip = next(r for r in samples.list(sourceId=sid)["rows"] if r["name"] == "アッカリ～ン")
    change(db, edits, "sample", "sample", clip["id"], starred=True)
    segment = db.execute("SELECT json_extract(origin,'$.segment') FROM sample WHERE id=?", (clip["id"],)).fetchone()[0]
    change(db, edits, "segment", "text_segment", segment, start=1.1)
    matches = [r for r in samples.list(sourceId=sid)["rows"] if r["name"] == clip["name"]]
    assert {r["subtitle_candidate"]: r["start"] for r in matches} == {True: 1.0, False: 0.9}


def test_session_undo_does_not_discard_a_saved_clip_with_later_notes(db, env):
    sid, edits, _ = env
    vocal = asset(db, sid, roles=["vocal"])
    set_default(db, edits, sid, "vocal", vocal)
    change(db, edits, "source", "source", sid, subtitle_candidates=True)
    samples = SampleService(db)
    clip = samples.ids(sourceId=sid)[0]
    actor.install(db)
    with actor.acting(db, "agent", "select"):
        saved = change(db, edits, "sample", "sample", clip, starred=True)
    noted = change(db, edits, "sample", "sample", clip, note="keep")
    change(db, edits, "source", "source", sid, subtitle_candidates=False)
    assert edits.undo_session("select")["blocked"]["edit_id"] == saved["edit_id"]
    assert samples.get(clip)["detail"]["note"] == "keep"
    assert not samples.get(clip)["subtitle_candidate"]
    edits.undo_one(noted["edit_id"])
    assert edits.undo_session("select")["undone"] == 1
    assert clip not in samples.ids(sourceId=sid)


def test_retirement_keeps_frozen_job_reference_until_completion(db, env):
    from ottosmasher.core.json_codec import dumps

    sid, edits, _ = env
    vocal = asset(db, sid, origin="separation", stem="vocals", snapshot="v", roles=["vocal"])
    set_default(db, edits, sid, "vocal", vocal)
    change(db, edits, "source", "source", sid, subtitle_candidates=True)
    samples = SampleService(db)
    candidate = samples.ids(sourceId=sid)[0]
    db.execute("INSERT INTO job(id, kind, channel, status, params, device, affects, created_at)"
               " VALUES ('job','flatten','model','running','{}','{}',?,'now')", (dumps({"sample": [candidate]}),))
    change(db, edits, "source", "source", sid, subtitle_candidates=False)
    collect(db)
    assert db.execute("SELECT candidate_state FROM sample WHERE id=?", (candidate,)).fetchone()[0] == 2
    assert not samples.list(sourceId=sid)["rows"]
    assert not db.execute("SELECT 1 FROM sample_effective_tag WHERE sample_id=?", (candidate,)).fetchone()
    db.execute("UPDATE job SET status='succeeded' WHERE id='job'")
    collect(db)
    assert not db.execute("SELECT 1 FROM sample WHERE id=?", (candidate,)).fetchone()


def test_origin_outlives_candidate_without_promoting(db, env):
    from ottosmasher.core.provenance import remember
    sid, edits, _ = env
    vocal = asset(db, sid, origin="separation", stem="vocals", snapshot="v", roles=["vocal"])
    set_default(db, edits, sid, "vocal", vocal)
    change(db, edits, "source", "source", sid, subtitle_candidates=True)
    samples = SampleService(db)
    clip = samples.list(sourceId=sid)["rows"][0]
    remember(db, "clip.wav", "hash", sample=clip["id"], source=sid, asset=vocal, start=1, end=1.1, version="a"*64)
    assert samples.get(clip["id"])["subtitle_candidate"]
    change(db, edits, "source", "source", sid, subtitle_candidates=False)
    assert not samples.ids(sourceId=sid)
    row = db.execute("SELECT * FROM export_origin").fetchone()
    assert row["segment_id"] and row["sample_name"] == clip["name"]
    assert [row["sample_start"], row["sample_end"]] == [clip["start"], clip["end"]]
