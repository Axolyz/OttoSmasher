"""检索协调与固定结果（规格 09 §9.6.5、10 §10.2、04 §4.2.10，16 R14.10、R14.13、R15.3、R15.7；ARCHITECTURE §2.2）。"""

from __future__ import annotations

import math
import queue
import sqlite3
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from test_rhythm_service import align, core, sample  # noqa: F401 — 复用夹具
from test_search_index import run_index_job

from ottosmasher.core import search_worker as sw
from ottosmasher.core.errors import CoreError
from ottosmasher.models import f0store


def inline(c):
    c.search.inline = True
    return c


def run(c, fn, *a):
    sid = fn(*a)["searchId"]
    st = c.search.status(sid)
    assert st["status"] == "done", st
    return st, c.search.page(st["resultId"], 0, 100)


def test_speech_search_end_to_end(core, tmp_path):
    inline(core)
    a = sample(core, name="a")
    b = sample(core, name="b")
    align(core, a)
    align(core, b)
    run_index_job(core, [a], tmp_path)  # b 有分析但索引未就绪
    sample(core, start=6.0, end=9.0, name="c")  # 没有分析
    st, page = run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}] * 3}, {})
    s = st["stats"]
    assert (s["total"], s["searched"], s["noAnalysis"], s["stale"]) == (3, 1, 1, 1)
    assert s["samples"] == 1 and s["hits"] == 3  # 停顿段 0：4 块 → 2 个窗口；停顿段 1：3 块 → 1 个
    row = page["rows"][0]
    assert row["sampleId"] == a and row["state"] == "ok" and row["sample"]["name"] == "a"
    assert [h["first"] for h in row["hits"]] == [0, 1, 4]
    # 节奏策略 + BPM：证据随命中保存
    core.rhythm.set_bpm(180)
    st, page = run(core, core.search.run_speech, {"blocks": [{"note": [0, 0.5]}, {"note": [1, 1.5]}], "strategy": "rank"}, {})
    ev = page["rows"][0]["hits"][0]["evidence"]
    assert ev["plan"] == "target" and ev["bpm"] == 180.0 and st["stats"]["bpm"] == 180.0
    # 查询不对：立即报错，不启动检索
    with pytest.raises(CoreError) as e:
        core.search.run_speech({"blocks": []}, {})
    assert e.value.code == "speech-query-invalid"


@pytest.mark.parametrize("scope", ["sentence", "segment"])
def test_hit_drag_exports_the_computed_plan_window(core, tmp_path, scope):
    inline(core)
    sid = sample(core)
    align(core, sid)
    run_index_job(core, [sid], tmp_path)
    core.rhythm.set_bpm(180)
    result, page = run(core, core.search.run_speech, {"blocks": [{"note": [0, .5]}, {"note": [1, 1.5]}], "strategy": "rank", "scope": scope}, {})
    row = page["rows"][0]
    assert len(row["hits"]) > 1
    for i, hit in enumerate(row["hits"][:2]):
        ev = hit["evidence"]
        wanted = [ev["planStart"], ev["planEnd"]] if scope == "segment" else [2.0, 5.6]
        original = core.hits.export(result["resultId"], row["rank"], i, "original", {}, exports=core.drag_exports, whole_plan=True)
        assert original["range"] == wanted
        fragment = core.hits.export(result["resultId"], row["rank"], i, "original", {}, exports=core.drag_exports)
        assert fragment["range"] == pytest.approx([hit["start"], hit["end"]], abs=0.00003)
        exported = core.hits.export(result["resultId"], row["rank"], i, "stretched", {}, exports=core.drag_exports, whole_plan=True)
        assert exported["range"] == wanted
        items, meta = core.handoff.reaper_items([{"resultId": result["resultId"], "rank": row["rank"], "index": i, "wholePlan": True}], {}, "fitted")
        assert meta[0]["range"] == wanted and items[0].length == pytest.approx(exported["frames"] / exported["sampleRate"])


