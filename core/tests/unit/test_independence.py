"""采样独立化与删除原片（规格 04 §4.8、§4.5、16 S12；ARCHITECTURE §4.9；L32）：无损切片与原存储逐样本相同、读到的分析继续可读、
删除原片后原片保留为“媒体已释放”（段与标签留着）、切片外报“原片媒体已释放”、其他采样与库内整轨删掉、原片文件不碰。"""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
from pathlib import Path

import numpy as np
import pytest

from ottosmasher.core import assets as assets_mod
from ottosmasher.core import visuals
from ottosmasher.core.errors import CoreError
from ottosmasher.core.independence import IndependenceService, run_job
from ottosmasher.media import decode as dec, wavfile
from test_rhythm_service import align, core, sample  # noqa: F401 — 同一组合成素材

pytestmark = pytest.mark.skipif(shutil.which("ffmpeg") is None, reason="ffmpeg not on PATH")


class FakeJobs:
    def __init__(self) -> None:
        self.adopters: dict = {}
        self.submitted: list = []

    def submit(self, kind, params, affects=None, *, wait_for=()):
        self.submitted.append(params)
        return {"id": f"job{len(self.submitted)}"}


class Ctx:
    def progress(self, *a, **k):
        pass


def independ(core, ids, delete_source=None):  # noqa: F811
    svc = IndependenceService(core.conn, core.ws, FakeJobs(), core.sources)
    svc.submit(ids, delete_source)
    params = svc.jobs.submitted[-1]
    result = run_job(params, Ctx())
    svc._adopt({"id": "job", "params": json.dumps(params)}, result)
    assert result == {"n": len(params["items"])}
    return svc


def pcm(core, aid, a, b):  # noqa: F811
    asset = assets_mod.get(core.conn, aid)
    ref, win, _m = assets_mod.locate(core.conn, core.ws.root, asset, a, b)
    sr = ref.sample_rate
    return dec.decode_frames(ref, round(win.to_file(a) * sr), round(win.to_file(b) * sr), cache=core.ws.data / "Cache")


def saved_candidate(core):
    from test_subtitle_candidates import change

    src = core.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (core.aid,)).fetchone()[0]
    change(core.conn, core.edits, "asset", "sound_asset", core.aid, roles=["vocal"])
    change(core.conn, core.edits, "source", "source", src, default_vocal=core.aid)
    core.edits.apply({"ops": [{"entity": "segment", "op": "create", "fields": {
        "source_id": src, "origin": "typed", "text": "keep", "start": 2., "end": 3.,
    }}]})
    change(core.conn, core.edits, "source", "source", src, subtitle_candidates=True)
    clip, = core.samples.ids(sourceId=src)
    saved = change(core.conn, core.edits, "sample", "sample", clip, candidate_state=0)
    return src, clip, saved["edit_id"]


def test_release_cannot_lose_independent_sample_to_undo(core):
    src, clip, saved = saved_candidate(core)
    before = pcm(core, core.aid, 2., 3.)
    independ(core, [clip], delete_source=src)
    assert core.sources.get(src)["media_state"] == "released"
    with pytest.raises(CoreError, match="edit-not-undoable"):
        core.edits.undo_one(saved)
    assert core.samples.get(clip)["independent"]
    assert np.array_equal(before, pcm(core, core.aid, 2., 3.))


def test_release_rechecks_saved_candidate_at_adoption(core):
    src, clip, saved = saved_candidate(core)
    job = core.independence.submit([clip], src)
    row = dict(core.jobs._row(job["id"]))
    result = run_job(json.loads(row["params"]), Ctx())
    core.edits.undo_one(saved)
    assert core.samples.get(clip)["subtitle_candidate"]
    with pytest.raises(CoreError, match="independ-invalid"):
        core.independence._adopt(row, result)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(clip)["independent"]
    assert not list(core.ws.library.rglob("*.wav"))


