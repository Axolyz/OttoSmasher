"""分离：规格 05 §5.5、14 §14.6、13 §13.3.2；16 R18.1–R18.6、R2.5（伪 Studio + 合成音频）。"""

import subprocess
import sys
from pathlib import Path

import pytest

from fake_studio import make_fake_cli, make_fake_studio
from ottosmasher.core import assets as assets_mod
from ottosmasher.core.errors import CoreError
from ottosmasher.core.samples import SampleService
from ottosmasher.core.separation import SeparationService
from ottosmasher.core.sources import SourceService
from ottosmasher.media import mp3
from ottosmasher.studio import discovery
from test_scheduler import Harness


@pytest.fixture
def env(db, ws, tmp_path):
    h = Harness(db, ws)
    app, data = make_fake_studio(tmp_path / "studio")
    h.set("studio.app_path", app)
    h.set("studio.data_dir", data)
    wav = tmp_path / "src [01].wav"
    subprocess.run(
        ["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=f=440:sample_rate=48000:duration=3", "-ac", "2", "-c:a", "pcm_s16le", str(wav)],
        check=True,
    )
    sources = SourceService(db, workspace_root=ws.root)
    sid = sources.add([str(wav)])[0]["sourceId"]
    aid = assets_mod.list_for_source(db, sid)[0]["id"]
    svc = SeparationService(db, ws, h.s, samples=SampleService(db))
    yield h, svc, sid, aid, data
    h.cleanup()


def list_models(h, svc):
    st = svc.status()
    assert st["ok"] and st["models"] is None
    h.wait_status(st["listingJob"], "succeeded")
    st = svc.status()
    assert st["listingJob"] is None
    return st["models"]


def test_discovery_errors(tmp_path):
    with pytest.raises(CoreError) as e:
        discovery.discover(str(tmp_path / "nope.app"))
    assert e.value.code == "studio-not-found"
    app, data = make_fake_studio(tmp_path / "s")
    (tmp_path / "s" / "data" / "runtime-envs" / "active-runtime.json").unlink()
    with pytest.raises(CoreError) as e:
        discovery.discover(app, data)
    assert e.value.code == "studio-no-runtime"


def test_models_are_filtered_and_classified(env):
    h, svc, *_ = env
    models = {m["name"]: m for m in list_models(h, svc)}
    assert set(models) == {"fake_vocals", "fake_3track", "fake_rhythm"}  # 未下载完整、不支持的不列
    assert (models["fake_vocals"]["stems"], models["fake_vocals"]["vocal"], models["fake_vocals"]["threeTrack"]) == (["Vocals", "Instrumental"], True, False)
    assert (models["fake_3track"]["vocal"], models["fake_3track"]["threeTrack"]) == (False, True)
    assert (models["fake_rhythm"]["vocal"], models["fake_rhythm"]["threeTrack"]) == (False, False)


def test_full_separation_registers_stems_and_runs_again(db, ws, env):
    h, svc, sid, aid, _ = env
    list_models(h, svc)
    job = svc.submit(aid, None, None, "fake_vocals.ckpt", None)["job"]  # 按别名找模型
    h.wait_status(job["id"], "succeeded", "failed", timeout=60)
    assert h.status(job["id"]) == "succeeded", h.s.summary(job["id"])["error"]
    created = svc.results(job["id"])
    by_stem = {a["stem_name"]: a for a in created}
    assert set(by_stem) == {"Vocals", "Instrumental"}  # 声部名保留 Studio 原样
    v = by_stem["Vocals"]
    assert (v["origin"], v["input_asset_id"], v["input_start"], v["input_end"]) == ("separation", aid, 0.0, 3.0)
    assert v["mapping"] == [[0.0, 0.0], [3.0, 3.0]]
    assert v["roles"] == ["vocal"] and by_stem["Instrumental"]["roles"] == []  # 别名表预填（不分大小写）
    assert db.execute("SELECT COUNT(*) FROM default_track").fetchone()[0] == 0  # 不自动设默认轨
    assert db.execute("SELECT COUNT(*) FROM sample").fetchone()[0] == 0  # 整轨分离是原素材的音轨：不建采样
    assert v["production"]["model"] == "fake_vocals" and v["production"]["studioVersion"] == "9.9.9"
    mf = db.execute("SELECT path, location, format, frames, sample_rate FROM media_file WHERE id=?", (v["media_file_id"],)).fetchone()
    assert (mf["location"], mf["format"], mf["frames"], mf["sample_rate"]) == ("library", "mp3", 144000, 48000)
    path = ws.root / mf["path"]
    # L23：Library/Tracks/<作品 集数> [id8]/Separation/
    assert path.is_file() and mf["path"].startswith("Library/Tracks/") and f"[{sid[:8]}]/Separation/" in mf["path"]
    assert 0 <= mp3.decoded_frames(path, 2) - 144000 <= 1152  # 无缝
    private = ws.jobs / job["id"]
    assert (private / "input.json").exists() and (private / "log.txt").exists()
    assert not list((private / "input").rglob("*.wav"))
    assert not list((private / "out").rglob("*.wav"))
    assert not list((private / "tracks").rglob("*.mp3"))
    # 不做自动复用（DECISIONS §9）：再点一次就再跑一次，多一条新音轨，旧的不动
    r = svc.submit(aid, None, None, "fake_vocals", ["Vocals"])
    assert "job" in r and "reused" not in r
    h.wait_status(r["job"]["id"], "succeeded", "failed", timeout=60)
    again = svc.results(r["job"]["id"])
    assert len(again) == 1 and again[0]["id"] != v["id"] and again[0]["stem_name"] == "Vocals"