def test_search_does_not_decode_or_infer(core, tmp_path, monkeypatch):
    """R14.10：检索不跑模型、不读波形、不登记采样——相关函数一调用就失败。"""
    inline(core)
    a = sample(core)
    align(core, a)
    run_index_job(core, [a], tmp_path)
    _put_f0(core, a)

    def boom(*_a, **_k):
        raise AssertionError("search must not decode or infer")

    from ottosmasher.media import decode as dec
    from ottosmasher.models import domino, fcpe

    monkeypatch.setattr(dec, "decode_frames", boom)
    monkeypatch.setattr(dec, "decode_range", boom)
    monkeypatch.setattr(fcpe, "measure_chunk", boom)
    monkeypatch.setattr(domino, "Aligner", boom)
    n0 = core.conn.execute("SELECT COUNT(*) FROM sample").fetchone()[0]
    run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}]}, {})
    run(core, core.search.run_pitch, [{"seconds": 0.5, "low": "A4"}], {}, "samples", {})
    assert core.conn.execute("SELECT COUNT(*) FROM sample").fetchone()[0] == n0


@pytest.mark.parametrize("replace_index", [False, True])
def test_speech_hit_uses_the_binding_from_search_start(core, tmp_path, monkeypatch, replace_index):
    inline(core)
    sid = sample(core)
    align(core, sid)
    run_index_job(core, [sid], tmp_path)
    pool = core.search._pool()
    search = pool.run

    def edit_during_search(*args):
        core.rhythm.set_params(sid, core.samples.get(sid)["version"], {"cells": {"5": 9}})
        if replace_index:
            run_index_job(core, [sid], tmp_path)
        return search(*args)

    monkeypatch.setattr(pool, "run", edit_during_search)
    st, page = run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}]}, {})
    assert page["rows"][0]["state"] == "stale"
    core.edits.undo()
    # A replacement index never matched the original snapshot, even after undo.
    assert core.search.page(st["resultId"])["rows"][0]["state"] == ("stale" if replace_index else "ok")


def test_speech_hit_missing_rhythm_snapshot_needs_research(core, tmp_path):
    inline(core)
    a, b = sample(core), sample(core)
    align(core, a)
    run_index_job(core, [a, b], tmp_path)
    st, page = run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}]}, {})
    rid = st["resultId"]
    core.conn.execute("UPDATE result_member SET binding_snapshot=json_remove(binding_snapshot, '$.rhythm') WHERE result_id=? AND rank=0", (rid,))
    rows = core.search.page(rid)["rows"]
    assert [r["sampleId"] for r in rows] == [r["sampleId"] for r in page["rows"]]
    assert [r["state"] for r in rows] == ["stale", "ok"]
    with pytest.raises(CoreError, match="hit-stale"):
        core.hits.resolve(rid, 0, 0)


def test_fixed_hits_read_current_reference_translation(core, tmp_path):
    from ottosmasher.core import translations

    inline(core)
    sample_id = sample(core)
    align(core, sample_id)
    run_index_job(core, [sample_id], tmp_path)
    st, first = run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}]}, {})
    old = first["rows"][0]
    sid = old["sample"]["source_id"]
    path = tmp_path / "translation.srt"
    for line in ("一", "二"):
        path.write_text(f"1\n00:00:02,000 --> 00:00:05,600\n{line}\n", encoding="utf-8")
        translations.apply(core.conn, translations.preview(core.conn, [sid], {sid: str(path)}))
        row = core.search.page(st["resultId"])["rows"][0]
        assert row["sample"].pop("translations") == [line]
        assert row == old
    translations.apply(core.conn, translations.preview(core.conn, [sid]), remove=True)
    assert core.search.page(st["resultId"])["rows"][0] == old


def test_fixed_result_paging_restore_and_invalidation(core, tmp_path):
    inline(core)
    a = sample(core, name="a")
    align(core, a)
    run_index_job(core, [a], tmp_path)
    st, _ = run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}]}, {})
    rid = st["resultId"]
    # 1207 条按 100 条分页读取，合起来顺序完整（R14.13）
    hits = [{"start": 0.0, "end": 1.0, "score": float(i), "first": 0, "count": 1, "blockScore": 0.0, "evidence": None} for i in range(1)]
    big = core.search._write_set("speech", {}, {}, {}, st["stats"], [(a, None, core.search._speech_snapshots([a])[a], hits)] * 1207)
    ranks = []
    for off in range(0, 1300, 100):
        p = core.search.page(big, off, 100)
        assert len(p["rows"]) <= 100 and p["total"] == 1207
        ranks += [r["rank"] for r in p["rows"]]
    assert ranks == list(range(1207))
    # 恢复：列出打开的结果，不重新检索；界面状态保存
    core.search.set_ui(rid, {"active": True, "page": 0, "scroll": 120})
    heads = {h["id"]: h for h in core.search.results()}
    assert rid in heads and heads[rid]["uiState"]["scroll"] == 120 and heads[rid]["kind"] == "speech"
    # 成员改名 → 显示新名；重新绑定 → 音源已变化；分析换了 → 命中已失效
    v = core.samples.get(a)["version"]
    core.edits.apply({"ops": [{"entity": "sample", "id": a, "version": v, "fields": {"name": "新名"}}]})
    row = core.search.page(rid)["rows"][0]
    assert row["state"] == "ok" and row["sample"]["name"] == "新名"
    align(core, a)
    assert core.search.page(rid)["rows"][0]["state"] == "stale"
    core.conn.execute('UPDATE sample SET start = 2.1 WHERE id = ?', (a,))
    assert core.search.page(rid)["rows"][0]["state"] == "changed"
    # 关闭结果只删结果集合，不删采样
    core.search.close(rid)
    assert rid not in {h["id"] for h in core.search.results()}
    assert core.samples.get(a)["name"] == "新名"
    core.samples.delete([a])
    assert core.search.page(big, 0, 1)["rows"][0]["state"] == "deleted"
    with pytest.raises(CoreError):
        core.search.page(rid)


