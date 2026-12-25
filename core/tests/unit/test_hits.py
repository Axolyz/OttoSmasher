"""命中上的操作（规格 09 §9.7、10 §10.2.6；ROADMAP L22、L25）：核对有效、证据方案卡拍（裁出命中段）、导出、REAPER。"""

from __future__ import annotations

import pytest
from test_rhythm_service import align, core, sample, set_setting  # noqa: F401
from test_search_index import run_index_job
from test_search_service import _put_f0, inline, run

from ottosmasher.core.errors import CoreError
from ottosmasher.media import wavfile

WORDS = {"stretch": "stretch", "fragment": " · frag"}


def speech_hit(c, tmp_path, query, bpm=180.0):
    inline(c)
    s = sample(c, name="台词")
    align(c, s)
    run_index_job(c, [s], tmp_path)
    c.rhythm.set_bpm(bpm)
    st, page = run(c, c.search.run_speech, query, {})
    return s, st["resultId"], page["rows"][0]


def test_changed_cells_block_old_hit_until_research(core, tmp_path):
    query = {"blocks": [{"note": [0, .2]}, {"note": [.5, .7]}, {"note": [1, 1.2]}],
             "strategy": "rank", "scope": "sentence", "maxDeviation": 1, "meanDeviation": 1}
    sid, rid, row = speech_hit(core, tmp_path, query)
    ref = (rid, row["rank"], 0)
    before = core.hits.sound_plan(core.hits.resolve(*ref), whole=True)
    assert before.scheme.map.out_frames == 32022
    core.rhythm.set_params(sid, core.samples.get(sid)["version"], {"cells": {"5": 9}})
    old = core.search.page(rid)["rows"][0]
    assert (old["rank"], old["hits"], old["state"]) == (row["rank"], row["hits"], "stale")
    for version in ("original", "stretched"):
        with pytest.raises(CoreError, match="hit-stale"):
            core.hits.render(*ref, version, "voice")
        with pytest.raises(CoreError, match="hit-stale"):
            core.hits.export(*ref, version, WORDS, exports=core.drag_exports, whole_plan=True)
    with pytest.raises(CoreError, match="hit-stale"):
        core.hits.stretched_video(*ref, WORDS)
    with pytest.raises(CoreError, match="hit-stale"):
        core.handoff.reaper_items([{"resultId": rid, "rank": row["rank"], "index": 0, "wholePlan": True}], WORDS, "fitted")

    run_index_job(core, [sid], tmp_path)
    assert core.search.page(rid)["rows"][0]["state"] == "stale"
    fresh, page = run(core, core.search.run_speech, query, {})
    hit = core.hits.resolve(fresh["resultId"], page["rows"][0]["rank"], 0)
    after = core.hits.sound_plan(hit, whole=True)
    assert after.cells[5] == 9 and after.scheme.density == hit["hit"]["evidence"]["density"]
    assert after.scheme.map.out_frames == 36478
    core.edits.undo()
    assert core.hits.sound_plan(core.hits.resolve(*ref), whole=True).identity() == before.identity()
    assert core.search.page(fresh["resultId"])["rows"][0]["state"] == "stale"
    core.rhythm.set_params(sid, core.samples.get(sid)["version"], {"cells": {}})
    assert core.search.page(rid)["rows"][0]["state"] == "ok"


@pytest.mark.parametrize("patch", [{"splits": [3]}, {"cuts": [2]}, {"merges": [4]}, {"sensitivity": 1.5}, {"segmentThreshold": .5}])
def test_free_hits_check_rhythm_parameters(core, tmp_path, patch):
    sid, rid, row = speech_hit(core, tmp_path, {"blocks": [{"vowel": "a"}]})
    core.rhythm.set_params(sid, core.samples.get(sid)["version"], patch)
    with pytest.raises(CoreError, match="hit-stale"):
        core.hits.resolve(rid, row["rank"], 0)


