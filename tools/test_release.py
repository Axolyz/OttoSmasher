"""在临时仓库测试发布流程，禁止连接真实 GitHub 和启动构建。"""
import re
import shutil
import subprocess
import sys
from argparse import Namespace
from pathlib import Path

import pytest

import release as r


@pytest.mark.parametrize("part,new", [
    ("1", "1.0.0"), ("minor", "0.4.0"), ("3", "0.3.4"), ("0.9.2", "0.9.2"),
])
def test_version(part, new):
    assert r.target("0.3.3", part) == new


@pytest.mark.parametrize("part", ["0.3.3", "0.1.2", "01.2.3", "a", "-1"])
def test_invalid(part):
    with pytest.raises(SystemExit):
        r.target("0.3.3", part)


def test_local_release(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    repo.mkdir()
    remote = tmp_path / "remote.git"
    for name in r.package_mac.VERSION_FILES:
        dest = repo / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(r.package_mac.ROOT / name, dest)
    monkeypatch.chdir(repo)
    monkeypatch.setattr(r.package_mac, "ROOT", repo)
    git = r.git
    git("init", "-b", "main")
    git("config", "user.name", "Test")
    git("config", "user.email", "test@example.org")
    git("config", "commit.gpgsign", "false")
    git("add", ".")
    git("commit", "-m", "fixture")
    git("init", "--bare", str(remote))
    git("remote", "add", "origin", str(remote))
    git("push", "origin", "main")
    monkeypatch.setattr(r, "git", lambda *args: "https://github.com/Axolyz/OttoSmasher.git"
                        if args[0] == "remote" else git(*args))
    monkeypatch.setattr(r, "gh", lambda *args: {"nameWithOwner": "Axolyz/OttoSmasher"})
    original = r.run
    fail = "tools/npm"

    def fake(*args, **kw):
        if args[0] == fail or args[:2] == ("git", fail):
            raise subprocess.CalledProcessError(1, args)
        if args[0] == "tools/npm":
            return
        assert args[0] == "git"
        return original(*args, **kw)

    monkeypatch.setattr(r, "run", fake)
    monkeypatch.setattr(sys, "argv", ["release", "major", "--no-wait"])
    start = git("rev-parse", "HEAD")
    with pytest.raises(subprocess.CalledProcessError):
        r.main()
    assert git("rev-parse", "HEAD") == start
    fail = "push"
    with pytest.raises(subprocess.CalledProcessError):
        r.main()
    head = git("rev-parse", "HEAD")
    assert head != start
    tag = git("tag")
    for name, pattern in r.package_mac.VERSION_FILES.items():
        assert {m[1] for m in re.findall(pattern, Path(name).read_text(), re.M)} == {tag[1:]}
    fail = ""
    with pytest.raises(SystemExit, match="尚未推送"):
        r.main()
    monkeypatch.setattr(sys, "argv", ["release", "--resume", "--no-wait"])
    r.main()
    r.main()
    assert git("rev-parse", "HEAD") == head
    assert git("ls-remote", "origin", "refs/tags/" + tag).split()[0] == head


def test_monitor(monkeypatch):
    def job(name, result="success", attempt=1, branch="v1"):
        return dict(workflowName=name, headBranch=branch, attempt=attempt, databaseId=99,
                    status="completed", conclusion=result, url="test")

    failed = [job("macOS"), job("Windows", "failure"), job("Windows", branch="main")]
    responses = iter([failed, failed, [job("macOS"), job("Windows", attempt=2)]])
    files = [{"name": f"OttoSmasher-1-{os}.zip{ext}", "size": 2}
             for os in ("windows-x64", "macos-arm64") for ext in ("", ".sha256")]
    draft = dict(isDraft=True, assets=files, body="notes", url="test")
    monkeypatch.setattr(r, "gh", lambda *cmd: next(responses) if cmd[0] == "run" else draft)
    calls = []
    monkeypatch.setattr(r, "run", lambda *cmd: calls.append(cmd))
    monkeypatch.setattr(r.time, "sleep", lambda _: None)
    r.monitor("v1", "sha", Namespace(timeout=1, cloud_retries=1, status=False, open=False, retry_delay=1))
    assert calls == [("gh", "run", "rerun", "99", "--failed")]
    files.pop()
    with pytest.raises(SystemExit, match="缺少产物"):
        r.draft("v1", False, False)


def test_preview(monkeypatch, capsys):
    monkeypatch.chdir(r.package_mac.ROOT)
    monkeypatch.setattr(sys, "argv", ["release", "-i"])
    monkeypatch.setattr("builtins.input", lambda _: "p")
    monkeypatch.setattr(r, "run", lambda *args, **kwargs: pytest.fail("预览不能执行外部命令"))
    r.main()
    output = capsys.readouterr().out
    assert "仅预览" in output and output.count("重试 2") == 2