def _put_f0(c, sid=None, midi=69.0, seconds=10.0, conf=0.9):
    """把整条资产的 F0 放进测量目录（就像任务测好了）：A4 稳定音。"""
    _, ident = c.speech.pitch.identity(c.aid, 0.0, seconds)
    n = f0store.total_frames(seconds)
    arr = np.zeros((n, 3), dtype=np.float32)
    arr[:, 0] = 440.0 * 2 ** ((midi - 69) / 12)
    arr[:, 1] = conf
    arr[:, 2] = 1e-3
    src = c.ws.root / "f0chunk.npy"
    np.save(src, arr)
    f0store.adopt_chunk(c.ws.f0, c.aid, ident, 0, src, {})
    return ident


def test_pitch_search_includes_active_unsaved_subtitle_candidates(core):
    from analysis_helpers import add_segment
    from test_subtitle_candidates import change

    inline(core)
    sid = core.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (core.aid,)).fetchone()[0]
    add_segment(core, 1.0, 2.0, "test line")
    core.tracks.original_as_vocal({"sourceIds": [sid]})
    change(core.conn, core.edits, "source", "source", sid, subtitle_candidates=True)
    _put_f0(core)
    query = [{"seconds": 0.6, "low": "A4"}]
    _, page = run(core, core.search.run_pitch, query, {}, "samples", {})
    row, = page["rows"]
    assert row["sample"]["subtitle_candidate"]

    change(core.conn, core.edits, "source", "source", sid, subtitle_candidates=False)
    _, page = run(core, core.search.run_pitch, query, {}, "samples", {})
    assert page["rows"] == []


