import sqlite3

import pytest

from ottosmasher.core.errors import CoreError
from ottosmasher.store.db import Migration, bundled_migrations, connect, current_version, migrate
from ottosmasher.store.workspace import FIXED_DIRS, Workspace, WorkspaceLock


def test_fresh_workspace_has_english_fixed_dirs(ws: Workspace):
    for rel in FIXED_DIRS:
        assert (ws.root / rel).is_dir()
        assert rel.isascii()


def test_ensure_is_idempotent(ws: Workspace):
    ws.ensure()
    ws.ensure()


def test_fresh_migration_no_backup(ws: Workspace):
    conn = connect(ws.db_path)
    rep = migrate(conn, ws.backups)
    assert rep.from_version == 0 and rep.to_version == len(bundled_migrations())
    assert rep.backup is None
    assert current_version(conn) == rep.to_version
    assert conn.execute("PRAGMA journal_mode").fetchone()[0] == "wal"
    # 再迁移一次什么也不做
    assert migrate(conn, ws.backups).backup is None


def test_migration_of_existing_db_writes_consistent_backup(ws: Workspace, db: sqlite3.Connection):
    db.execute("INSERT INTO setting(key, value, version, updated_at) VALUES ('x', '1', 1, 'now')")
    base = bundled_migrations()
    extra = Migration(len(base) + 1, f"{len(base) + 1:04d}_extra.sql", "CREATE TABLE extra_t (a INTEGER)")
    rep = migrate(db, ws.backups, base + [extra])
    assert rep.backup is not None and rep.backup.exists()
    bk = sqlite3.connect(rep.backup)
    assert bk.execute("SELECT value FROM setting WHERE key='x'").fetchone()[0] == "1"
    assert current_version(bk) == len(base)


def test_failed_migration_rolls_back_and_keeps_backup(ws: Workspace, db: sqlite3.Connection):
    base = bundled_migrations()
    bad = Migration(len(base) + 1, f"{len(base) + 1:04d}_bad.sql", "CREATE TABLE ok_t (a INTEGER);\nSELECT * FROM no_such_table")
    with pytest.raises(CoreError) as ei:
        migrate(db, ws.backups, base + [bad])
    assert ei.value.code == "schema-migration-failed"
    assert ei.value.args_["backup"]
    assert current_version(db) == len(base)
    assert db.execute("SELECT name FROM sqlite_master WHERE name='ok_t'").fetchone() is None


def test_schema_too_new_is_refused(ws: Workspace, db: sqlite3.Connection):
    db.execute("INSERT INTO schema_migrations(version, name, applied_at) VALUES (999, 'future', 'now')")
    with pytest.raises(CoreError) as ei:
        migrate(db, ws.backups)
    assert ei.value.code == "schema-too-new"


def test_workspace_lock_is_exclusive(ws: Workspace):
    a = WorkspaceLock(ws)
    a.acquire()
    b = WorkspaceLock(ws)
    with pytest.raises(CoreError) as ei:
        b.acquire()
    assert ei.value.code == "workspace-locked"
    a.release()
    b.acquire()
    b.release()


def test_pronunciation_migration_resets_only_search_tabs(ws: Workspace):
    conn = connect(ws.db_path)
    migrate(conn, ws.backups, bundled_migrations()[:26])
    for kind in ("speech", "pitch"):
        conn.execute("INSERT INTO result_set VALUES (?, ?, 't', '', '{}', '{}', '{}', '{}', '{}', 0)", (kind, kind))
        conn.execute("INSERT INTO result_member VALUES (?,0,'sample',NULL,'{}','[]')", (kind,))
    conn.execute("INSERT INTO saved_filter(id,name,conditions,sort_order,created_at,updated_at) VALUES ('f','name','{}',0,'t','t')")
    for key in ("activeResult", "other"):
        conn.execute("INSERT INTO ui_state VALUES ('main','library',?,'v','t')", (key,))
    report = migrate(conn, ws.backups)
    assert report.backup is not None
    assert not conn.execute("SELECT * FROM result_set").fetchall()
    assert not conn.execute("SELECT * FROM result_member").fetchall()
    assert conn.execute("SELECT name FROM saved_filter WHERE id='f'").fetchone()[0] == "name"
    assert [r[0] for r in conn.execute("SELECT key FROM ui_state")] == ["other"]
    assert not conn.execute("PRAGMA foreign_key_check").fetchall()
    conn.close()


def test_active_sample_migration_keeps_data_and_row_order(ws):
    from conftest import make_asset, make_sample, make_source

    db = connect(ws.db_path)
    migrate(db, ws.backups, bundled_migrations()[:28])
    asset = make_asset(db, make_source(db))
    ids = [make_sample(db, asset, name) for name in ("first", "retired", "last")]
    db.execute("UPDATE sample SET candidate_state=2 WHERE id=?", (ids[1],))
    before = db.execute("SELECT rowid,* FROM sample ORDER BY rowid").fetchall()
    report = migrate(db, ws.backups)
    assert report.backup and report.backup.exists()
    assert before == db.execute("SELECT rowid,* FROM sample ORDER BY rowid").fetchall()
    assert [row[0] for row in db.execute("SELECT id FROM active_sample ORDER BY rowid")] == ids[::2]
    assert db.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert not db.execute("PRAGMA foreign_key_check").fetchall()
    db.close()


def test_core_starts_with_blocked_exports_and_can_retry_in_place(tmp_path):
    from ottosmasher.core.server import Core

    blocked = tmp_path / "Library" / "Exports"
    blocked.parent.mkdir()
    blocked.write_bytes(b"existing")
    core = Core(tmp_path, agent_link=False)
    core.open()
    try:
        request = {"id": 1, "m": "storage.outputFolder", "p": {"area": "exports"}}
        failure = core.dispatch(request)
        assert failure["e"]["code"] == "output-directory"
        assert failure["e"]["args"]["reveal"] == str(blocked)
        assert blocked.read_bytes() == b"existing"
        blocked.rename(blocked.with_suffix(".saved"))
        assert core.dispatch({**request, "id": 2})["r"] == str(blocked)
        assert blocked.is_dir()
    finally:
        core.close()
