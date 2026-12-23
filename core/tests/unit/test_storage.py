"""Storage protection and selected cleanup."""
from __future__ import annotations

import json
import os
import time

import pytest

from ottosmasher.store import removal
from ottosmasher.core.errors import CoreError
from ottosmasher.core.storage import StorageService


class Jobs:
    pass


def make(p, size=10, age=0.0):
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(b"x" * size)
    t = time.time() - age
    os.utime(p, (t, t))
    return p


def test_manual_clean_and_protection(db, ws, tmp_path):
    svc = StorageService(db, ws, Jobs())
    old = make(ws.data / "Cache" / "Peaks" / ("a"*24 + ".npz"), 100, age=3600)
    recent = make(ws.data / "Cache" / "Thumbs" / "bb" / ("b"*40 + ".jpg"), 50, age=60)
    stale_tmp = make(ws.staging / ("d"*32 + ".wav"), 20, age=7200)
    personal = make(ws.staging / "my-recording.wav", age=7200)
    keep_f0 = make(ws.data / "Measurements" / "f0" / "a" / "0.npy", 30, age=99999)
    keep_lib = make(ws.library / "Tracks" / "s [abcd1234]" / "Separation" / "v.mp3", 30, age=99999)
    outside = make(tmp_path / "outside.txt", 5, age=99999)
    (ws.data / "Cache" / "link").symlink_to(tmp_path)  # 指向外面的目录：不跟随
    rep = {c["key"]: c for c in svc.report()["categories"]}
    assert rep["cache"]["recent"] == 1 and rep["cache"]["cleanable"] == 120 and rep["measurements"]["cleanable"] == 0
    out = svc.clean(permanent=True)
    assert out["files"] == 2 and out["bytes"] == 120
    assert not old.exists() and not stale_tmp.exists() and recent.exists()
    assert personal.exists() and keep_f0.exists() and keep_lib.exists() and outside.exists()
    # 有任务排队 / 运行时拒绝
    db.execute("INSERT INTO job(id, kind, channel, status, params, device, created_at) VALUES ('j', 'x', 'light', 'running', '{}', '{}', '2026-01-01')")
    with pytest.raises(CoreError) as ei:
        svc.clean(permanent=True)
    assert ei.value.code == "storage-busy"


def test_idle_cleanup_removed(db, ws):
    from ottosmasher.core import settings
    assert "storage.idle_cleanup" not in settings.values(db)
    assert not hasattr(StorageService, "tick")


def test_successful_separation_leftovers_are_cleanable_but_evidence_is_not(db, ws, tmp_path):
    svc = StorageService(db, ws, Jobs())
    for jid, kind, status in [('ok', 'separate', 'succeeded'), ('bad', 'separate', 'failed'),
                              ('cancel', 'separate', 'cancelled'), ('other', 'speech.analyze', 'succeeded')]:
        db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at) VALUES (?,?,'model',?,'{}','{}','2026-01-01')",
                   (jid, kind, status))
    gone = [make(ws.jobs / 'ok' / name, 100, age=3600) for name in ('input/input-0.wav', 'out/audio.wav', 'tracks/000-00.mp3')]
    keep = [make(ws.jobs / jid / 'input' / 'input.wav', 100, age=3600) for jid in ('bad', 'cancel', 'other')]
    keep += [make(ws.jobs / 'ok' / name, 10, age=3600) for name in ('log.txt', 'studio.log', 'input.json', 'result.json')]
    keep.append(make(ws.jobs / 'ok' / 'out' / 'recent.wav', 10, age=60))
    outside = make(tmp_path / 'outside' / 'audio.wav', 100, age=3600)
    (ws.jobs / 'ok' / 'out' / 'linked').symlink_to(outside.parent)
    (ws.jobs / 'ok' / 'out' / 'link.wav').symlink_to(outside)
    rep = {r['key']: r for r in svc.report()['categories']}
    assert rep['jobs']['cleanable'] == 300 and rep['jobs']['recent'] == 1
    assert rep['cache']['cleanable'] == 0
    result = svc.clean(permanent=True)
    assert result['bytes'] == 300
    assert all(not p.exists() for p in gone)
    assert all(p.exists() for p in keep) and outside.exists()