def test_independ_then_release_keeps_analysis(core):  # noqa: F811
    keep = sample(core, 2.0, 5.6, name="残す")
    align(core, keep)
    other = sample(core, 7.0, 8.0, name="消す")
    before = pcm(core, core.aid, 2.5, 3.5)
    view0 = core.speech.sample_view(keep)
    assert view0["head"] is not None
    plan = IndependenceService(core.conn, core.ws, FakeJobs(), core.sources).plan([keep])
    assert plan[0]["bytes"] > 0 and not plan[0]["picture"]  # wav 原片没有画面
    independ(core, [keep])
    row = core.samples.get(keep)
    assert row["detail"]["independent"]
    # 切片与原存储逐样本相同；原片还在时按主存储读（主存储优先）
    st = core.conn.execute("SELECT kind, range_start, range_end FROM asset_storage WHERE asset_id=? ORDER BY kind", (core.aid,)).fetchall()
    assert [r[0] for r in st] == ["materialized_slice", "primary"]
    # 删除原片（媒体已释放）
    src = core.conn.execute("SELECT source_id, path FROM sound_asset a JOIN source s ON s.id=a.source_id WHERE a.id=?", (core.aid,)).fetchone()
    assert core.sources.delete_preview(src[0])["mediaState"] == "available"
    out = core.sources.delete(src[0], release=True)
    assert out["released"] and out["keptSamples"] == 1
    assert core.conn.execute("SELECT media_state FROM source WHERE id=?", (src[0],)).fetchone()[0] == "released"
    assert core.conn.execute("SELECT COUNT(*) FROM sample WHERE id=?", (other,)).fetchone()[0] == 0  # 其他采样删掉
    assert core.conn.execute("SELECT COUNT(*) FROM text_segment WHERE source_id=?", (src[0],)).fetchone()[0] == 1  # 段留着
    import os

    assert os.path.isfile(src[1])  # 原片文件不碰
    after = pcm(core, core.aid, 2.5, 3.5)
    assert np.array_equal(before, after)  # 切片逐样本相同
    view1 = core.speech.sample_view(keep)
    assert view1["head"] is not None and view1["head"]["runId"] == view0["head"]["runId"]  # 读到的分析继续可读（L32）
    assert core.rhythm.view(keep)["blocks"]  # 节奏照常（只解码采样范围，在切片里）
    from ottosmasher.core import playback as playback_mod

    h = playback_mod.resolve_asset(core.conn, core.ws.root, core.aid, 2.5, 3.0)
    assert "/Independent/" in h["path"].replace("\\", "/") and h["fileStart"] == pytest.approx(2.5 - st[0][1], abs=1e-6)
    with pytest.raises(CoreError) as ei:
        pcm(core, core.aid, 6.0, 6.5)  # 切片之外
    assert ei.value.code == "media-released"
    assert core.samples.get(keep)["media_state"] == "released"
    assert core.sources.delete_preview(src[0])["mediaState"] == "released"
    # 媒体已释放的原片再删除 = 全部删除
    core.sources.delete(src[0], release=True)
    assert core.conn.execute("SELECT COUNT(*) FROM source WHERE id=?", (src[0],)).fetchone()[0] == 0


def video_source(core, tmp_path):
    mkv = tmp_path / "v.mkv"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=size=64x36:rate=24:duration=4", "-f", "lavfi", "-i", "sine=sample_rate=16000:duration=4",
                    "-c:v", "libx264", "-c:a", "flac", str(mkv)], check=True)
    r = core.sources.add([str(mkv)])[0]
    return mkv, r


