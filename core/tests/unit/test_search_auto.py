"""检索的准备自动在后台做（所有者 2026-10-08）：新采样测 F0、默认轨整轨测 F0、语音分析后建语音检索索引；后台任务排在用户任务后面；不重复提交；设置可关。"""

from __future__ import annotations

import json

import pytest

from test_rhythm_service import align, core, sample, set_setting  # noqa: F401
from test_search_service import _put_f0


def queued(c, kind=None):
    rows = c.conn.execute("SELECT id, kind, params, background FROM job WHERE status = 'queued' ORDER BY created_at").fetchall()
    return [r for r in rows if kind is None or r["kind"] == kind]


def test_new_sample_and_default_track_get_f0_in_background(core):
    a = sample(core, start=2.0, end=5.6)
    core.auto.on_change({"sample": {a}})
    core.auto.run()
    jobs = queued(core, "f0.measure")
    assert jobs and all(j["background"] == 1 for j in jobs)
    chunks = {(e["asset"], k) for j in jobs for e in json.loads(j["params"])["plan"] for k in e["chunks"]}
    assert chunks == {(core.aid, 0)}  # 10 秒的资产只有一段；采样与整轨合并成一次，不重复
    # 正在排队的段不重复提交
    core.auto.kick_all()
    core.auto.run()
    assert len(queued(core, "f0.measure")) == len(jobs)
    # 任务结束（取消也算）后清掉记账，测好了就不再提交
    for j in jobs:
        core.jobs.cancel(j["id"])
    assert not core.auto.pending_f0
    _put_f0(core)
    core.auto.kick_all()
    core.auto.run()
    assert queued(core, "f0.measure") == []


def test_speech_index_after_analysis_and_setting_off(core):
    _put_f0(core)
    a = sample(core)
    align(core, a)
    core.auto.on_change({"measure": {a}})
    core.auto.run()
    jobs = queued(core, "search.index")
    assert len(jobs) == 1 and json.loads(jobs[0]["params"])["ids"] == [a] and jobs[0]["background"] == 1
    core.jobs.cancel(jobs[0]["id"])
    set_setting(core, "analysis.auto_prepare", False)
    core.auto.kick_all()
    core.auto.run()
    assert queued(core, "search.index") == []


def test_user_jobs_start_before_background_jobs(core):
    core.jobs.submit("search.index", {"ids": []}, background=True)
    user = core.jobs.submit("search.index", {"ids": []})
    row = core.conn.execute("SELECT id FROM job WHERE status='queued' AND channel='light' ORDER BY background, created_at, rowid LIMIT 1").fetchone()
    assert row[0] == user["id"]


def test_quit_prompt_ignores_background_jobs(core):
    core.jobs.submit("search.index", {"ids": []}, background=True)
    assert core.jobs.active_count(include_background=False) == 0
    core.jobs.submit("search.index", {"ids": []})
    assert core.jobs.active_count(include_background=False) == 1


def _index_output(core, job):
    from test_search_index import Ctx
    from ottosmasher.jobs.search import index

    out = core.ws.jobs / job["id"]
    out.mkdir(parents=True)
    return index({**json.loads(job["params"]), "workers": 1}, Ctx(out))


def test_index_edits_during_build_are_coalesced_and_rechecked_after_adoption(core):
    _put_f0(core)
    a, b = sample(core), sample(core)
    align(core, a)
    core.auto.run()
    old, = queued(core, "search.index")
    result = _index_output(core, old)
    for value in (1.1, 1.2, 1.3):
        core.rhythm.set_params(a, core.samples.get(a)["version"], {"sensitivity": value})
        core.auto.run()
        assert len(queued(core, "search.index")) == 1
    core.jobs._adopt_result(old["id"], result)
    assert core.search.index.status([a, b])["stale"] == [a]
    core.auto.run()
    new, = queued(core, "search.index")
    assert json.loads(new["params"])["ids"] == [a]
    core.jobs._adopt_result(new["id"], _index_output(core, new))
    core.auto.run()
    assert core.search.index.status([a, b])["ready"] == [a, b]
    assert not queued(core) and not core.auto.pending_index


@pytest.mark.parametrize("outcome", ["cancelled", "failed", "disabled", "reverted"])
def test_index_recheck_respects_cancellation_settings_and_current_key(core, outcome):
    _put_f0(core)
    a = sample(core)
    align(core, a)
    core.auto.run()
    job, = queued(core, "search.index")
    result = _index_output(core, job)
    core.rhythm.set_params(a, core.samples.get(a)["version"], {"sensitivity": 1.3})
    core.auto.run()
    if outcome == "cancelled":
        core.jobs.cancel(job["id"])
    elif outcome == "failed":
        core.jobs._finish(job["id"], "failed")
    else:
        if outcome == "disabled":
            set_setting(core, "analysis.auto_prepare", False)
        else:
            core.edits.undo()
        core.jobs._adopt_result(job["id"], result)
    core.auto.run()
    assert not queued(core) and not core.auto.pending_index and not core.auto._recheck_index
    assert bool(core.search.index.status([a])["ready"]) == (outcome == "reverted")


def test_later_pitch_measurement_refreshes_rhythm_index_without_repeating_measurement(core):
    import numpy as np
    from ottosmasher.models import f0store

    a = sample(core)
    align(core, a)
    core.auto.run()
    rhythm, = queued(core, "search.index")
    pitch, = queued(core, "f0.measure")
    core.jobs._adopt_result(rhythm["id"], _index_output(core, rhythm))
    core.auto.run()
    assert core.search.index.status([a])["ready"] == [a] and not queued(core, "search.index")
    entry, = json.loads(pitch["params"])["plan"]
    folder = core.ws.jobs / pitch["id"] / "f0" / entry["asset"]
    folder.mkdir(parents=True)
    np.save(folder / "0.npy", np.ones((f0store.total_frames(10.), 3), dtype=np.float32))
    core.jobs._adopt_result(pitch["id"], {"f0": [entry]})
    assert core.search.index.status([a])["stale"] == [a]
    core.auto.run()
    new, = queued(core, "search.index")
    assert json.loads(new["params"])["ids"] == [a]
    assert not queued(core, "f0.measure")


def test_incremental_prepare_over_sql_parameter_limit_checks_tracks(core, monkeypatch):
    import sqlite3
    from conftest import make_sample
    from ottosmasher.store.db import transaction

    core.auto.run()
    with transaction(core.conn):
        ids = {make_sample(core.conn, core.aid) for _ in range(1000)}
    checked = []
    monkeypatch.setattr(core.auto, "_track_f0", checked.extend)
    old = core.conn.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 999)
    try:
        core.auto.on_change({"sample": ids})
        core.auto.run()
    finally:
        core.conn.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, old)
    assert checked == [core.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (core.aid,)).fetchone()[0]]