def test_selection_three_track_crops_mapping(db, env):
    h, svc, sid, aid, _ = env
    list_models(h, svc)
    job = svc.submit(aid, 0.5, 2.0, "fake_3track", ["speech", "effects"], local_tags=["project:dil"])["job"]
    h.wait_status(job["id"], "succeeded", "failed", timeout=60)
    assert h.status(job["id"]) == "succeeded", h.s.summary(job["id"])["error"]
    got = {a["stem_name"]: a for a in svc.results(job["id"])}
    assert set(got) == {"speech", "effects"}
    assert got["speech"]["mapping"] == [[0.0, 0.5], [1.5, 2.0]]
    assert (got["speech"]["roles"], got["effects"]["roles"]) == (["vocal"], ["sfx"])
    # 局部分离（对选区）自动建采样，每个声部一个（所有者 2026-10-13）：整段、名称 = 建议名 · 声部、性质按角色
    rows = {r["asset_id"]: r for r in db.execute('SELECT asset_id, start, "end", name, nature, created_via FROM sample')}
    sp, ef = rows[got["speech"]["id"]], rows[got["effects"]["id"]]
    assert (sp["start"], sp["end"], sp["nature"], sp["created_via"]) == (0.0, 1.5, "speech", "processed") and sp["name"].endswith("\u00b7 speech")
    assert ef["nature"] == "unpitched" and len(rows) == 2
    assert [r[0] for r in db.execute("SELECT tag FROM sample_tag")] == ["project:dil", "project:dil"]
    with pytest.raises(CoreError) as e:
        svc.submit(aid, None, None, "fake_3track", ["Vocals"])
    assert e.value.code == "sep-stems-invalid"
    with pytest.raises(CoreError) as e:
        svc.submit(aid, None, None, "half_downloaded", None)
    assert e.value.code == "studio-model-missing"


def test_several_ranges_in_one_job(db, env):
    """一次分离多段（所有者 2026-10-30）：各段放进同一个任务（模型只加载一次），每段一组声部。"""
    h, svc, sid, aid, _ = env
    list_models(h, svc)
    r = svc.submit(aid, None, None, "fake_vocals", ["Vocals"], [[0.2, 0.8], [1.0, 1.6], [0.2, 0.8]])  # 重复的段只算一次
    h.wait_status(r["job"]["id"], "succeeded", "failed", timeout=60)
    assert h.status(r["job"]["id"]) == "succeeded", h.s.summary(r["job"]["id"])["error"]
    got = sorted(svc.results(r["job"]["id"]), key=lambda a: a["mapping"][0][1])
    assert [a["mapping"] for a in got] == [[[0.0, pytest.approx(0.2)], [pytest.approx(0.6), pytest.approx(0.8)]],
                                           [[0.0, pytest.approx(1.0)], [pytest.approx(0.6), pytest.approx(1.6)]]]
    assert all(a["roles"] == ["vocal"] for a in got)
    assert db.execute("SELECT COUNT(*) FROM sample").fetchone()[0] == 2  # 局部分离照旧每个声部建一个采样
    with pytest.raises(CoreError) as e:
        svc.submit(aid, 0.0, 1.0, "fake_vocals", None, [[0.2, 0.8]])
    assert e.value.code == "range-invalid"


@pytest.mark.parametrize(
    "mode,code",
    [("short", "sep-output-invalid"), ("missing", "sep-output-invalid"), ("error", "studio-failed"), ("exit1", "studio-failed"),
     ("touch", "sep-model-changed"), ("outside", "sep-output-invalid")],
)  # fmt: skip
def test_failures_register_nothing(db, ws, env, mode, code):
    h, svc, sid, aid, data = env
    list_models(h, svc)
    (__import__("pathlib").Path(data) / "mode.txt").write_text(mode)
    job = svc.submit(aid, None, None, "fake_vocals", None)["job"]
    h.wait_status(job["id"], "succeeded", "failed", timeout=60)
    s = h.s.summary(job["id"])
    assert s["status"] == "failed" and s["error"]["code"] == code, s
    assert db.execute("SELECT COUNT(*) FROM sound_asset WHERE origin='separation'").fetchone()[0] == 0
    assert not list((ws.root / "Library" / "Tracks").rglob("*.mp3"))
    assert (ws.jobs / job["id"] / "input" / "input-0.wav").exists()  # Failure evidence is retained.