def test_picture_clip_materialized_for_video_sources(core, tmp_path):  # noqa: F811
    _, r = video_source(core, tmp_path)
    aid = r["assets"][0]["assetId"]
    sid = core.samples.create(aid, 1.0, 2.0, name="画")["id"]
    assert IndependenceService(core.conn, core.ws, FakeJobs(), core.sources).plan([sid])[0]["picture"]
    independ(core, [sid], delete_source=r["sourceId"])  # 独立化后接着删除原片
    b = visuals.resolve(core.conn, sample_id=sid, root=core.ws.root)
    assert (b["origin"], b["mode"], b["state"]) == ("sample", "materialized_clip", "ok")
    assert visuals.picture_time(b, 1.5, 0.5) == pytest.approx(0.5)  # 片段时间 = 原片秒 − 片段起点
    assert "/Independent/" in b["path"].replace("\\", "/") and b["path"].endswith(".mp4")
    assert core.conn.execute("SELECT media_state FROM source WHERE id=?", (r["sourceId"],)).fetchone()[0] == "released"
    # 声音切片是 24 位整数 WAV（FLAC 源 = 无损）
    mf = core.conn.execute("SELECT m.path FROM asset_storage s JOIN media_file m ON m.id=s.media_file_id WHERE s.asset_id=?", (aid,)).fetchone()[0]
    assert mf.endswith(".wav")


@pytest.mark.parametrize("rate,channels,save", [(48000, 6, wavfile.save_wav24), (44100, 2, wavfile.save_wav_f32)])
def test_independent_slice_matches_original_at_stream_end(core, tmp_path, rate, channels, save):
    wav = tmp_path / "input.wav"
    save(wav, np.random.default_rng(7).uniform(-0.9, 0.9, (rate, channels)).astype(np.float32), rate)
    source = core.sources.add([str(wav)])[0]
    aid = source["assets"][0]["assetId"]
    sid = core.samples.create(aid, .25, 1., name="end")["id"]
    before = pcm(core, aid, .25, 1.)
    independ(core, [sid], source["sourceId"])
    assert np.array_equal(pcm(core, aid, .25, 1.), before)


def release_plan(core):
    keep = sample(core, name="keep")
    other = sample(core, 7.0, 8.0, name="other")
    src = core.conn.execute("SELECT source_id FROM sound_asset WHERE id=?", (core.aid,)).fetchone()[0]
    return src, keep, other


@pytest.mark.parametrize("deleted", [False, True])
def test_release_keeps_track_local_tags_and_undo_without_keeping_the_audio(core, tmp_path, deleted):
    src, keep, _ = release_plan(core)
    original = tmp_path / "input.wav"
    wavfile.save_wav24(original, np.zeros((16000, 1), dtype=np.float32), 16000)
    clip = core.reimport.commit(core.aid, 4., str(original))
    aid = clip["asset_id"]
    # Even an old slice from a removed sample must not become permanent just because of a label.
    independ(core, [clip["id"]])
    core.samples.delete([clip["id"]])
    paths = list(core.ws.library.rglob("*.wav"))
    assert len(paths) == 2
    tag = core.edits.apply({"ops": [{"entity": "range_tag", "op": "create", "fields": {
        "source_id": src, "scope": "asset", "scope_asset_id": aid, "start": .1, "end": .4,
        "label": "attack", "tags": ["effect:door"],
    }}]})["changes"][0]["id"]
    if deleted:
        edit = core.edits.apply({"ops": [{"entity": "range_tag", "id": tag, "version": 1, "fields": {"deleted": True}}]})
    independ(core, [keep])
    core.sources.delete(src, release=True, permanent=True)
    if deleted:
        core.edits.undo_one(edit["edit_id"])
    q = core.conn.execute
    row = q('SELECT scope_asset_id, start, "end", label, tags, deleted FROM range_tag WHERE id=?', (tag,)).fetchone()
    assert row and tuple(row) == (aid, .1, .4, "attack", '["effect:door"]', 0)
    track = assets_mod.get(core.conn, aid)
    assert track["mapping"] == [[0., 4.], [1., 5.]] and track["media_file_id"] is None
    assert not q("SELECT 1 FROM asset_storage WHERE asset_id=?", (aid,)).fetchone()
    assert original.exists() and not any(path.exists() for path in paths)
    assert not q("PRAGMA foreign_key_check").fetchall()
    core.sources.delete(src, release=True, permanent=True)
    assert not q("SELECT 1 FROM range_tag WHERE id=?", (tag,)).fetchone()
    assert not q("SELECT 1 FROM sound_asset WHERE id=?", (aid,)).fetchone()
    assert original.exists() and not q("PRAGMA foreign_key_check").fetchall()