def test_hit_render_uses_evidence_scheme_and_cuts_the_hit(core, tmp_path):
    s, rid, row = speech_hit(core, tmp_path, {"blocks": [{"note": [0, 0.5]}, {"note": [1, 1.5]}], "strategy": "rank"})
    h = row["hits"][0]
    info = core.hits.wire(rid, row["rank"], 0)
    assert info["stretch"] and info["plan"] == h["evidence"]["plan"] and info["bpm"] == 180.0
    assert (info["start"], info["end"]) == (h["start"], h["end"])
    r = core.hits.render(rid, row["rank"], 0, "stretched", "voice").result
    assert r["plan"] == h["evidence"]["plan"] and r["bpm"] == 180.0
    path = core.rhythm.resolve_render(r["key"])["path"]
    rate, _ch, _b, frames = wavfile.info(path)
    # 命中段 ≈ 原长 / 速度（只渲染命中这段，不是整句）
    plan = core.hits.sound_plan(core.hits.resolve(rid, row["rank"], 0), whole=True)
    assert plan.name == "target" and plan.scheme.speed == pytest.approx(h["evidence"]["speed"])
    whole = plan.scheme.map.out_frames / plan.scheme.map.sr
    assert 0 < frames / rate < whole
    assert frames / rate == pytest.approx((h["end"] - h["start"]) / h["evidence"]["speed"], rel=0.35)
    # 再要一次：复用缓存
    assert core.hits.render(rid, row["rank"], 0, "stretched", "voice").result["key"] == r["key"]
    o = core.hits.render(rid, row["rank"], 0, "original", "voice+click").result
    assert o["duration"] == pytest.approx(h["end"] - h["start"], abs=1e-3)
    # 导出：原声与卡拍；REAPER 两种
    p0 = core.hits.export(rid, row["rank"], 0, "original", WORDS)["path"]
    target = {"kind": "hit", "resultId": rid, "rank": row["rank"], "index": 0, "version": "stretched"}
    response = core.dispatch({"id": 1, "m": "audio.export", "p": {"target": target, "words": WORDS}})
    assert response["ok"], response
    p1 = response["r"]["path"]
    from pathlib import Path
    import numpy as np
    assert np.array_equal(wavfile.load_wav24(Path(path))[0], wavfile.load_wav24(Path(p1))[0])
    assert "__OT1-S" in p0 and Path(p0).name.startswith("kaka") and "stretch-180BPM" in p1
    for kind in ("original", "fitted"):
        out = core.handoff.reaper_handoff([], WORDS, kind=kind, hits=[{"resultId": rid, "rank": row["rank"], "index": 0}])
        assert out["count"] == 1 and out["clipboard"].startswith("<ITEM")


def test_hit_validity_and_pitch_has_no_stretch(core, tmp_path):
    s, rid, row = speech_hit(core, tmp_path, {"blocks": [{"vowel": "a"}]})
    assert core.hits.wire(rid, row["rank"], 0)["plan"] == "near_fast"  # 不限节奏：整句近快
    with pytest.raises(CoreError) as e:
        core.hits.wire(rid, row["rank"], 99)
    assert e.value.code == "hit-not-found"
    align(core, s)  # 分析换了 → 命中已失效
    with pytest.raises(CoreError) as e:
        core.hits.render(rid, row["rank"], 0, "stretched", "voice")
    assert (e.value.code, e.value.args_["state"]) == ("hit-stale", "stale")
    p = sample(core, start=6.0, end=8.0, name="音")
    _put_f0(core)
    st, page = run(core, core.search.run_pitch, [{"seconds": 0.5, "low": "A4"}], {}, "samples", {"text": "音"})
    prow = page["rows"][0]
    assert prow["sampleId"] == p
    info = core.hits.wire(st["resultId"], prow["rank"], 0)
    assert not info["stretch"] and info["plan"] is None
    with pytest.raises(CoreError) as e:
        core.hits.render(st["resultId"], prow["rank"], 0, "stretched", "voice")
    assert e.value.code == "hit-no-stretch"


def test_slice_knots_strictly_increasing():
    from types import SimpleNamespace
    from ottosmasher.algo.stretch import TimeMap
    from ottosmasher.core.rhythm import SoundPlan

    knots = [(0, 0), (100, 150), (101, 300), (400, 500)]
    for a, b in [(150, 300), (149, 301), (0, 500), (151, 299), (10, 20)]:
        mapping = TimeMap(48000, 0, 400, 500, [], [], [], 1, 1, knots)
        pts = SoundPlan(None, (0., 1.), (), SimpleNamespace(map=mapping), "near_fast", (a, b)).knots()
        assert pts[0][1] == a and pts[-1][1] == b or len(pts) >= 2
        assert all(q[0] > p[0] and q[1] > p[1] for p, q in zip(pts, pts[1:]))


