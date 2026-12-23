"""OttoSmasher 发布助手。Git 标签触发现有工作流，只验收草稿。"""
import argparse
import json
import re
import subprocess
import sys
import time
import webbrowser
from pathlib import Path

import package_mac

verbose = False
PLATFORMS = ("macOS", "Windows")


def run(*cmd, capture=False):
    if verbose:
        print("+", *cmd)
    result = subprocess.run(cmd, check=True, text=True, stdout=subprocess.PIPE if capture else None,
                            stderr=subprocess.PIPE if cmd[0] == "gh" else None,
                            timeout=45 if cmd[0] == "gh" else None)
    return result.stdout.strip() if capture else None


def git(*args):
    return run("git", *args, capture=True)


def gh(*args):
    return json.loads(run("gh", *args, capture=True))


def require(ok, message):
    if not ok:
        raise SystemExit(message)


def target(old, part):
    nums = list(map(int, old.split(".")))
    if part in ("1", "2", "3", "major", "minor", "patch"):
        i = ("1", "2", "3", "major", "minor", "patch").index(part) % 3
        nums[i] += 1
        nums[i + 1:] = [0] * (2 - i)
        return ".".join(map(str, nums))
    require(re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", part), "版本格式应为 x.y.z")
    require(list(map(int, part.split("."))) > nums, "新版本必须大于当前版本")
    return part


def number(s):
    if not s.isdecimal():
        raise argparse.ArgumentTypeError("请输入非负整数")
    return int(s)


def options():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("part", nargs="?", help="patch/3（默认）、minor/2、major/1")
    p.add_argument("--version", help="指定 x.y.z")
    p.add_argument("-i", "--interactive", action="store_true", help="交互选择版本与重试策略")
    mode = p.add_mutually_exclusive_group()
    mode.add_argument("--resume", action="store_true", help="继续当前版本，不再升版")
    mode.add_argument("--status", action="store_true", help="只查询当前版本")
    mode.add_argument("--dry-run", action="store_true", help="只预览")
    retry = p.add_mutually_exclusive_group()
    retry.add_argument("--retries", type=number, default=2, help="额外重试次数，默认 2")
    retry.add_argument("--no-retry", action="store_true")
    retry.add_argument("--retry-until-pass", action="store_true", help="持续重试，云端仍受超时限制")
    p.add_argument("--local-retries", type=number)
    p.add_argument("--cloud-retries", type=number)
    p.add_argument("--retry-delay", type=number, default=15, help="云端重试前等待（秒）")
    p.add_argument("--timeout", type=number, default=180, help="云端等待分钟数，0 不限")
    p.add_argument("--no-wait", action="store_true", help="推送后退出")
    p.add_argument("--open", action="store_true", help="验收后打开草稿")
    p.add_argument("--commit", help="测试前全量提交，传入提交说明")
    p.add_argument("--verbose", action="store_true", help="显示执行的命令")
    a = p.parse_args()
    global verbose
    verbose = a.verbose
    if a.interactive:
        require(len(sys.argv) == 2, "交互模式单独使用")
        old = json.loads(Path("package.json").read_text())["version"]
        print(f"OttoSmasher {old}  ·  仅发布草稿")
        for i, label in enumerate(("主版本", "次版本", "修订版"), 1):
            print(f"{i}  {label} → {target(old, str(i))}")
        choice = input("v 指定版本  p 预览修订版  r 继续  s 状态  回车退出\n> ").strip()
        if not choice:
            sys.exit()
        if choice == "p":
            a.dry_run = True
            a.local_retries = a.cloud_retries = a.retries
            return a
        require(choice in ("1", "2", "3", "v", "r", "s"), "无效选择")
        a.status, a.resume = choice == "s", choice == "r"
        if a.status:
            return a
        if not a.resume:
            a.part = input("新版本 x.y.z > ").strip() if choice == "v" else choice
            require(a.part, "未指定版本")
            if git("status", "--porcelain"):
                print(git("status", "--short"))
                a.commit = input("全量提交说明（留空取消）> ").strip()
                require(a.commit, "已取消")
            a.local_retries = number(input("本地失败用例重试次数 [2] > ") or "2")
        a.no_wait = input("等待云端完成？[Y/n] ").lower() == "n"
        if not a.no_wait:
            a.cloud_retries = number(input("每个平台失败重试次数 [2] > ") or "2")
            a.open = input("完成后打开草稿？[y/N] ").lower() == "y"
    if (a.version and a.part) or ((a.status or a.resume) and (a.version or a.part or a.commit)):
        p.error("版本选择、继续和查询不能混用")
    if a.no_wait and a.open:
        p.error("--no-wait 不能和 --open 同用")
    for key in ("local_retries", "cloud_retries"):
        if a.no_retry:
            setattr(a, key, 0)
        elif a.retry_until_pass:
            setattr(a, key, None)
        elif getattr(a, key) is None:
            setattr(a, key, a.retries)
    return a


def transient(error):
    if isinstance(error, subprocess.TimeoutExpired):
        return True
    return bool(re.search(
        r"error connecting to|dial tcp|no such host|network is (?:down|unreachable)|no route to host|"
        r"connection (?:reset|refused|aborted)|timed? ?out|timeout|temporary failure|"
        r"unexpected EOF|: EOF|HTTP 50[0234]|could not resolve host|broken pipe|context deadline exceeded",
        error.stderr or "", re.I))


def draft(tag, status, launch, query=None):
    if status:
        entries = gh("release", "list", "--limit", "100", "--json", "tagName")
        data = next((r for r in entries if r["tagName"] == tag), None)
        if not data:
            print("最近 100 个 Release 中尚未找到", tag)
            return
    data = (query or gh)("release", "view", tag, "--json", "url,isDraft,assets,body")
    print("草稿" if data["isDraft"] else "已正式发布", data["url"])
    if not status:
        require(data["isDraft"], "拒绝操作已发布版本")
        files = {x["name"] for x in data["assets"] if x["size"] > 0}
        expected = {f"OttoSmasher-{tag[1:]}-{os}.zip{ext}"
                    for os in ("macos-arm64", "windows-x64") for ext in ("", ".sha256")}
        require(expected <= files, f"缺少产物 {expected - files}")
        require(data["body"] and data["body"].strip() not in ("", "发布说明待补"), "缺少发布说明")
        template = Path(__file__).with_name("release_notes.md").read_text(encoding="utf-8")
        if data["body"].strip() == template.strip():
            print("双平台文件齐全，发布前请在下载说明上方补充本版更新。")
        else:
            print("双平台文件齐全，发布前请审核草稿。")
    if launch:
        webbrowser.open(data["url"])


def runner_unavailable(query, run_id, attempt):
    base = "repos/{owner}/{repo}"
    jobs = query("api", f"{base}/actions/runs/{run_id}/attempts/{attempt}/jobs")
    for job in jobs["jobs"]:
        if job["name"] == "package" and job["runner_id"] == 0 and not job["steps"]:
            notes = query("api", f"{base}/check-runs/{job['id']}/annotations")
            return any("The job was not acquired by Runner of type hosted" in n["message"] for n in notes)
    return False


def monitor(tag, sha, a):
    deadline = time.monotonic() + a.timeout * 60
    def query(*args):
        nonlocal deadline
        delay = 5
        offline = None
        while True:
            started = time.monotonic()
            try:
                data = gh(*args)
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
                if a.status or not transient(error):
                    raise
                if offline is None:
                    offline = started
                    print("暂时无法连接 GitHub，等待网络恢复。按 Ctrl+C 可停止等待。")
                time.sleep(delay)
                delay = min(60, delay * 2)
                continue
            if offline is not None:
                deadline += time.monotonic() - offline
                print(f"已重新连接 GitHub，继续同步 {tag}")
            return data

    pending = {}
    retries = dict.fromkeys(PLATFORMS, 0)
    previous = None
    while True:
        require(not a.timeout or time.monotonic() < deadline, "等待超时，可用 --resume 继续")
        runs = query("run", "list", "--commit", sha, "--event", "push", "--limit", "100",
                  "--json", "headBranch,workflowName,databaseId,attempt,status,conclusion,url")
        current = {}
        for r in runs:
            if r["headBranch"] == tag:
                current.setdefault(r["workflowName"], r)
        lines = []
        passed = 0
        for name in PLATFORMS:
            r = current.get(name)
            if not r:
                lines.append(f"{name} 等待触发")
                continue
            result = r["conclusion"] or r["status"]
            lines.append(f"{name} 第 {r['attempt']} 次 {result} {r['url']}")
            if a.status or r["status"] != "completed" or r["attempt"] <= pending.get(name, 0):
                continue
            if result == "success":
                passed += 1
                continue
            if name == "macOS" and result == "failure" and runner_unavailable(query, r["databaseId"], r["attempt"]):
                require(r["attempt"] < 21, "macOS 已达云端构建机重试上限")
                pending[name] = r["attempt"]
                print("macOS 未分配到构建机，由 GitHub 云端重排，可关闭终端")
                continue
            print(lines[-1])
            require(result in ("failure", "timed_out"), "工作流已取消或跳过，请检查 GitHub")
            require(a.cloud_retries is None or retries[name] < a.cloud_retries, "重试次数已用完")
            if a.retry_delay:
                time.sleep(a.retry_delay)
                require(not a.timeout or time.monotonic() < deadline, "等待超时，可用 --resume 继续")
            retries[name] += 1
            print(f"{name} 重跑失败任务，第 {retries[name]} 次重试")
            try:
                run("gh", "run", "rerun", str(r["databaseId"]), "--failed")
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
                if not transient(error):
                    raise
                # 请求可能已被 GitHub 接收。先查询原任务，避免重复发送。
                print("重跑请求未收到确认，正在核对云端记录")
                remote = query("run", "view", str(r["databaseId"]), "--json", "attempt,status")
                if remote["attempt"] == r["attempt"] and remote["status"] == "completed":
                    print("尚未看到新尝试，稍后重新检查")
                    retries[name] -= 1
                    continue
            pending[name] = r["attempt"]
        if lines != previous:
            print(*lines, sep="\n")
            previous = lines
        if passed == len(PLATFORMS) or a.status:
            return draft(tag, a.status, a.open, query)
        time.sleep(15)


def clean(head):
    require(git("branch", "--show-current") == "main" and git("rev-parse", "HEAD") == head,
            "分支或提交已变化，停止发布")
    require(not git("status", "--porcelain"), "请先提交工作区改动")


def main():
    a = options()
    old = json.loads(Path("package.json").read_text())["version"]
    if a.status:
        tag = "v" + old
        ref = "refs/tags/" + tag
        remote = git("ls-remote", "--refs", "origin", ref)
        if not remote:
            sys.exit(f"{tag} 尚未推送")
        return monitor(tag, remote.split()[0], a)
    version = old if a.resume else target(old, a.version or a.part or "patch")
    tag = "v" + version
    ref = "refs/tags/" + tag
    print(f"{'继续' if a.resume else '准备'} {old} → {tag}，只生成草稿")
    if not a.resume:
        print(f"本地全量 e2e，失败用例重试 {a.local_retries if a.local_retries is not None else '不限'}")
    print("推送 main 和 " + tag, "推送后退出" if a.no_wait else
          f"云端每平台重试 {a.cloud_retries if a.cloud_retries is not None else '不限'}")
    if a.commit:
        require(a.commit.strip(), "提交说明不能为空")
        print("全量提交", a.commit, git("status", "--short"), sep="\n")
    if a.dry_run:
        print("仅预览，未运行测试或推送")
        return
    if a.interactive:
        require(input("确认执行？[y/N] ").lower() == "y", "已取消")
    require(git("branch", "--show-current") == "main", "请在 main 上发布")
    head = git("rev-parse", "HEAD")
    origin = git("remote", "get-url", "--push", "--all", "origin")
    require(re.fullmatch(r"(?:https://github.com/|git@github.com:|ssh://git@github.com/)axolyz/ottosmasher(?:\.git)?",
                         origin.lower()), "请核对 origin 的推送地址")
    require(gh("repo", "view", "--json", "nameWithOwner")["nameWithOwner"].lower()
            == "axolyz/ottosmasher", "请检查 gh 默认仓库")
    run("git", "fetch", "--no-tags", "origin", "main")
    remote = git("ls-remote", "--refs", "origin", ref)
    if a.resume:
        clean(head)
        require(git("rev-parse", ref) == head, "当前版本标签必须指向 HEAD")
        if remote:
            require(remote.split()[0] == head, "远端标签指向其他提交")
            if a.no_wait:
                return
            return monitor(tag, head, a)
    else:
        require(not remote and not git("tag", "--list", tag), "标签已存在，请检查 --resume")
    upstream = git("rev-parse", "FETCH_HEAD")
    require(git("merge-base", upstream, head) == upstream, "远端 main 有新提交，请先同步")
    if not a.resume and git("tag", "--points-at", head, "--list", "v" + old):
        require(git("ls-remote", "--refs", "origin", "refs/tags/v" + old),
                "当前标签尚未推送，请使用 --resume")
    if not a.resume:
        if a.commit:
            run("git", "add", "-A")
            run("git", "diff", "--cached", "--check")
            run("git", "commit", "-m", a.commit)
            head = git("rev-parse", "HEAD")
        clean(head)
        run("tools/npm", "run", "build")
        while True:
            try:
                run("tools/npm", "exec", "--", "playwright", "test", f"--retries={a.local_retries or 0}")
                break
            except subprocess.CalledProcessError:
                if a.local_retries is not None:
                    raise
                print("本地测试失败，稍后重跑全量")
                time.sleep(a.retry_delay)
                clean(head)
        clean(head)
        package_mac.bump_version(target=version)
        head = git("rev-parse", "HEAD")
    clean(head)
    require(git("rev-parse", ref) == head, "本地标签与提交不符")
    print("如推送或等待中断，运行 tools/release --resume")
    run("git", "push", "--atomic", "--no-follow-tags", "origin", f"{head}:refs/heads/main", ref)
    if not a.no_wait:
        monitor(tag, head, a)


if __name__ == "__main__":
    try:
        main()
    except subprocess.TimeoutExpired:
        sys.exit("GitHub 请求超时，请检查网络")
    except subprocess.CalledProcessError as e:
        sys.exit(e.stderr or str(e))
    except (KeyboardInterrupt, EOFError):
        sys.exit("已停止本地操作，已触发的云端任务会继续运行")
    except argparse.ArgumentTypeError as e:
        sys.exit(str(e))