@pytest.mark.parametrize("mode", ["worker", pytest.param("cli", marks=pytest.mark.skipif(sys.platform == "win32", reason="POSIX launcher"))])
def test_cancel_kills_studio_and_registers_nothing(db, ws, env, mode):
    import os
    import time

    h, svc, sid, aid, data = env
    if mode == "cli":
        make_fake_cli(Path(data).parent)
        h.set("studio.mode", mode)
    list_models(h, svc)
    (Path(data) / "mode.txt").write_text("slow")
    job = svc.submit(aid, None, None, "fake_vocals", None)["job"]
    pid_file = Path(data) / "studio-pid.txt"
    h.pump_until(pid_file.exists, timeout=30)
    pid = int(pid_file.read_text())
    h.s.cancel(job["id"])
    h.wait_status(job["id"], "cancelled", timeout=30)
    time.sleep(0.3)
    from ottosmasher.core.agent_link import _alive

    assert not _alive(pid)  # Studio 子进程也结束了（进程树）
    assert db.execute("SELECT COUNT(*) FROM sound_asset WHERE origin='separation'").fetchone()[0] == 0


def test_late_registration_failure_rolls_back_all_ranges(db, ws, env, monkeypatch):
    h, svc, _, aid, _ = env
    list_models(h, svc)
    registered = []
    changes = []
    svc.on_change = changes.append
    original = svc.samples.insert_checked

    def fail_second(*args, **kwargs):
        if registered:
            raise OSError("synthetic write failure")
        registered.append(original(*args, **kwargs))
        return registered[0]

    monkeypatch.setattr(svc.samples, "insert_checked", fail_second)
    before = set(ws.library.rglob("*.mp3"))
    job = svc.submit(aid, None, None, "fake_vocals", ["Vocals"], [[0.2, 0.8], [1.0, 1.6]])["job"]
    h.wait_status(job["id"], "failed", "succeeded", timeout=60)
    assert h.status(job["id"]) == "failed" and len(registered) == 1
    assert not changes and not svc.results(job["id"])
    assert not db.execute("SELECT 1 FROM sample WHERE id=?", (registered[0],)).fetchone()
    assert set(ws.library.rglob("*.mp3")) == before


def test_failed_adoption_keeps_private_files(db, ws, env):
    h, svc, sid, aid, _ = env
    list_models(h, svc)
    def reject(_job, _result):
        raise CoreError('sep-output-invalid', reason='synthetic-adoption-failure')
    h.s.adopters['separate'] = reject
    job = svc.submit(aid, None, None, 'fake_vocals', ['Vocals'])['job']
    h.wait_status(job['id'], 'failed', timeout=60)
    assert (ws.jobs / job['id'] / 'input' / 'input-0.wav').exists()
    assert list((ws.jobs / job['id'] / 'tracks').glob('*.mp3'))
    assert not svc.results(job['id'])


def test_delete_track_removes_library_file_and_keeps_derived(db, ws, env):
    """删除分离出的音轨：素材库里的文件一起删；拿它加工出来的成品留下，只断开来源。"""
    h, svc, sid, aid, _ = env
    list_models(h, svc)
    job = svc.submit(aid, None, None, "fake_vocals", ["Vocals"])["job"]
    h.wait_status(job["id"], "succeeded", "failed", timeout=60)
    first = svc.results(job["id"])[0]
    job2 = svc.submit(first["id"], None, None, "fake_vocals", ["Vocals"])["job"]
    h.wait_status(job2["id"], "succeeded", "failed", timeout=60)
    derived = svc.results(job2["id"])[0]
    rel = db.execute("SELECT path FROM media_file WHERE id=?", (first["media_file_id"],)).fetchone()[0]
    assert (ws.root / rel).is_file()
    sources = SourceService(db, workspace_root=ws.root)
    assert sources.asset_delete_preview(first["id"])["bytes"] > 0
    assert sources.delete_assets([first["id"]])["deleted"] == 1
    assert not (ws.root / rel).exists()
    assert db.execute("SELECT input_asset_id FROM sound_asset WHERE id=?", (derived["id"],)).fetchone()[0] is None
    assert db.execute("SELECT COUNT(*) FROM media_file WHERE id=?", (first["media_file_id"],)).fetchone()[0] == 0