def test_pitch_search_samples_and_sources(core):
    inline(core)
    a = sample(core, start=1.0, end=2.0, name="a")
    b = sample(core, start=2.0, end=3.0, name="b")  # 与 a 相邻：不拼接（R15.3）
    cov = core.search.coverage("pitch", {})
    assert (cov["ready"], cov["stale"]) == (0, 2)
    tc = core.search.coverage("pitchSources", {})
    assert (tc["total"], tc["ready"], tc["stale"]) == (1, 0, 1)
    job = core.search.prepare("pitchSources", {})
    assert job["kind"] == "f0.measure"
    plan = __import__("json").loads(core.conn.execute("SELECT params FROM job WHERE id = ?", (job["id"],)).fetchone()[0])["plan"]
    assert [(p["asset"], p["chunks"]) for p in plan] == [(core.aid, [0])]  # 整轨（10 秒 = 1 段）
    _put_f0(core)
    tc = core.search.coverage("pitchSources", {})
    assert (tc["ready"], tc["stale"]) == (1, 0)
    st, page = run(core, core.search.run_pitch, [{"seconds": 0.6, "low": "A4"}], {}, "samples", {})
    assert sorted(r["sample"]["name"] for r in page["rows"]) == ["a", "b"]
    for r in page["rows"]:
        s = r["sample"]
        assert [(h["start"], h["end"]) for h in r["hits"]] == [(pytest.approx(s["start"]), pytest.approx(s["start"] + 0.6))]  # 同分取起点早
    st, page = run(core, core.search.run_pitch, [{"seconds": 1.2, "low": "A4"}], {}, "samples", {})
    assert page["rows"] == []  # 相邻的 a、b 不能拼出 1.2 秒
    # 同一段声音里连续合格的起点只算一个命中，附在所有完整包含它的采样上（10 §10.2.6）
    sample(core, start=0.5, end=4.0, name="big")
    st, page = run(core, core.search.run_pitch, [{"seconds": 0.6, "low": "A4"}], {}, "samples", {})
    assert [r["sample"]["name"] for r in page["rows"]] == ["big"] and st["stats"]["hits"] == 1
    st, page = run(core, core.search.run_pitch, [{"seconds": 1.2, "low": "A4"}], {}, "samples", {})
    assert [r["sample"]["name"] for r in page["rows"]] == ["big"]
    # 参数非法时即使范围为空也报错（R15.7）
    with pytest.raises(CoreError) as e:
        core.search.run_pitch([{"seconds": 0.6, "low": "A4"}], {"coverage": 2}, "samples", {"text": "没有这个"})
    assert e.value.code == "pitch-param-invalid"
    # 原片音轨模式：一条音轨一行，命中带原片秒；采样专用条件拒绝
    st, page = run(core, core.search.run_pitch, [{"seconds": 0.6, "low": "A4"}], {}, "sources", {})
    with pytest.raises(CoreError) as e:
        core.search.page(st["resultId"], filters={"text": "a"})
    assert (e.value.code, e.value.args_["field"]) == ("search-invalid", "filters")
    row = page["rows"][0]
    assert row["assetId"] == core.aid and row["sample"] is None and row["asset"]["sourceId"]
    assert len(row["hits"]) == 1 and row["hits"][0]["sourceStart"] == pytest.approx(row["hits"][0]["start"])
    with pytest.raises(CoreError) as e:
        core.search.run_pitch([{"seconds": 0.6, "low": "A4"}], {}, "sources", {"natures": ["speech"]})
    assert (e.value.code, e.value.args_["field"]) == ("search-invalid", "natures")
    # 句首/句尾需要台词标注：没有 → 边界未知
    st, page = run(core, core.search.run_pitch, [{"seconds": 0.6, "low": "A4"}], {"headTolerance": 0.1}, "sources", {})
    assert st["stats"]["unknownBounds"] == 1 and page["rows"] == []


def test_pitch_check_hints():
    from ottosmasher.core.search import SearchService

    svc = SearchService.__new__(SearchService)
    r = svc.pitch_check([{"seconds": 0.404, "low": "A4"}, {"seconds": 0.3, "low": "C5", "glide": {"low": "E5"}}], None)
    assert r["ok"] and r["frames"] == [40, 30] and r["text"] == "0.40 A4\n0.30 C5->E5"
    r = svc.pitch_check(None, "0.4 A4\nfoo\n0.05 C5")
    assert not r["ok"] and {p.get("line") for p in r["problems"]} >= {2} and any(p["reason"] == "too-short" for p in r["problems"])


def test_pool_cancel_and_rebuild(tmp_path):
    db = tmp_path / "x.sqlite3"
    import sqlite3

    sqlite3.connect(db).close()
    pool = sw.SearchPool(db, tmp_path, workers=2)
    try:
        slot = pool.acquire()
        out: dict = {}
        t = threading.Thread(target=lambda: out.setdefault("r", pool.run(sw.selftest_wait, [(30.0,), (30.0,)], slot)))
        t0 = time.monotonic()
        t.start()
        time.sleep(1.5)  # 进程启动
        pool.cancel(slot)
        t.join(10)
        assert out["r"] is None and time.monotonic() - t0 < 6
        pool.release(slot)
        # 不理会取消的分片：2 秒后强制结束并重建进程池
        slot = pool.acquire()
        out = {}
        t = threading.Thread(target=lambda: out.setdefault("r", pool.run(sw.selftest_hang, [(60.0,)], slot)))
        t.start()
        time.sleep(1.5)
        old = pool._pool
        pool.cancel(slot)
        t.join(10)
        assert out["r"] is None and pool._pool is None and old is not None
        pool.release(slot)
        slot = pool.acquire()
        res = pool.run(sw.selftest_wait, [(0.05,)], slot)
        assert res and not res[0]["cancelled"]  # 新的进程池可用
        replacement = pool._pool
        pool._kill(old)  # Another search on the discarded pool reports its failure late.
        assert pool._pool is replacement
        pool.release(slot)
    finally:
        pool.shutdown()