def test_private_cleanup_refuses_job_or_directory_symlinks(tmp_path):
    from ottosmasher.jobs.artifacts import cleanup_intermediates
    jobs = tmp_path / 'jobs'
    outside = make(tmp_path / 'outside' / 'input' / 'audio.wav')
    jobs.mkdir()
    (jobs / 'linked').symlink_to(outside.parent.parent)
    (jobs / 'real').mkdir()
    (jobs / 'real' / 'input').symlink_to(outside.parent)
    for jid in ('linked', '../outside', 'real'):
        cleanup_intermediates(jobs, jid, 'separate', tmp_path / 'f0', ())
    assert outside.exists()


def test_only_identical_adopted_f0_and_private_cache_are_cleaned(db, ws):
    svc = StorageService(db, ws, Jobs())
    plan = json.dumps({"plan": [{"asset": "asset", "identity": "original", "chunks": [0, 1, 2, 3]}]})
    db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at) VALUES ('done','f0.measure','model','succeeded',?,'{}','2026-01-01')", (plan,))
    job = ws.jobs / "done"
    formal = ws.f0 / "asset" / "original"
    make(formal / "0.npy", age=3600)
    make(formal / "1.npy", age=3600).write_bytes(b"y" * 10)
    make(formal / "3.npy", age=3600)
    (formal / "manifest.json").write_text('{"chunks":{"0":{},"1":{},"2":{},"3":{}}}')
    copies = [make(job / "f0" / "asset" / f"{i}.npy", age=60 if i == 3 else 3600) for i in range(4)]
    cache = make(job / "cache" / "FrameIndex" / ("f"*24 + ".npz"), age=3600)
    result = svc.clean(permanent=True)
    assert result == {"files": 2, "bytes": 20, "rows": 0}
    assert not copies[0].exists() and not cache.exists()
    assert all(p.exists() for p in copies[1:])
    assert (formal / "0.npy").read_bytes() == b"x" * 10


def test_clean_old_job_history_keeps_retry_ancestors_and_recovers_file_removal(db, ws, monkeypatch):
    svc = StorageService(db, ws, Jobs())
    for jid, ts, retry in [
        ("origin", "2000-01-01", None), ("retry", "2000-01-01", "origin"), ("recent", "2099-01-01", "retry"),
        ("gone", "2000-01-01", None), ("gone_retry", "2000-01-01", "gone"),
    ]:
        db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at,retry_of) VALUES (?, 'speech.align','model','failed','{}','{}',?,?)", (jid, ts, retry))
        db.execute("INSERT INTO job_item(job_id,idx,target,status) VALUES (?,0,'x','failed')", (jid,))
        make(ws.jobs / jid / "log.txt")
    ids = {e["name"]: e["id"] for e in svc.review("jobs")}
    with pytest.raises(CoreError, match="storage-dependency"):
        svc.clean_entries("jobs", [ids["origin"]])
    with pytest.raises(CoreError, match="storage-dependency"):
        svc.clean_entries("jobs", [ids["origin"], ids["retry"]])
    chosen = [ids["gone"], ids["gone_retry"]]
    with pytest.raises(CoreError, match="storage-busy"):
        db.execute("UPDATE job SET status='running' WHERE id='recent'")
        svc.clean_entries("jobs", chosen)
    db.execute("UPDATE job SET status='failed' WHERE id='recent'")
    def unavailable(path):
        if path.parent.name == 'gone_retry':
            raise PermissionError("test file lock")
        path.unlink()
    monkeypatch.setattr(removal, "trash", unavailable)
    with pytest.raises(CoreError, match="storage-remove"):
        svc.clean_entries("jobs", chosen)
    assert db.execute("SELECT COUNT(*) FROM job").fetchone()[0] == 5
    assert all((ws.jobs / jid / "log.txt").exists() for jid in ids)
    chosen = [e["id"] for e in svc.review("jobs") if e["name"].startswith("gone")]
    assert svc.clean_entries("jobs", chosen, True) == {"files": 2, "bytes": 20, "rows": 2}
    assert {r[0] for r in db.execute("SELECT job_id FROM job_item")} == {"origin", "retry", "recent"}
    recent = next(e for e in svc.review("jobs") if e["name"] == "recent")
    assert svc.clean_entries("jobs", [recent["id"]], True)["rows"] == 1