def test_release_drops_many_samples_in_one_transaction(core):
    from conftest import make_sample

    src, keep, _ = release_plan(core)
    independ(core, [keep])
    for _ in range(24):
        make_sample(core.conn, core.aid)
    # 每份清单都装得下，两次展开待删除清单就超过限制。
    old = core.conn.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, 32)
    try:
        result = core.sources.delete(src, release=True)
    finally:
        core.conn.setlimit(sqlite3.SQLITE_LIMIT_VARIABLE_NUMBER, old)
    assert result["released"] and result["keptSamples"] == 1
    assert [r[0] for r in core.conn.execute("SELECT id FROM sample")] == [keep]
    assert core.samples.get(keep)["detail"]["independent"]


def test_release_defers_only_its_source_until_cancelled(core, tmp_path):
    src, keep, _ = release_plan(core)
    align(core, keep)
    second = tmp_path / "second.wav"
    wavfile.save_wav24(second, np.zeros((16000, 1), dtype=np.float32), 16000)
    aid = core.sources.add([str(second)])[0]["assets"][0]["assetId"]
    job = core.independence.submit([keep], src)
    core.auto.run()
    jobs = core.jobs.list()
    assert [j["affects"]["asset"] for j in jobs if j["kind"] == "f0.measure"] == [[aid]]
    assert not any(j["kind"] == "search.index" for j in jobs)
    core.jobs.cancel(job["id"])
    core.auto.run()
    jobs = core.jobs.list()
    assert any(j["kind"] == "f0.measure" and core.aid in j["affects"]["asset"] for j in jobs)
    assert any(j["kind"] == "search.index" and keep in j["affects"]["sample"] for j in jobs)


def test_release_waits_for_existing_background_job(core, monkeypatch):
    src, keep, _ = release_plan(core)
    core.auto.run()
    bg = next(j for j in core.jobs.list() if j["kind"] == "f0.measure")
    release = core.independence.submit([keep], src)
    started = []

    def start(row):
        started.append(row["id"])
        core.conn.execute("UPDATE job SET status='running' WHERE id=?", (row["id"],))

    monkeypatch.setattr(core.jobs, "_start", start)
    core.jobs.pump()
    assert started == [bg["id"]]
    core.jobs._finish(bg["id"], "succeeded")
    core.jobs.pump()
    assert started == [bg["id"], release["id"]]


def test_release_rechecks_user_jobs_before_adoption(core):
    src, keep, other = release_plan(core)
    user = core.jobs.submit("search.index", {}, {"sample": [other]})
    with pytest.raises(CoreError, match="source-has-active-jobs"):
        core.independence.submit([keep], src)
    core.jobs.cancel(user["id"])
    job = core.independence.submit([keep], src)
    row = dict(core.jobs._row(job["id"]))
    result = run_job(json.loads(row["params"]), Ctx())
    user = core.jobs.submit("f0.measure", {}, {"asset": [core.aid]})
    with pytest.raises(CoreError, match="source-has-active-jobs"):
        core.independence._adopt(row, result)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["detail"]["independent"]
    assert core.samples.get(other)
    assert not list(core.ws.library.rglob("*.wav"))
    assert core.jobs.summary(user["id"])["status"] == "queued"


def test_release_failure_rolls_back_slices(core, monkeypatch):
    src, keep, other = release_plan(core)

    def fail(*args):
        raise CoreError("storage-remove", path="busy")

    with monkeypatch.context() as patch:
        patch.setattr(core.sources, "_collect_unreferenced", fail)
        with pytest.raises(CoreError, match="storage-remove"):
            independ(core, [keep], src)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["detail"]["independent"]
    assert core.samples.get(other)
    assert not list(core.ws.library.rglob("*.wav"))
    assert not core.conn.execute("SELECT 1 FROM asset_storage WHERE kind='materialized_slice'").fetchone()
    independ(core, [keep], src)
    assert core.sources.get(src)["media_state"] == "released"
    assert len(list(core.ws.library.rglob("*.wav"))) == 1


