"""克隆提示必须能从仓库根目录启动指定的开发副本。"""

import shlex
import sqlite3
import sys

import clone_workspace


def test_clone_prints_start_and_status_for_the_copy(tmp_path, monkeypatch, capsys):
    source = tmp_path / "source"
    dest = tmp_path / "copy 'a' $HOME"
    (source / "Data").mkdir(parents=True)
    sqlite3.connect(source / "Data/library.sqlite3").close()
    monkeypatch.setattr(sys, "argv", ["clone-workspace", "--from", str(source), "--to", str(dest)])
    assert clone_workspace.main() == 0
    commands = [shlex.split(line) for line in capsys.readouterr().out.splitlines() if line.strip().startswith("OTTO_WORKSPACE=")]
    workspace = f"OTTO_WORKSPACE={dest.resolve()}"
    assert commands == [[workspace, "OTTO_DEV=1", "tools/npm", "start"], [workspace, "tools/otto", "status"]]
