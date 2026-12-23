"""Workspace selection and closed-database copies, including media inside the root."""
from contextlib import closing
import json
import os
import sqlite3

import pytest

from ottosmasher.core import agent_link
from ottosmasher.core.errors import CoreError
from ottosmasher.core.sources import path_key
from ottosmasher.store import db
from ottosmasher.store.workspace import Workspace, WorkspaceLock
from ottosmasher.store.workspace_ops import InvalidWorkspace, check_existing, create, main


@pytest.fixture
def original(tmp_path):
    root = tmp_path / "original"
    root.mkdir()
    create(tmp_path / "other", root, copy=False)
    return Workspace(root)


def test_snapshot_rebases_only_internal_paths(original, tmp_path):
    target = Workspace(tmp_path / "副本 2")
    target.root.mkdir()
    external = tmp_path / "original-other" / "keep.wav"
    internal = original.root / "recording.wav"
    internal.write_bytes(b"test")
    with closing(db.connect(original.db_path)) as c:
        for i, path in enumerate([internal, external]):
            c.execute("INSERT INTO source(id,path,path_key,created_at,updated_at) VALUES (?,?,?,?,?)",
                      (str(i), str(path), path_key(path), "d", "d"))
            c.execute("INSERT INTO media_file(id,path,location,created_at) VALUES (?,?,'external','d')", (str(i), str(path)))
        c.execute("INSERT INTO source_root(id,path,created_at) VALUES ('a',?,'d')", (str(original.root),))
        db.backup_to(c, original.backups / "baseline.sqlite3")
    job = original.jobs / "sample"
    job.mkdir()
    (job / "input.json").write_text(json.dumps({"plan": [{"file": str(internal)}]}))
    (original.data / "agent-endpoint.json").write_text("secret")
    (original.data / "Cache" / "cache").write_text("cache")
    (original.root / "AGENTS.md").write_text("local")
    check_existing(original.root)
    create(original.root, target.root, copy=True)
    check_existing(target.root)
    assert not (target.data / "agent-endpoint.json").exists()
    assert not (target.data / "Cache" / "cache").exists()
    assert (target.root / "AGENTS.md").read_text() == "local"
    moved = target.root / internal.name
    rebased_job = json.loads((target.jobs / "sample/input.json").read_text(encoding="utf-8"))
    assert rebased_job["plan"][0]["file"] == str(moved)
    moved.write_bytes(b"other")
    assert internal.read_bytes() == b"test"
    for file in [target.db_path, target.backups / "baseline.sqlite3"]:
        with closing(db.connect(file, readonly=True)) as c:
            assert list(c.execute("select path_key from source where id='0'"))[0][0] == path_key(moved)
            assert [r[0] for r in c.execute("select path from media_file order by id")] == [str(moved), str(external)]
            assert c.execute("select path from source_root").fetchone()[0] == str(target.root)
            assert not c.execute("pragma foreign_key_check").fetchall()
    with closing(db.connect(original.db_path, readonly=True)) as c:
        assert c.execute("select path from source where id='0'").fetchone()[0] == str(internal)


def test_copy_cannot_overwrite_or_recurse(original, tmp_path):
    with pytest.raises(InvalidWorkspace, match="nested"):
        create(original.root, original.library, copy=True)
    other = tmp_path / "other"
    other.mkdir()
    (other / "keep").write_text("keep")
    with pytest.raises(InvalidWorkspace, match="occupied"):
        create(original.root, other, copy=True)
    assert (other / "keep").read_text() == "keep"
    with pytest.raises(InvalidWorkspace, match="invalid"):
        check_existing(other)
    assert not (other / "Data").exists()


def test_locked_workspace_and_failure_cleanup(original, tmp_path, monkeypatch):
    target = tmp_path / "target"
    target.mkdir()
    lock = WorkspaceLock(original)
    lock.acquire()
    try:
        with pytest.raises(CoreError, match="workspace-locked"):
            check_existing(original.root)
        with pytest.raises(CoreError, match="workspace-locked"):
            create(original.root, target, copy=True)
    finally:
        lock.release()
    def fail(*args):
        raise OSError("disk full")
    monkeypatch.setattr(db, "backup_to", fail)
    with pytest.raises(OSError, match="disk full"):
        create(original.root, target, copy=True)
    assert list(target.iterdir()) == []
    check_existing(original.root)


def test_invalid_or_newer_database(original):
    with closing(sqlite3.connect(original.db_path)) as conn:
        conn.execute("UPDATE schema_migrations SET version=99999 WHERE version=1")
        conn.commit()
    with pytest.raises(InvalidWorkspace, match="newer"):
        check_existing(original.root)
    original.db_path.write_bytes(b"not a database")
    with pytest.raises(InvalidWorkspace, match="invalid"):
        check_existing(original.root)


def test_copied_endpoint_is_not_a_connection_to_the_parent(original, tmp_path):
    path = original.data / "agent-endpoint.json"
    path.write_text(json.dumps({"pid": os.getpid(), "workspace": str(tmp_path / "unrelated")}))
    assert agent_link.read_endpoint(original.data) is None


def test_first_workspace(tmp_path, original):
    default = tmp_path / "Documents" / "OttoSmasher Workspace"
    main("first", str(default), str(default))
    assert list(default.iterdir()) == []
    custom = tmp_path / "custom"
    custom.mkdir()
    main("first", str(default), str(custom))
    (custom / "keep").write_text("original")
    with pytest.raises(InvalidWorkspace, match="occupied"):
        main("first", str(default), str(custom))
    assert (custom / "keep").read_text() == "original"
    nested = original.root / "nested"
    with pytest.raises(InvalidWorkspace, match="nested"):
        main("first", str(default), str(nested))
    assert not nested.exists()
    main("open", str(default), str(original.root))


def test_first_source_before_creation(tmp_path):
    source = tmp_path / "sources"
    source.mkdir()
    child = source / "workspace"
    for target in (source, child, tmp_path):
        with pytest.raises(InvalidWorkspace, match="sourceOverlap"):
            main("first", str(child), str(target), str(source))
    assert not child.exists()
    target = tmp_path / "workspace"
    with pytest.raises(InvalidWorkspace, match="missingSource"):
        main("first", str(target), str(target), str(child))
    assert not target.exists()
    main("first", str(target), str(target), str(source))
    assert list(target.iterdir()) == []