def test_hit_stretched_video_uses_the_hit_scheme(core, tmp_path):
    """命中的卡拍视频（12 §12.5“卡拍版只能导出完整采样或命中”）：同映射变速 = 时长与命中卡拍试听相同、首帧取命中起点、帧时刻单调；
    原速画面 = 命中原长，另存命中卡拍 WAV。"""
    import json
    import subprocess

    from ottosmasher.core import visuals

    s, rid, row = speech_hit(core, tmp_path, {"blocks": [{"note": [0, 0.5]}, {"note": [1, 1.5]}], "strategy": "rank"})
    h = row["hits"][0]
    mp4 = tmp_path / "pic.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=25:duration=12", "-c:v", "libx264", str(mp4)], check=True)
    vb = visuals.prepare(core.conn, "sample", s, str(mp4), mode="sync")
    core.edits.apply({"ops": [{"entity": "sample", "id": s, "version": core.samples.get(s)["version"], "fields": {"visual_binding_id": vb}}]})
    r, bundle = core.hits.stretched_video(rid, row["rank"], 0, WORDS)
    out = core.video_export.range(r["assetId"], h["start"], h["end"], "台词", words=WORDS, sample_id=s, version="stretched", picture="synced", stretched=bundle)
    params = json.loads(core.conn.execute("SELECT params FROM job WHERE id = ?", (out["job"]["id"],)).fetchone()[0])
    heard = core.hits.render(rid, row["rank"], 0, "stretched", "voice").result["duration"]
    assert params["duration"] == pytest.approx(heard, abs=1e-3)
    assert params["frames"] == pytest.approx(heard * 25, abs=1)
    times = params["times"]
    assert times[0] == pytest.approx(h["start"], abs=0.02)  # 合成素材：资产局部秒 = 原片秒
    assert all(b >= a for a, b in zip(times, times[1:])) and times[-1] <= h["end"] + 1e-6
    assert "stretch-180BPM" in params["target"]
    # 再要一次：同一个稳定键（还没完成 → 新任务，但目标文件名相同）
    r2, b2 = core.hits.stretched_video(rid, row["rank"], 0, WORDS)
    assert b2["key"] == bundle["key"]
    orig = core.video_export.range(r["assetId"], h["start"], h["end"], "台词", words=WORDS, sample_id=s, version="stretched", picture="original", stretched=b2)
    p2 = json.loads(core.conn.execute("SELECT params FROM job WHERE id = ?", (orig["job"]["id"],)).fetchone()[0])
    assert p2["duration"] == pytest.approx(h["end"] - h["start"]) and orig["stretchedWav"].endswith(".wav") and "stretch-180BPM" in orig["stretchedWav"]
    with pytest.raises(CoreError):
        core.video_export.range(r["assetId"], h["start"], h["end"], "台词", version="stretched")  # 卡拍版要命中方案

def test_hit_cache_preserves_rest_order():
    from types import SimpleNamespace as Obj
    from ottosmasher.core.rhythm import SoundPlan

    def key(rests):
        scheme = Obj(density=2, bpm=120, beats=Obj(rest_cells=rests))
        plan = SoundPlan(Obj(identity="a"), (0, 1), (1, 1, 1), scheme, "near_fast", (0, 500))
        return plan.render_key("voice")
    assert key([1, 2, 0]) != key([2, 1, 0])


def test_target_offsets_and_penalty_survive_replay(core, tmp_path):
    _, rid, row = speech_hit(core, tmp_path, {"blocks": [{"note": [0, .2]}, {"note": [.5, .7]}, {"note": [1, 1.2]}],
                                            "strategy": "rank", "scope": "sentence", "maxDeviation": 1, "meanDeviation": 1})
    r = core.hits.resolve(rid, row["rank"], 0)
    h = r["hit"]
    ev = h["evidence"]
    core.rhythm.set_bpm(91)
    plan = core.hits.sound_plan(r, True)
    assert plan.scheme.bpm == 180 and plan.name == "target"
    assert plan.analysis.penalty == 1.2
    set_setting(core, "analysis.penalty", 2.0)
    assert core.hits.sound_plan(r).analysis.penalty == 1.2
    i = h["first"]
    def beats(p):
        return p.scheme.beats.onsets
    assert beats(plan)[i+1] - beats(plan)[i] == pytest.approx(.5)
    ev["targetBeats"][1] = .6
    other = core.hits.sound_plan(r, True)
    assert beats(other)[i+1] - beats(other)[i] == pytest.approx(.6)
    assert beats(plan)[:i+1] == beats(other)[:i+1] and beats(plan)[i+2:] == beats(other)[i+2:]
    assert plan.render_key("voice") != other.render_key("voice")


@pytest.mark.parametrize("kind", ["sample", "hit"])
def test_audio_render_keeps_the_exact_plan_for_origin(core, tmp_path, kind):
    from unittest.mock import patch

    sid, rid, row = speech_hit(core, tmp_path, {"blocks": [{"vowel": "a"}]})
    ref = {"id": sid} if kind == "sample" else {"resultId": rid, "rank": row["rank"], "index": 0}
    service = core.rhythm if kind == "sample" else core.hits
    with patch.object(service, "sound_plan", wraps=service.sound_plan) as plan, \
         patch.object(core.hits, "resolve", wraps=core.hits.resolve) as resolve:
        result = core.dispatch({"id": 1, "m": "audio.render", "p": {
            "target": {"kind": kind, "version": "stretched", **ref}}})
    assert result["ok"], result
    assert plan.call_count == 1
    assert resolve.call_count == int(kind == "hit")
    assert core.output.render_origins[result["r"]["key"]].sample_id == sid