def test_existing_slice_is_never_replaced_or_removed_during_rollback(core):
    from ottosmasher.core.libdirs import independent_dir

    src, keep, other = release_plan(core)
    folder = independent_dir(core.ws, core.conn, src)
    existing = folder / f"other__{other[:12]}.wav"
    existing.write_bytes(b"already here")
    with pytest.raises(CoreError, match="export-exists"):
        independ(core, [keep, other], src)
    assert existing.read_bytes() == b"already here"
    assert list(folder.iterdir()) == [existing]
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.conn.execute("SELECT 1 FROM sample WHERE independent").fetchone()


def test_rollback_does_not_delete_replaced_file(core, monkeypatch):
    src, keep, _ = release_plan(core)
    target = None

    def fail(*args):
        nonlocal target
        target, = core.ws.library.rglob("*.wav")
        replacement = target.with_suffix(".tmp")
        replacement.write_bytes(b"replacement")
        replacement.replace(target)
        raise CoreError("storage-remove", path="busy")

    monkeypatch.setattr(core.sources, "_collect_unreferenced", fail)
    with pytest.raises(CoreError, match="storage-remove"):
        independ(core, [keep], src)
    assert target.read_bytes() == b"replacement"
    assert core.sources.get(src)["media_state"] == "available"


@pytest.mark.parametrize("change", ["add", "edit", "new-track"])
def test_release_does_not_drop_changes_after_confirmation(core, change):
    from conftest import make_asset

    src, keep, other = release_plan(core)
    job = core.independence.submit([keep], src)
    row = dict(core.jobs._row(job["id"]))
    result = run_job(json.loads(row["params"]), Ctx())
    if change == "add":
        other = sample(core, 5.8, 6.1, name="added later")
    elif change == "edit":
        core.edits.apply({"ops": [{"entity": "sample", "id": other, "version": 1, "fields": {"note": "later"}}]})
    else:
        make_asset(core.conn, src)
    with pytest.raises(CoreError, match="sample-plan-stale"):
        core.independence._adopt(row, result)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["independent"] and core.samples.get(other)
    assert not list(core.ws.library.rglob("*.wav"))


def test_release_ignores_unrelated_changes_and_keeps_notes_on_selected_samples(core, tmp_path):
    src, keep, other = release_plan(core)
    job = core.independence.submit([keep], src)
    row = dict(core.jobs._row(job["id"]))
    result = run_job(json.loads(row["params"]), Ctx())
    core.edits.apply({"ops": [{"entity": "sample", "id": keep, "version": 1, "fields": {"note": "later"}}]})
    second = tmp_path / "second.wav"
    wavfile.save_wav24(second, np.zeros((16000, 1), dtype=np.float32), 16000)
    aid = core.sources.add([str(second)])[0]["assets"][0]["assetId"]
    unaffected = core.samples.create(aid, .1, .2, name="unrelated")["id"]
    core.independence._adopt(row, result)
    assert core.sources.get(src)["media_state"] == "released"
    assert core.samples.get(keep)["detail"]["note"] == "later" and core.samples.get(unaffected)
    assert not core.conn.execute("SELECT 1 FROM sample WHERE id=?", (other,)).fetchone()


def test_already_independent_selection_is_protected_while_releasing(core):
    src, keep, other = release_plan(core)
    independ(core, [keep, other])
    job = core.independence.submit([keep], src)
    with pytest.raises(CoreError, match="sample-has-active-jobs"):
        core.samples.delete([keep])
    core.jobs.cancel(job["id"])
    assert core.samples.delete([keep]) == {"deleted": 1}