def test_old_alignment_results_are_packed_and_can_still_be_paged(db, ws):
    from ottosmasher.jobs.artifacts import RESULTS_ARCHIVE, alignment_items

    svc = StorageService(db, ws, Jobs())
    db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at) VALUES ('align','speech.align','model','succeeded','{}','{}','2026-01-01')")
    job = ws.jobs / "align"
    for i in (0, 31, 32, 65):
        make(job / "items" / f"{i}.json", 400, age=3600)
    assert alignment_items(job, [31, 32, 33]) == {31: b"x" * 400, 32: b"x" * 400}
    result = svc.clean(permanent=True)
    assert result["files"] == 4 and result["bytes"] > 0
    assert (job / RESULTS_ARCHIVE).is_file() and not list((job / "items").iterdir())
    assert alignment_items(job, [31, 32, 33]) == {31: b"x" * 400, 32: b"x" * 400}
    assert svc.clean(permanent=True) == {"files": 0, "bytes": 0, "rows": 0}


def test_unscoped_backup_cleanup_never_deletes(db, ws):
    paths = [make(ws.backups / name) for name in (
        "my.sqlite3", "nested/test.txt", "library-v18-20261115T131005448Z.sqlite3",
        "my.sqlite3-wal", "my.sqlite3-shm")]
    svc = StorageService(db, ws, Jobs())
    with pytest.raises(CoreError, match="storage-selection"):
        svc.clean_backups()
    assert all(p.exists() for p in paths)


def test_protected_backup_identity_and_latest(db, ws, monkeypatch):
    from ottosmasher.store import db as database, backups
    svc = StorageService(db, ws, Jobs())
    older = ws.backups / "library-v18-20261201T000000000Z.sqlite3"
    c = database.connect(older)
    database.migrate(c, ws.backups, database.bundled_migrations()[:18])
    c.close()
    new = ws.backups / "library-v18-20261202T000000000Z.sqlite3.zip"
    backups.archive(older, new)
    os.utime(older)
    manual = make(ws.backups / "custom.sqlite3")
    make(ws.backups / "custom.sqlite3-wal")
    make(ws.backups / "nested" / older.name)
    (ws.backups / "linked").symlink_to(manual)
    rows = {r["name"]: r for r in svc.review("backups")}
    assert rows[new.name]["reason"] == "latest"
    assert [k for k, v in rows.items() if v["reason"] == "eligible"] == [older.name]
    for key in (new.name, manual.name, "custom.sqlite3-wal", "nested", "linked"):
        with pytest.raises(CoreError):
            svc.clean_backups([rows[key]["id"]], True)
    old_id = rows[older.name]["id"]
    os.utime(older)
    with pytest.raises(CoreError):
        svc.clean_backups([old_id], True)
    old_id = next(e["id"] for e in svc.review("backups") if e["name"] == older.name)
    trashed = []
    monkeypatch.setattr(removal, "trash", lambda p: trashed.append(p.rename(ws.root / p.name)))
    assert svc.clean_backups([old_id])["files"] == 1
    assert trashed and new.exists() and manual.exists() and not older.exists()


def test_intermediate_only(db, ws):
    svc = StorageService(db, ws, Jobs())
    db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at) VALUES ('j','separate','model','interrupted','{}','{}','t')")
    wav = make(ws.jobs / 'j/input/input-0.wav')
    log = make(ws.jobs / 'j/log.txt')
    item, = svc.review("jobs")
    assert item["intermediate"] == 10
    svc.clean_entries("jobs", [item["id"]], permanent=True, intermediate=True)
    assert not wav.exists() and log.exists() and len(svc.review("jobs")) == 1


def test_residual_rechecks_references_and_shape(db, ws):
    import numpy as np
    svc = StorageService(db, ws, Jobs())
    asset, ident = "a"*32, "b"*16
    folder = ws.f0 / asset / ident
    folder.mkdir(parents=True)
    (folder / "manifest.json").write_text(json.dumps({"identity": ident, "chunks": {"0": {"frames": 25}}}))
    np.save(folder / "0.npy", np.zeros((25, 3), dtype=np.float32))
    row, = svc.review("residuals")
    assert row["reason"] == "eligible"
    unknown = make(folder / "my-notes.txt")
    with pytest.raises(CoreError):
        svc.clean_entries("residuals", [row["id"]], True)
    unknown.unlink()
    db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at) VALUES ('j','separate','model','failed',?,'{}','t')", (json.dumps({"asset":asset}),))
    assert svc.review("residuals")[0]["reason"] == "referenced"
    with pytest.raises(CoreError):
        svc.clean_entries("residuals", [row["id"]], True)
    db.execute("DELETE FROM job")
    assert svc.clean_entries("residuals", [row["id"]], True)["files"] == 2
    assert not folder.exists()


