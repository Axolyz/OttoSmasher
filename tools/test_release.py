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


@pytest.mark.parametrize("lost_reply", [False, True])
def test_monitor(monkeypatch, lost_reply):
    def job(name, result="success", attempt=1, branch="v1"):
        return dict(workflowName=name, headBranch=branch, attempt=attempt, databaseId=99,
                    status="completed", conclusion=result, url="test")

    failed = [job("macOS"), job("Windows", "failure"), job("Windows", branch="main")]
    responses = iter([failed, failed, [job("macOS"), job("Windows", attempt=2)]])
    files = [{"name": f"OttoSmasher-1-{os}.zip{ext}", "size": 2}
             for os in ("windows-x64", "macos-arm64") for ext in ("", ".sha256")]
    draft = dict(isDraft=True, assets=files, body="notes", url="test")
    def query(*cmd):
        if cmd[:2] == ("run", "view"):
            return {"attempt": 2, "status": "queued"}
        return next(responses) if cmd[0] == "run" else draft

    calls = []

    def rerun(*cmd):
        calls.append(cmd)
        if lost_reply:
            raise subprocess.TimeoutExpired("gh", 45)

    monkeypatch.setattr(r, "gh", query)
    monkeypatch.setattr(r, "run", rerun)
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


def test_monitor_reconnect(monkeypatch, capsys):
    now = [0]
    waits = []
    def sleep(seconds):
        waits.append(seconds)
        now[0] += seconds

    monkeypatch.setattr(r.time, "sleep", sleep)
    monkeypatch.setattr(r.time, "monotonic", lambda: now[0])
    jobs = [dict(headBranch="v1", workflowName=name, attempt=1, conclusion="success",
                 status="completed", url="test") for name in r.PLATFORMS]
    files = [{"name": f"OttoSmasher-1-{os}.zip{ext}", "size": 2}
             for os in ("windows-x64", "macos-arm64") for ext in ("", ".sha256")]
    offline = subprocess.CalledProcessError(1, "gh", stderr="error connecting to api.github.com")
    responses = iter([offline] * 6 + [[], jobs, subprocess.TimeoutExpired("gh", 45),
                                     dict(isDraft=True, url="test", assets=files, body="notes")])

    def fake(*cmd):
        if cmd[0] == "run":
            assert cmd[:4] == ("run", "list", "--commit", "sha")
        else:
            assert cmd[:3] == ("release", "view", "v1")
        data = next(responses)
        if isinstance(data, Exception):
            raise data
        return data

    monkeypatch.setattr(r, "gh", fake)
    monkeypatch.setattr(r, "run", lambda *args: pytest.fail("断网不能触发构建"))
    r.monitor("v1", "sha", Namespace(timeout=1, cloud_retries=0, status=False, open=False))
    assert waits == [5, 10, 20, 40, 60, 60, 15, 5]
    assert capsys.readouterr().out.count("已重新连接") == 2


def test_auth_error_stops(monkeypatch):
    def denied(*args):
        raise subprocess.CalledProcessError(1, "gh", stderr="HTTP 401: Bad credentials")
    monkeypatch.setattr(r, "gh", denied)
    with pytest.raises(subprocess.CalledProcessError):
        r.monitor("v1", "sha", Namespace(timeout=1, status=False))


def test_macos_capacity(monkeypatch):
    job = dict(name="package", runner_id=0, steps=[], conclusion="cancelled", id=42)
    notes = [{"message": "The job was not acquired by Runner of type hosted even after multiple attempts"}]
    responses = iter([{"jobs": [job]}, notes, {"jobs": [job]}, [], {"jobs": [job]}])
    query = lambda *args: next(responses)
    assert r.runner_unavailable(query, 99, 2)
    assert not r.runner_unavailable(query, 99, 2)
    job["runner_id"] = 123
    assert not r.runner_unavailable(query, 99, 2)


@pytest.mark.parametrize("existing", [False, True])
def test_release_upload_preserves_notes(tmp_path, monkeypatch, existing):
    tools = Path(__file__).resolve().parent
    gh = tmp_path / "gh"
    gh.write_text("""#!/bin/sh
set -eu
case "$2" in
  view) test -f body || exit 1; echo true ;;
  create) test ! -f body; while [ "$1" != "--notes-file" ]; do shift; done; cp "$2" body ;;
  upload) touch uploaded ;;
  *) exit 1 ;;
esac
""")
    gh.chmod(0o755)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setenv("PATH", f"{tmp_path}:/usr/bin:/bin")
    body = tmp_path / "body"
    if existing:
        body.write_text("人工更新")
    (tmp_path / "RELEASE_NOTES.md").write_text("后到的构建")
    subprocess.run(["sh", tools / "release_upload.sh", "v1", "."], check=True)
    assert (tmp_path / "uploaded").exists()
    assert body.read_text() == ("人工更新" if existing else (tools / "release_notes.md").read_text())