@pytest.mark.parametrize("when", ["before-worker", "before-adoption"])
def test_independence_rechecks_input_after_submit(core, when):
    src, keep, _ = release_plan(core)
    job = core.independence.submit([keep], src)
    row = dict(core.jobs._row(job["id"]))
    params = json.loads(row["params"])
    path = params["items"][0]["file"]["path"]
    if when == "before-adoption":
        result = run_job(params, Ctx())
    with open(path, "ab") as output:
        output.write(b"changed")
    with pytest.raises(CoreError, match="source-changed"):
        if when == "before-worker":
            run_job(params, Ctx())
        else:
            core.independence._adopt(row, result)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["independent"]


def test_independence_does_not_overwrite_a_new_picture_binding(core, tmp_path):
    mkv, r = video_source(core, tmp_path)
    sid = core.samples.create(r["assets"][0]["assetId"], 1., 2., name="video")["id"]
    job = core.independence.submit([sid], r["sourceId"])
    row = dict(core.jobs._row(job["id"]))
    result = run_job(json.loads(row["params"]), Ctx())
    vid = visuals.prepare(core.conn, "sample", sid, str(mkv), offset=.2)
    core.edits.apply({"ops": [{"entity": "sample", "id": sid, "version": 1, "fields": {"visual_binding_id": vid}}]})
    with pytest.raises(CoreError, match="independ-invalid"):
        core.independence._adopt(row, result)
    assert visuals.resolve(core.conn, sample_id=sid)["bindingId"] == vid
    assert core.sources.get(r["sourceId"])["media_state"] == "available"