def test_compact_keeps_current_connection(db, ws):
    svc = StorageService(db, ws, Jobs())
    db.execute("INSERT INTO setting(key,value,version,updated_at) VALUES('k','1',1,'t')")
    assert svc.compact()["total"] > 0
    assert db.execute("SELECT value FROM setting WHERE key='k'").fetchone()[0] == '1'


def test_interrupted_removal_restores_without_replaying(db, ws):
    key = "a" * 32
    file = make(ws.library / "Tracks" / "take.wav")
    guard = ws.data / (".remove-" + key)
    link = guard / file.relative_to(ws.root)
    link.parent.mkdir(parents=True)
    db.execute("INSERT INTO removal_guard VALUES (?,?)", (key, str(ws.root)))
    os.link(file, link)
    file.unlink()
    removal.recover(db, ws.root)
    assert file.read_bytes() == b"x" * 10
    assert not guard.exists() and not db.execute("SELECT * FROM removal_guard").fetchall()
    removal.recover(db, ws.root)
    assert file.exists()


def test_unrecognized_and_registered_files_are_protected(db, ws):
    svc = StorageService(db, ws, Jobs())
    db.execute("INSERT INTO job(id,kind,channel,status,params,device,created_at) VALUES ('j','separate','model','succeeded','{}','{}','t')")
    personal = make(ws.jobs / "j" / "notes.txt", age=7200)
    audio = make(ws.jobs / "j" / "input" / "input-0.wav", age=7200)
    unknown, = svc.review("jobs")
    assert unknown["reason"] == "unknown"
    with pytest.raises(CoreError, match="storage-selection"):
        svc.clean_entries("jobs", [unknown["id"]], True)
    db.execute("INSERT INTO media_file(id,path,location,created_at) VALUES ('m',?,'external','t')", (str(audio),))
    row, = svc.review("jobs")
    assert row["reason"] == "referenced" and row["intermediateFiles"] == 0
    assert svc.clean(permanent=True)["files"] == 0
    assert personal.exists() and audio.exists()


def test_low_space_does_not_begin_upgrade(ws, monkeypatch):
    from types import SimpleNamespace
    from ottosmasher.store import db, upgrade
    c = db.connect(ws.db_path)
    db.migrate(c, ws.backups, db.bundled_migrations()[:18])
    c.close()
    monkeypatch.setattr(upgrade.shutil, "disk_usage", lambda _: SimpleNamespace(free=1))
    with pytest.raises(CoreError, match="upgrade-space"):
        upgrade.open_library(ws)
    assert not list(ws.backups.iterdir())
    c = db.connect(ws.db_path)
    assert db.current_version(c) == 18
    c.close()


def test_uncertain_backup_order_stops_removal(db, ws):
    from ottosmasher.store import db as database
    svc = StorageService(db, ws, Jobs())
    first, second, bad = [ws.backups / f"library-v18-2026120{i}T000000000Z.sqlite3" for i in range(1, 4)]
    for path in (first, second):
        c = database.connect(path)
        database.migrate(c, ws.backups, database.bundled_migrations()[:18])
        c.close()
    selected = next(r["id"] for r in svc.review("backups") if r["reason"] == "eligible")
    for path in (bad, second.with_name(second.name + "-wal"), ws.data / ".upgrade-stopped" / "library.sqlite3"):
        make(path)
        assert all(r["reason"] != "eligible" for r in svc.review("backups"))
        with pytest.raises(CoreError, match="storage-selection"):
            svc.clean_backups([selected], True)
        assert first.exists() and second.exists() and path.exists()
        path.unlink()
    unknown = make(ws.jobs / "old-job" / "input.json")
    row, = svc.review("residuals")
    assert row["reason"] == "unknown" and unknown.exists()
