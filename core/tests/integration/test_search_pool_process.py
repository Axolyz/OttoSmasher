"""检索进程池在真实 Core 的条件下启动：另一个线程正阻塞在读请求通道。

Windows 上同步管道有未完成的读取时，别的进程查询同一个句柄会卡住，所以 Core 要先 detach_stdio；
Core 的单元测试多用内联模式，覆盖不到这里（这个问题曾让 Windows 上的检索永远等不到结果）。
"""

from __future__ import annotations

import os
import subprocess
import sys
from concurrent.futures.process import BrokenProcessPool
from pathlib import Path

import pytest

SCRIPT = r"""
import faulthandler, os, sys, threading, time
from pathlib import Path

from ottosmasher.core import search_worker as sw
from ottosmasher.core.rpc import detach_stdio

if __name__ == "__main__":
    faulthandler.dump_traceback_later(60, exit=True)
    stdin_raw, out = detach_stdio()
    threading.Thread(target=lambda: stdin_raw.read(1), daemon=True).start()
    time.sleep(0.5)
    pool = sw.SearchPool(Path(sys.argv[1]), Path(sys.argv[2]), workers=2)
    slot = pool.acquire()
    res = pool.run(sw.selftest_wait, [(0.1,), (0.1,)], slot)
    out.write(b"ok\n" if res and not any(r["cancelled"] for r in res) else f"bad {res}\n".encode())
    out.flush()
    pool.shutdown()
    os._exit(0)
"""


def test_pool_starts_while_another_thread_reads_stdin(tmp_path: Path):
    from ottosmasher.store.db import connect

    db = tmp_path / "空格 工作区" / "otto.db"
    db.parent.mkdir()
    connect(db).close()
    script = tmp_path / "pool_probe.py"
    script.write_text(SCRIPT, encoding="utf-8")
    p = subprocess.Popen(
        [sys.executable, str(script), str(db), str(tmp_path)],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, encoding="utf-8", errors="replace",
    )
    try:
        # stdin 一直开着（真实 Core 也是）：先等探针跑完，不能用 communicate（它一上来就关 stdin）
        assert p.wait(timeout=120) is not None
        out, err = p.stdout.read(), p.stderr.read()
    finally:
        p.kill()
    assert p.returncode == 0 and out.strip() == "ok", f"rc={p.returncode}\nstdout={out}\nstderr={err}"


def _exit_worker(slot):
    os._exit(3)


def test_next_search_recovers_from_worker_exit(tmp_path):
    from ottosmasher.core import search_worker as sw
    from ottosmasher.store.db import connect

    db = tmp_path / "pool.db"
    connect(db).close()
    pool = sw.SearchPool(db, tmp_path, workers=1)
    try:
        slot = pool.acquire()
        with pytest.raises(BrokenProcessPool):
            pool.run(_exit_worker, [()], slot)
        pool.release(slot)
        slot = pool.acquire()
        result = pool.run(sw.selftest_wait, [(0.01,)], slot)
        assert result and not result[0]["cancelled"]
        pool.release(slot)
    finally:
        pool.shutdown()