def test_delayed_search_cannot_start_workers_after_cancel_or_shutdown(db, ws):
    pool = sw.SearchPool(ws.db_path, ws.f0, workers=1)
    slot = pool.acquire()
    pool.cancel(slot)
    assert pool.run(sw.selftest_wait, [(1.0,)], slot) is None
    assert pool._pool is None
    pool.release(slot)
    slot = pool.acquire()
    pool.shutdown()
    with pytest.raises(RuntimeError, match="closed"):
        pool.run(sw.selftest_wait, [(1.0,)], slot)
    assert pool._pool is None


@pytest.mark.parametrize("kind", ["speech", "pitch"])
def test_cancel_after_workers_return_before_main_thread_saves(core, kind):
    pending = queue.Queue()
    events = []
    core.search.post = pending.put
    core.search.emit = lambda name, data: events.append((name, data))
    if kind == "speech":
        started = core.search.run_speech({"blocks": [{}]}, {})
    else:
        started = core.search.run_pitch([{"seconds": .6, "low": "A4"}], {}, "samples", {})
    sid = started["searchId"]
    finish = pending.get(timeout=10)
    assert core.search.cancel(sid)["cancelling"]
    finish()
    finish()  # A late duplicate must not save the cancelled results or return the slot twice.
    state = core.search.status(sid)
    assert state["status"] == "cancelled" and state["resultId"] is None
    assert [data for name, data in events if name == "search.finished"] == [state]
    assert not core.search.results() and not core.search.cancel(sid)["cancelling"]
    assert len(core.search.pool._free) == sw.SLOTS


@pytest.mark.parametrize("cause", ["listener", "thread"])
def test_failed_launch_returns_the_slot_and_reports_the_original_error(core, monkeypatch, cause):
    events = []

    def listener(name, data):
        events.append((name, data))
        if name == "search.started" and cause == "listener":
            raise OSError("start event")
        if name == "search.finished":
            raise OSError("finish event")

    def start_failed(self):
        raise RuntimeError("thread unavailable")

    core.search.emit = listener
    pool = core.search._pool()
    with monkeypatch.context() as patch:
        patch.setattr(threading.Thread, "start", start_failed)
        with pytest.raises(OSError if cause == "listener" else RuntimeError,
                           match="start event" if cause == "listener" else "thread unavailable"):
            core.search.run_speech({"blocks": [{}]}, {})
    sid = events[0][1]["searchId"]
    assert [name for name, _ in events] == ["search.started", "search.finished"]
    assert core.search.status(sid)["status"] == "failed"
    assert not core.search._active and len(pool._free) == sw.SLOTS and not core.search.results()
    core.search.emit = None
    pending = queue.Queue()
    core.search.post = pending.put
    retry = core.search.run_speech({"blocks": [{}]}, {})
    complete = pending.get(timeout=10)
    complete()
    complete()
    assert core.search.status(retry["searchId"])["status"] == "done"
    assert len(core.search.results()) == 1 and len(pool._free) == sw.SLOTS


def test_retired_subtitle_hit_and_inflight_search(core):
    from test_subtitle_candidates import change

    inline(core)
    sid = core.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (core.aid,)).fetchone()[0]
    core.edits.apply({"ops": [{"entity": "segment", "op": "create", "fields": {
        "source_id": sid, "start": 1, "end": 2, "text": "test", "origin": "typed",
    }}]})
    core.edits.apply({"ops": [
        {"entity": "asset", "id": core.aid, "version": 1, "fields": {"roles": ["vocal"]}},
        {"entity": "source", "id": sid, "version": core.sources.get(sid)["version"], "fields": {"default_vocal": core.aid}},
    ]})
    change(core.conn, core.edits, "source", "source", sid, subtitle_candidates=True)
    candidate, = core.samples.ids(sourceId=sid)
    core.rhythm.set_bpm(120)
    started = core.search.run_speech({"blocks": [{"vowel": "a"}]}, {}, bpm_override={"bpm": 170})
    status = core.search.status(started["searchId"])
    assert status["stats"]["bpm"] == 170
    header = core.search.page(status["resultId"])["result"]
    snapshot = core.search._speech_snapshots([candidate])[candidate]
    hit = {"start": 1.0, "end": 1.5}
    rid = core.search._write_set("speech", header["query"], header["scope"], header["params"], header["stats"],
                                 [(candidate, None, snapshot, [hit])])
    pending = queue.Queue()
    core.search.inline = False
    core.search.post = pending.put
    current = core.search.run_speech({"blocks": [{"vowel": "a"}]}, {})["searchId"]
    complete = pending.get(timeout=10)
    change(core.conn, core.edits, "source", "source", sid, subtitle_candidates=False)
    assert core.search.page(rid)["rows"][0]["state"] == "stale"
    with pytest.raises(CoreError, match="hit-stale"):
        core.hits.resolve(rid, 0, 0)
    complete()
    assert core.search.status(current)["error"]["code"] == "subtitle-candidates-changed"