def test_model_cache_changes_on_nested_files_and_can_refresh(env):
    h, svc, *_ = env
    list_models(h, svc)
    key = svc._key(svc.env())
    nested = Path(svc.env().model_dir) / "new" / "deep"
    nested.mkdir(parents=True)
    (nested / "added.ckpt").write_bytes(b"model")
    assert svc._key(svc.env()) != key
    job = svc.status()["listingJob"]
    h.wait_status(job, "succeeded")
    assert svc.status()["listingJob"] is None
    job2 = svc.status(refresh=True)["listingJob"]
    assert job2 and job2 != job
    h.wait_status(job2, "succeeded")


@pytest.fixture
def cli_env(env):
    if sys.platform == "win32":
        pytest.skip("POSIX test launcher")
    h, svc, sid, aid, data = env
    root = Path(data).parent
    make_fake_cli(root)
    h.set("studio.mode", "cli")
    return h, svc, aid, Path(data)


def test_cli_without_worker_and_frozen_mode(cli_env):
    import json

    h, svc, aid, data = cli_env
    (data.parent / "Fake Studio.app/Contents/Resources/python/worker.py").unlink()
    (data / "runtime-envs/active-runtime.json").unlink()
    h.set("studio.device", "cuda")
    h.set("studio.device_id", 2)
    models = list_models(h, svc)
    assert [(m["name"], m["stems"]) for m in models] == [
        ("fake_vocals", ["Vocals", "Instrumental"]), ("custom", ["speech", "music", "sfx"]),
    ]
    assert svc.status()["env"]["mode"] == "cli"
    job = svc.submit(aid, None, None, "fake_vocals.ckpt", ["Vocals"], [[0, 0.4], [1, 1.5]])["job"]
    h.set("studio.mode", "worker")
    assert not svc.status()["ok"]
    h.wait_status(job["id"], "succeeded", "failed")
    assert h.status(job["id"]) == "succeeded", h.s.summary(job["id"])
    got = svc.results(job["id"])
    assert len(got) == 2 and all(x["stem_name"] == "Vocals" and x["production"]["studioMode"] == "cli" for x in got)
    args = json.loads((data / "cli-args.json").read_text())
    assert args[args.index("--device") + 1] == "cuda"


@pytest.mark.parametrize("mode,code", [("exit1", "studio-failed"), ("missing", "sep-output-invalid"),
                                       ("outside", "sep-output-invalid"), ("touch", "sep-model-changed")])
def test_cli_failure_and_switch_to_worker(cli_env, mode, code):
    h, svc, aid, data = cli_env
    list_models(h, svc)
    (data / "mode.txt").write_text(mode)
    job = svc.submit(aid, None, None, "fake_vocals", None)["job"]["id"]
    h.wait_status(job, "failed", "succeeded")
    assert h.s.summary(job)["error"]["code"] == code
    assert not svc.results(job)
    if mode == "exit1":
        (data / "mode.txt").write_text("ok")
        h.set("studio.mode", "worker")
        assert len(list_models(h, svc)) == 3
        retry = h.s.retry(job)["id"]
        h.wait_status(retry, "succeeded")
        assert svc.results(retry)[0]["production"]["studioMode"] == "worker"


def test_cli_bad_list_and_missing_launcher(cli_env):
    h, svc, _, data = cli_env
    (data / "mode.txt").write_text("malformed")
    job = svc.status()["listingJob"]
    h.wait_status(job, "failed")
    assert h.s.summary(job)["error"]["code"] == "studio-failed"
    (data.parent / "Fake Studio.app/Contents/MacOS/pymss").unlink()
    assert svc.status()["error"]["code"] == "studio-cli-missing"


def test_late_worker_list_does_not_overwrite_cli_cache(cli_env):
    h, svc, _, _ = cli_env
    h.set("studio.mode", "worker")
    old = svc.env().wire()
    first = svc.status()["listingJob"]
    h.set("studio.mode", "cli")
    second = svc.status()["listingJob"]
    assert first != second
    h.wait_status(second, "succeeded")
    h.wait_status(first, "succeeded")
    svc._adopt_models({}, {"env": old, "models": []})
    assert {m["name"] for m in svc.status()["models"]} == {"fake_vocals", "custom"}


def test_windows_cli_path_next_to_studio(tmp_path, monkeypatch):
    app = tmp_path / "Pymss Studio.exe"
    app.touch()
    cli = tmp_path / "pymss.exe"
    cli.touch(mode=0o755)
    monkeypatch.setattr(discovery.sys, "platform", "win32")
    for path in (app, tmp_path):
        assert discovery.discover(str(path), str(tmp_path), "cli").cli == str(cli)