@pytest.mark.parametrize("change", ["truncated", "replaced", "missing", "incomplete-report"])
def test_release_rejects_damaged_or_swapped_staging_file(core, change):
    src, keep, other = release_plan(core)
    second = sample(core, 8., 9., name="second")
    job = core.independence.submit([keep, second], src)
    row = dict(core.jobs._row(job["id"]))
    params = json.loads(row["params"])
    result = run_job(params, Ctx())
    path = Path(params["items"][1]["wav"])
    if change == "truncated":
        with path.open("r+b") as out:
            out.truncate(path.stat().st_size // 2)
    elif change == "replaced":
        rate, channels, _, frames = wavfile.info(path)
        replacement = path.with_suffix(".tmp")
        wavfile.save_wav24(replacement, np.zeros((frames, channels), np.float32), rate)
        replacement.replace(path)
    elif change == "missing":
        path.unlink()
    else:
        result["outputs"].pop()
    with pytest.raises(CoreError, match="independ-invalid"):
        core.independence._adopt(row, result)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["independent"] and not core.samples.get(second)["independent"]
    assert core.samples.get(other)
    assert not list(core.ws.library.rglob("*.wav"))


@pytest.mark.parametrize("change", ["short", "rate", "channels", "format"])
def test_independence_checks_written_audio_even_if_file_did_not_change(core, monkeypatch, change):
    src, keep, other = release_plan(core)
    save = wavfile.save_wav24

    def bad_output(path, audio, rate):
        if change == "short":
            audio = audio[:-1]
        elif change == "rate":
            rate //= 2
        elif change == "channels":
            audio = np.repeat(audio, 2, axis=1)
        else:
            return wavfile.save_wav_f32(path, audio, rate)
        save(path, audio, rate)

    monkeypatch.setattr(wavfile, "save_wav24", bad_output)
    with pytest.raises(CoreError, match="independ-invalid"):
        independ(core, [keep], src)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["independent"] and core.samples.get(other)
    assert not list(core.ws.library.rglob("*.wav"))


def test_independence_checks_staged_picture_before_release(core, tmp_path):
    mkv, r = video_source(core, tmp_path)
    sid = core.samples.create(r["assets"][0]["assetId"], 1., 2., name="video")["id"]
    job = core.independence.submit([sid], r["sourceId"])
    row = dict(core.jobs._row(job["id"]))
    params = json.loads(row["params"])
    result = run_job(params, Ctx())
    shutil.copyfile(mkv, params["items"][0]["video"]["out"])
    with pytest.raises(CoreError, match="independ-invalid"):
        core.independence._adopt(row, result)
    assert not core.samples.get(sid)["independent"]
    assert core.sources.get(r["sourceId"])["media_state"] == "available"
    assert not list(core.ws.library.rglob("*.mp4")) and not list(core.ws.library.rglob("*.wav"))


def test_release_does_not_adopt_or_delete_a_replacement_at_the_destination(core, monkeypatch):
    from ottosmasher.core import delivery

    src, keep, other = release_plan(core)
    publish = delivery.publish_file

    def replace_after_move(staged, target, **kwargs):
        identity = publish(staged, target, **kwargs)
        rate, channels, _, frames = wavfile.info(target)
        replacement = target.with_suffix(".tmp")
        wavfile.save_wav24(replacement, np.zeros((frames, channels), np.float32), rate)
        replacement.replace(target)
        return identity

    monkeypatch.setattr(delivery, "publish_file", replace_after_move)
    with pytest.raises(CoreError, match="independ-invalid"):
        independ(core, [keep], src)
    assert core.sources.get(src)["media_state"] == "available"
    assert not core.samples.get(keep)["independent"] and core.samples.get(other)
    wav, = core.ws.library.rglob("*.wav")
    assert not wavfile.load_wav24(wav)[0].any()


@pytest.mark.parametrize("method", ["sources.delete", "samples.independ"])
def test_deletion_confirmation_detects_changes_beyond_the_kept_selection(core, method):
    src, keep, other = release_plan(core)
    params = {"id": src} if method == "sources.delete" else {"ids": [keep], "deleteSource": src}

    def state():
        return core._danger_state(method, params, core._danger_preview(method, params))

    before = state()
    core.edits.apply({"ops": [{"entity": "sample", "id": other, "version": 1, "fields": {"note": "edited"}}]})
    assert state() != before


@pytest.mark.parametrize("release", [False, True])
def test_delete_confirmation_checks_edits_to_annotations_only_when_deleting_them(core, release):
    src, keep, _ = release_plan(core)
    if release:
        independ(core, [keep])
    core.edits.apply({"ops": [{"entity": "segment", "op": "create", "fields": {
        "source_id": src, "origin": "typed", "text": "initial", "start": 2., "end": 3.,
    }}]})
    segment = core.conn.execute("SELECT id FROM text_segment WHERE source_id=?", (src,)).fetchone()[0]

    def state():
        return core._danger_state("sources.delete", {"id": src}, core.sources.delete_preview(src))

    before = state()
    core.edits.apply({"ops": [{"entity": "segment", "id": segment, "version": 1, "fields": {"text": "edited"}}]})
    assert (state() == before) is release


@pytest.mark.parametrize("problem,code", [
    ("missing", "asset-file-missing"), ("changed", "source-changed"), ("wrong-range", "asset-file-missing"),
])
def test_release_preserves_source_when_independent_audio_is_unavailable(core, problem, code):
    src, keep, other = release_plan(core)
    independ(core, [keep])
    wav, = core.ws.library.rglob("*.wav")
    if problem == "missing":
        wav.unlink()
    elif problem == "changed":
        with wav.open("ab") as output:
            output.write(b"changed")
    else:
        core.conn.execute("UPDATE asset_storage SET range_start=3.0 WHERE kind='materialized_slice'")
    with pytest.raises(CoreError, match=code):
        core.sources.delete(src, release=True)
    assert core.sources.get(src)["media_state"] == "available"
    assert core.samples.get(other)
    assert len(pcm(core, core.aid, 7., 8.)) > 0
    assert core.conn.execute("SELECT 1 FROM asset_storage WHERE kind='primary'").fetchone()


def test_release_rejects_short_previously_registered_slice_even_when_snapshot_matches(core):
    from ottosmasher.core.json_codec import dumps, loads
    from ottosmasher.media import probe

    src, keep, other = release_plan(core)
    independ(core, [keep])
    wav, = core.ws.library.rglob("*.wav")
    # A prior version could register an already shortened WAV with the planned frame count.
    mid, snap = core.conn.execute(
        "SELECT m.id, m.file_snapshot FROM media_file m JOIN asset_storage s ON s.media_file_id=m.id WHERE s.kind='materialized_slice'"
    ).fetchone()
    wavfile.save_wav24(wav, np.zeros((1600, 1), np.float32), 16000)
    current = {**loads(snap), **probe.snapshot(wav, probe.probe(wav))}
    core.conn.execute("UPDATE media_file SET file_snapshot=? WHERE id=?", (dumps(current), mid))
    with pytest.raises(CoreError, match="independ-invalid"):
        core.sources.delete(src, release=True)
    assert core.sources.get(src)["media_state"] == "available" and core.samples.get(other)
    assert len(pcm(core, core.aid, 2., 5.6)) == 57600


def test_release_checks_independent_video_without_requiring_external_pictures(core, tmp_path):
    _, r = video_source(core, tmp_path)
    aid = r["assets"][0]["assetId"]
    sid = core.samples.create(aid, 1., 2., name="video")["id"]
    independ(core, [sid])
    video, = core.ws.library.rglob("*.mp4")
    video.unlink()
    with pytest.raises(CoreError, match="file-missing"):
        core.sources.delete(r["sourceId"], release=True)
    assert core.sources.get(r["sourceId"])["media_state"] == "available"
    # Explicitly bound external images are not part of the materialized clip.
    image = tmp_path / "image.png"
    image.write_bytes(b"external")
    binding = visuals.prepare(core.conn, "sample", sid, str(image))
    core.edits.apply({"ops": [{"entity": "sample", "id": sid, "version": 1, "fields": {"visual_binding_id": binding}}]})
    image.unlink()
    assert core.sources.delete(r["sourceId"], release=True)["keptSamples"] == 1
    assert visuals.resolve(core.conn, sample_id=sid, root=core.ws.root)["bindingId"] == binding


def test_slice_lookup_matches_file_window_at_epsilon_boundaries(core):
    from ottosmasher.core.pitch import asset_identities
    from ottosmasher.domain.mapping import EPS, FileWindow

    src, keep, _ = release_plan(core)
    independ(core, [keep], src)
    a = assets_mod.get(core.conn, core.aid)
    lo, hi = core.conn.execute("SELECT range_start,range_end FROM asset_storage WHERE asset_id=?", (core.aid,)).fetchone()
    win = FileWindow(lo, hi)
    ranges = [(lo - d, hi + d) for d in (0., EPS / 2, EPS, EPS * 2, 5e-7)]
    got = asset_identities(core.conn, {core.aid: ranges})[core.aid]["identities"]
    for rg in ranges:
        if win.covers(*rg):
            assert assets_mod.locate(core.conn, core.ws.root, a, *rg)[1] == win
            assert got[rg] == core.speech.pitch.identity(core.aid, *rg)[1]
        else:
            with pytest.raises(CoreError, match="media-released"):
                assets_mod.locate(core.conn, core.ws.root, a, *rg)
            assert got[rg] is None


def test_pitch_coverage_needs_one_slice_covering_the_whole_range(core):
    from ottosmasher.core.pitch import pitch_coverage
    from ottosmasher.models import f0store

    src, keep, other = release_plan(core)
    ident = core.speech.pitch.identity(core.aid, 2., 5.6)[1]
    path = core.ws.root / "frames.npy"
    np.save(path, np.zeros((f0store.total_frames(10.), 3), dtype=np.float32))
    f0store.adopt_chunk(core.ws.f0, core.aid, ident, 0, path, {})
    # Opposite order to the stored slices. The third range spans both clips.
    intervals = [(keep, core.aid, 2., 5.6), (other, core.aid, 7., 8.), ("across", core.aid, 3., 7.2)]
    independ(core, [other, keep])
    assert pitch_coverage(core.conn, core.ws.f0, intervals)["ready"] == [keep, other, "across"]
    core.sources.delete(src, release=True)
    after = pitch_coverage(core.conn, core.ws.f0, intervals)
    assert after["ready"] == [keep, other] and after["pending"] == ["across"]
    assert after["identities"][core.aid]["identities"] == {(2., 5.6): ident, (7., 8.): ident, (3., 7.2): None}