def test_sample_scope_from_api_to_jobs_and_fixed_results(core, tmp_path):
    from test_agent_commands import call, ok
    from ottosmasher.core.json_codec import loads

    inline(core)
    core.strict_api = True
    a, b, c = [sample(core, name=n) for n in "abc"]
    core.conn.execute("UPDATE sample SET actor_session='mine' WHERE id=?", (a,))
    core.conn.execute("INSERT INTO sample_tag(sample_id,tag) VALUES (?,?)", (b, "project:x"))
    align(core, a)
    _put_f0(core)
    cases = [
        ({"createdBySession": "mine"}, [a]),
        ({"projectTag": "project:x"}, [b]),
        ({"orderedIds": [c, c, "missing"]}, [c]),
        ({"orderedIds": []}, []),
        ({"orderedIds": [a], "projectTag": "project:x"}, []),
    ]
    for scope, expected in cases:
        assert ok(call(core, "samples.ids", **scope)) == expected
        assert ok(call(core, "metrics.status", scope=scope, metrics=[]))["total"] == len(expected)
        for mode in ("speech", "pitch"):
            assert ok(call(core, "search.coverage", mode=mode, scope=scope))["total"] == len(expected)
        for method, args in [("metrics.prepare", {}), ("search.prepare", {"mode": "speech"})]:
            reply = call(core, method, scope=scope, **args)
            if not expected:
                assert reply["e"]["code"] == "search-nothing-to-prepare"
                continue
            job = ok(reply)
            params = loads(core.conn.execute("SELECT params FROM job WHERE id=?", (job["id"],)).fetchone()[0])
            planned = params["ids"] if method == "search.prepare" else [it["sample"] for it in params["items"]]
            assert planned == expected
        for method in ("search.coverage", "search.prepare"):
            assert call(core, method, mode="pitchSources", scope=scope)["e"]["code"] == "search-invalid"

    run_index_job(core, [a, b, c], tmp_path)
    for scope, expected in cases:
        for method, args in [
            ("search.speech", {"query": {"blocks": [{"vowel": "a"}]}}),
            ("search.pitch", {"mode": "samples", "blocks": [{"seconds": .6, "low": "A4"}]}),
        ]:
            sid = ok(call(core, method, scope=scope, **args))["searchId"]
            result = core.search.page(core.search.status(sid)["resultId"], 0, 100)
            assert result["result"]["scope"]["scope"] == scope
            assert [r["sampleId"] for r in result["rows"]] == expected


def test_filtered_results_keep_original_ranks_and_hits(core, tmp_path):
    from test_agent_commands import call, ok

    inline(core)
    core.strict_api = True
    ids = [sample(core, name=name) for name in ("first", "pick B", "third", "pick A")]
    align(core)
    run_index_job(core, ids, tmp_path)
    status, page = run(core, core.search.run_speech, {"blocks": [{"vowel": "a"}]}, {})
    rid = status["resultId"]
    assert page["total"] == 4
    # A new matching sample outside the frozen set must never be included.
    outside = sample(core, name="pick C")
    for sid, name in [(ids[1], "one"), (ids[3], "two"), (outside, "one")]:
        core.edits.apply({"ops": [{"entity": "sample", "id": sid, "version": core.samples.get(sid)["version"],
                                   "fields": {"local_tags": ["character:" + name, "group"]}}]})
    facets = ok(call(core, "tags.facets", resultId=rid))
    assert {x["value"]: x["count"] for x in facets["person"]} == {"one": 1, "two": 1}
    assert {"value": "group", "count": 2} in facets["other"]
    assert ok(call(core, "tags.facets", orderedIds=[]))["person"] == []
    assert ok(call(core, "tags.facets", orderedIds=[ids[1]]))["person"] == [{"value": "one", "single": 1, "count": 1}]
    tags = {"facets": [{"facet": "person", "values": ["one"]}]}
    assert [r["sampleId"] for r in core.search.page(rid, filters={"tags": tags})["rows"]] == [ids[1]]
    page = core.search.page(rid)
    expected = [r for r in page["rows"] if r["sampleId"] in (ids[1], ids[3])]
    assert len(expected) == 2
    for off, original in enumerate(expected):
        p = ok(call(core, "results.page", id=rid, filters={"text": "pick"}, offset=off, limit=1))
        assert p["total"] == 2 and p["rows"] == [original]
        assert p["result"] == page["result"]
        assert core.hits.resolve(rid, original["rank"], 0)["sampleId"] == original["sampleId"]
    core.conn.execute("UPDATE sample SET starred=1 WHERE id=?", (ids[3],))
    core.conn.execute("INSERT INTO sample_tag(sample_id,tag) VALUES (?,?)", (ids[3], "project:x"))
    filters = {"starred": True, "projectTag": "project:x", "natures": ["speech"], "text": "pick"}
    assert [r["sampleId"] for r in core.search.page(rid, filters=filters)["rows"]] == [ids[3]]
    assert core.search.page(rid, filters={"orderedIds": []})["total"] == 0
    assert core.search.page(rid, filters={"natures": ["music"]})["total"] == 0
    core.samples.delete([ids[1]])
    assert core.search.page(rid, filters={"text": "pick"})["total"] == 1
    assert core.search.page(rid)["total"] == 4
    deleted = next(r for r in expected if r["sampleId"] == ids[1])
    assert core.search.page(rid)["rows"][deleted["rank"]]["state"] == "deleted"


def test_pitch_binding_is_independent_of_order_page_and_hit_lookup(core):
    inline(core)
    a = sample(core, 1, 2, "a")
    b = sample(core, 2, 3, "b")
    identity = _put_f0(core)
    for order in ([a, b], [b, a]):
        snapshots = core.search._pitch_snapshots(order)
        assert [snapshots[s]["f0"] for s in order] == [identity, identity]
    st, page = run(core, core.search.run_pitch, [{"seconds": .6, "low": "A4"}], {}, "samples", {})
    rid = st["resultId"]
    assert len(page["rows"]) == 2
    for row in page["rows"]:
        rank = row["rank"]
        assert row["state"] == core.search.page(rid, rank, 1)["rows"][0]["state"] == "ok"
        assert core.hits.resolve(rid, rank, 0)["sampleId"] == row["sampleId"]
    # Old results lacking evidence cannot be repaired using today's identity.
    core.conn.execute("UPDATE result_member SET binding_snapshot=json_remove(binding_snapshot,'$.f0') WHERE result_id=? AND rank=0", (rid,))
    assert [r["state"] for r in core.search.page(rid)["rows"]] == ["stale", "ok"]


def test_pitch_hit_keeps_range_from_search_start(core, monkeypatch):
    inline(core)
    sid = sample(core, 1, 2)
    _put_f0(core)
    pool = core.search._pool()
    search = pool.run

    def trim_during_search(*args):
        core.conn.execute("UPDATE sample SET start=1.3 WHERE id=?", (sid,))
        return search(*args)

    monkeypatch.setattr(pool, "run", trim_during_search)
    st, page = run(core, core.search.run_pitch, [{"seconds": .6, "low": "A4"}], {}, "samples", {})
    row, = page["rows"]
    assert row["state"] == "changed"
    core.conn.execute("UPDATE sample SET start=1 WHERE id=?", (sid,))
    assert core.search.page(st["resultId"])["rows"][0]["state"] == "ok"


@pytest.mark.parametrize("fault", ["truncated", "wrong-columns", "short", "wrong-dtype", "db"])
def test_failed_pitch_adoption_cannot_claim_coverage_or_poison_retry(core, fault):
    sample(core)
    _, ident = core.search.pitch.identity(core.aid, 0., 10.)
    job = {"id": "staged"}
    data = {"f0": [{"asset": core.aid, "identity": ident, "chunks": [0]}]}
    folder = core.ws.jobs / job["id"] / "f0" / core.aid
    folder.mkdir(parents=True)
    src = folder / "0.npy"
    expected = np.tile([440., .95, .01], (f0store.total_frames(10.), 1)).astype(np.float32)
    np.save(src, expected)
    if fault == "truncated":
        src.write_bytes(src.read_bytes()[:500])
    elif fault == "wrong-columns":
        np.save(src, expected[:, :1])
    elif fault == "short":
        np.save(src, expected[:-1])
    elif fault == "wrong-dtype":
        np.save(src, expected.astype(np.float64))
    else:
        core.conn.execute("CREATE TEMP TRIGGER fail_f0 BEFORE INSERT ON measure_head WHEN NEW.kind='f0'"
                          " BEGIN SELECT RAISE(ABORT, 'injected'); END")
    with pytest.raises(sqlite3.IntegrityError if fault == "db" else ValueError):
        core.search._adopt_f0(job, data)
    assert not core.conn.execute("SELECT 1 FROM measure_run WHERE kind='f0'").fetchone()
    assert not list(f0store.asset_dir(core.ws.f0, core.aid, ident).glob("*"))
    assert core.search.coverage("pitch", {})["ready"] == 0
    core.conn.execute("DROP TRIGGER IF EXISTS fail_f0")
    np.save(src, expected)
    core.search._adopt_f0(job, data)
    assert core.search.coverage("pitch", {})["ready"] == 1
    _, frames, have = core.search.pitch.frames(core.aid, 0., 10.)
    assert have.all() and np.array_equal(frames, expected)


def test_pitch_commit_failure_restores_prior_manifest_for_split_worker_batches(core):
    from conftest import make_asset

    db = core.conn
    src = db.execute("SELECT source_id FROM sound_asset WHERE id=?", (core.aid,)).fetchone()[0]
    aid, ident = make_asset(db, src), "f0-test"
    job = {"id": "staged"}
    folder = core.ws.jobs / job["id"] / "f0" / aid
    folder.mkdir(parents=True)
    for k in range(3):
        np.save(folder / f"{k}.npy", np.full((6000, 3), k, dtype=np.float32))
    f0store.adopt_chunk(core.ws.f0, aid, ident, 0, folder / "0.npy", {})
    formal = f0store.asset_dir(core.ws.f0, aid, ident)
    prior = {p.name: p.read_bytes() for p in formal.iterdir()}
    data = {"f0": [{"asset": aid, "identity": ident, "chunks": keys} for keys in ([0, 1], [2])]}
    # A deferred constraint fails at COMMIT, after all statements and file writes succeeded.
    db.execute("CREATE TEMP TABLE parent(id INTEGER PRIMARY KEY)")
    db.execute("CREATE TEMP TABLE child(id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED)")
    db.execute("CREATE TEMP TRIGGER fail_commit AFTER INSERT ON measure_head WHEN NEW.kind='f0'"
               " BEGIN INSERT INTO child VALUES (1); END")
    with pytest.raises(sqlite3.IntegrityError, match="FOREIGN KEY"):
        core.search._adopt_f0(job, data)
    assert not db.in_transaction
    assert {p.name: p.read_bytes() for p in formal.iterdir()} == prior
    db.execute("DROP TRIGGER fail_commit")
    core.search._adopt_f0(job, data)
    assert f0store.present(core.ws.f0, aid, ident) == {0, 1, 2}
    assert db.execute("SELECT COUNT(*) FROM measure_run WHERE kind='f0' AND asset_id=?", (aid,)).fetchone()[0] == 1


def test_rhythm_attributes_follow_new_measurements_without_requantizing(core):
    sid = sample(core)
    align(core, sid)
    assert core.rhythm.view(sid)["blocks"][0]["midi"] is None
    raw = core.rhythm.analysis(sid).raw
    _, ident = core.speech.pitch.identity(core.aid, 0., 10.)
    directory = core.ws.jobs / "test" / "f0" / core.aid
    directory.mkdir(parents=True)
    np.save(directory / "0.npy", np.tile([440., .98, .001], (1000, 1)).astype(np.float32))
    core.search._adopt_f0({"id": "test"}, {"f0": [{"asset": core.aid, "identity": ident, "chunks": [0]}]})
    assert core.rhythm.view(sid)["blocks"][0]["midi"] == pytest.approx(69.)
    assert core.rhythm.analysis(sid).raw is raw


def test_result_write_failure_has_terminal_status_and_event(core):
    inline(core)
    events = []
    core.search.emit = lambda name, data: events.append((name, data))
    core.conn.execute("CREATE TEMP TRIGGER refuse BEFORE INSERT ON result_set BEGIN SELECT RAISE(ABORT, 'fault'); END")
    sid = core.search.run_pitch([{"seconds": .6, "low": "A4"}], {}, "samples", {})["searchId"]
    state = core.search.status(sid)
    assert state["status"] == "failed" and state["error"]["code"] == "internal-error"
    assert [data for name, data in events if name == "search.finished"] == [state]
    assert not core.conn.in_transaction and not core.search.results()
    core.conn.execute("DROP TRIGGER refuse")
    run(core, core.search.run_pitch, [{"seconds": .6, "low": "A4"}], {}, "samples", {})
