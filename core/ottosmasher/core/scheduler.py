"""任务调度（ARCHITECTURE §11，规格 13 §13.1，16 R19）。

- 两条通道各自限流：模型（默认 1）、轻量（默认 2），并发数在启动下一个任务时读当前设置。
- 先持久化再执行：提交时写入“排队”行（冻结业务参数与设备设置），之后才可能启动进程。
- 排队任务不占进程；取消排队任务直接改为“已取消”。
- 取消运行中的任务 = 结束它的整棵进程树；结果不登记。
- 重试 = 相同业务参数的新任务（新 ID），设备设置用**当前**设置。
- 排队顺序：提到最前的（最近提的在前）→ 用户提交的 → 后台的，各自按提交时间（L50）。
- 有逐条工作、一条都没做成 = 失败（``job-all-items-failed``）；结果与逐条原因照样登记（L51）。
- Core 启动时，上次没完成的（排队、运行中）标为“已中断”。

数据库只在 Core 主线程访问：监视子进程的线程把回调投递回主线程（``post``）。
"""

from __future__ import annotations

import json
import logging
import math
import os
import sqlite3
import sys
import threading
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..jobs.artifacts import INTERMEDIATE_JOBS, cleanup_intermediates
from ..jobs.kinds import channel_of
from ..platform.proc import ProcessTree, spawn_tree
from ..store.db import transaction
from . import actor as actor_mod
from .clock import new_id, now_iso
from .json_codec import dumps, loads
from .errors import CoreError

log = logging.getLogger(__name__)

TERMINAL = ("succeeded", "failed", "cancelled", "interrupted")
RETRYABLE = ("failed", "cancelled", "interrupted")

# Only the separation device shown in the summary needs the frozen job parameters.
_SUMMARY_COLUMNS = (
    "id, kind, channel, status, affects, progress, error, result, device, retry_of, items_total, items_ok, items_failed, "
    "created_at, started_at, finished_at, background, promote_seq, actor_kind, actor_session, "
    "CASE WHEN kind='separate' THEN params END AS params"
)

Adopter = Callable[[dict[str, Any], dict[str, Any]], None]  # (job 行, 结果) → 登记


@dataclass
class _Running:
    tree: ProcessTree
    cancel_requested: bool = False
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None


class Scheduler:
    def __init__(
        self,
        conn: sqlite3.Connection,
        jobs_dir: Path,
        *,
        get_setting: Callable[[str], Any],
        device_snapshot: Callable[[], dict[str, Any]],
        post: Callable[[Callable[[], None]], None],
        emit: Callable[[str, Any], None],
        dev: bool = False,
        python: str = sys.executable,
    ) -> None:
        self.conn = conn
        self.jobs_dir = jobs_dir
        self.get_setting = get_setting
        self.device_snapshot = device_snapshot
        self.post = post
        self.emit = emit
        self.dev = dev
        self.python = python
        self.adopters: dict[str, Adopter] = {}
        self.retry_params: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {}
        # 任务结束（任何结局）后的回调：(任务 ID, 种类, 结局)。自动准备用它清掉“正在准备”的记账
        self.finish_hooks: list[Callable[[str, str, str], None]] = []
        self._running: dict[str, _Running] = {}
        # 只等待提交时已存在的任务。重启时所有未完成的任务都会标为中断。
        self._waiting: dict[str, set[str]] = {}
        self.finish_hooks.append(self._unblock)
        self._pump_scheduled = False

    # ---------- 生命周期

    def recover(self) -> int:
        """启动时：上次没完成的任务 → 已中断（“工作进程已退出，可重试”）。"""
        ts = now_iso()
        cur = self.conn.execute(
            "UPDATE job SET status='interrupted', finished_at=?, error=? WHERE status IN ('queued', 'running')",
            (ts, dumps({"code": "job-interrupted", "args": {}})),
        )
        return cur.rowcount

    def kill_all(self) -> None:
        """Core 退出：结束所有运行中的进程树（状态留给下次启动标为已中断）。"""
        for r in list(self._running.values()):
            r.cancel_requested = True
            r.tree.kill(grace=1.0)

    def cancel_all(self) -> int:
        """用户确认退出：取消全部排队与运行中的任务。"""
        ids = [r["id"] for r in self.conn.execute("SELECT id FROM job WHERE status IN ('queued', 'running')")]
        for jid in ids:
            self.cancel(jid)
        return len(ids)

    # ---------- 提交、取消、重试

    def submit(self, kind: str, params: dict[str, Any], affects: dict[str, list[str]] | None = None, *, retry_of: str | None = None,
               background: bool = False, wait_for: tuple[str, ...] = (), items: list[tuple[str, str]] | None = None) -> dict[str, Any]:
        """``background``：自动准备之类的后台任务，同一通道里排在用户提交的任务后面。"""
        channel = channel_of(kind, dev=self.dev)
        if channel is None:
            raise CoreError("job-kind-unknown", kind=kind)
        jid = new_id()
        with transaction(self.conn):
            self.conn.execute(
                "INSERT INTO job(id, kind, channel, status, params, device, affects, retry_of, created_at, background)"
                " VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)",
                (jid, kind, channel, dumps(params), dumps(self.device_snapshot()), dumps(affects or {}), retry_of, now_iso(), int(background)),
            )
            if items is not None:
                self._insert_items(jid, items)
        if wait_for:
            self._waiting[jid] = set(wait_for)
        summary = self.summary(jid)
        self._emit(jid, summary)
        self._schedule_pump()
        return summary

    def cancel(self, jid: str) -> dict[str, Any]:
        row = self._row(jid)
        if row["status"] == "queued":
            self._finish(jid, "cancelled")
        elif row["status"] == "running":
            r = self._running.get(jid)
            if r is not None and not r.cancel_requested:
                r.cancel_requested = True
                threading.Thread(target=r.tree.kill, name=f"kill-{jid[:8]}", daemon=True).start()
        else:
            raise CoreError("job-not-cancellable", id=jid, status=row["status"])
        return self.summary(jid)

    def promote(self, jid: str) -> dict[str, Any]:
        """排队中的任务提到同一通道的最前面（L50）；不打断运行中的。"""
        row = self._row(jid)
        if row["status"] != "queued":
            raise CoreError("job-not-queued", id=jid, status=row["status"])
        self.conn.execute("UPDATE job SET promote_seq=(SELECT COALESCE(MAX(promote_seq), 0) + 1 FROM job) WHERE id=?", (jid,))
        self._emit(jid)
        return self.summary(jid)

    def retry(self, jid: str) -> dict[str, Any]:
        row = self._row(jid)
        if row["status"] not in RETRYABLE:
            raise CoreError("job-not-retryable", id=jid, status=row["status"])
        params = loads(row["params"])
        if row["kind"] == "samples.independ" and params.get("deleteSource"):
            raise CoreError("storage-selection")
        if row["kind"] == "separate":
            params = {**params, "device": self.get_setting("studio.device"), "deviceId": self.get_setting("studio.device_id")}
        if prepare := self.retry_params.get(row["kind"]):
            params = prepare(params)
        # Keep frozen item indices, including skipped rows, but never old results.
        items = [(target, "skipped" if status == "skipped" else "queued") for target, status in self.conn.execute(
            "SELECT target, status FROM job_item WHERE job_id=? ORDER BY idx", (jid,))]
        return self.submit(row["kind"], params, loads(row["affects"]), retry_of=jid,
                           items=items if items or row["items_total"] is not None else None)

    # ---------- 查询

    def summary(self, jid: str) -> dict[str, Any]:
        return _summary(self._row(jid, columns=_SUMMARY_COLUMNS))

    def list(self, limit: int = 200) -> list[dict[str, Any]]:
        rows = self.conn.execute(f"SELECT {_SUMMARY_COLUMNS} FROM job ORDER BY created_at DESC LIMIT ?", (limit,)).fetchall()
        return [_summary(r) for r in rows]

    def brief(self, limit: int = 50, session: str | None = None, offset: int = 0) -> list[dict[str, Any]]:
        columns = "id, kind, status, channel, created_at, finished_at, error, actor_kind, actor_session, items_total, items_ok, items_failed"
        where = " WHERE actor_session=?" if session is not None else ""
        args = [session, limit, offset] if session is not None else [limit, offset]
        queued = self.conn.execute(
            "SELECT id, channel FROM job WHERE status='queued' ORDER BY promote_seq IS NULL, promote_seq DESC, background, created_at, rowid"
        ).fetchall()
        ahead: dict[str, int] = {}
        channels: dict[str, int] = {}
        for row in queued:
            ahead[row["id"]] = channels.get(row["channel"], 0)
            channels[row["channel"]] = ahead[row["id"]] + 1
        out = []
        for row in self.conn.execute(f"SELECT {columns} FROM job{where} ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?", args):
            out.append({
                **{k: row[k] for k in ("id", "kind", "status", "channel", "created_at", "finished_at")},
                "error": loads(row["error"]),
                "items": {"total": row["items_total"], "ok": row["items_ok"], "failed": row["items_failed"]} if row["items_total"] is not None else None,
                "actor": {"kind": row["actor_kind"], "session": row["actor_session"]},
                "queuedAhead": ahead.get(row["id"]),
            })
        return out

    def running_count(self, channel: str | None = None) -> int:
        q = "SELECT COUNT(*) FROM job WHERE status='running'" + (" AND channel=?" if channel else "")
        return self.conn.execute(q, (channel,) if channel else ()).fetchone()[0]

    def active_count(self, include_background: bool = True) -> int:
        q = "SELECT COUNT(*) FROM job WHERE status IN ('queued', 'running')" + ("" if include_background else " AND background = 0")
        return self.conn.execute(q).fetchone()[0]

    def _row(self, jid: str, *, columns: str = "*") -> sqlite3.Row:
        row = self.conn.execute(f"SELECT {columns} FROM job WHERE id=?", (jid,)).fetchone()
        if row is None:
            raise CoreError("job-not-found", id=jid)
        return row

    def _emit(self, jid: str, summary: dict[str, Any] | None = None) -> None:
        # A disconnected listener must not strand a queued job or its worker.
        try:
            self.emit("job.updated", summary if summary is not None else self.summary(jid))
        except Exception:
            log.exception("failed to notify job update: %s", jid)

    # ---------- 启动

    def _unblock(self, jid: str, kind: str, status: str) -> None:
        self._waiting.pop(jid, None)
        for waiting, blockers in list(self._waiting.items()):
            blockers.discard(jid)
            if not blockers:
                del self._waiting[waiting]
                self._schedule_pump()

    def _schedule_pump(self) -> None:
        if not self._pump_scheduled:
            self._pump_scheduled = True
            self.post(self.pump)

    def pump(self) -> None:
        self._pump_scheduled = False
        for channel, key in (("model", "jobs.concurrency_model"), ("light", "jobs.concurrency_light")):
            limit = int(self.get_setting(key))
            while self.running_count(channel) < limit:
                # 等待中的任务不占通道，也不能挡住它依赖的同通道后台任务。
                skip = f" AND id NOT IN ({','.join('?' for _ in self._waiting)})" if self._waiting else ""
                row = self.conn.execute(
                    f"SELECT * FROM job WHERE status='queued' AND channel=?{skip} ORDER BY promote_seq IS NULL, promote_seq DESC, background, created_at, rowid LIMIT 1",
                    (channel, *self._waiting),
                ).fetchone()
                if row is None:
                    break
                self._start(row)

    def _start(self, row: sqlite3.Row) -> None:
        jid = row["id"]
        job_dir = self.jobs_dir / jid
        try:
            job_dir.mkdir(parents=True, exist_ok=True)
            (job_dir / "input.json").write_text(
                json.dumps({"kind": row["kind"], "params": loads(row["params"]), "device": loads(row["device"])}, ensure_ascii=False),
                encoding="utf-8",
            )
            self.conn.execute("UPDATE job SET status='running', started_at=? WHERE id=?", (now_iso(), jid))
            logf = open(job_dir / "log.txt", "ab")  # noqa: SIM115 — watcher closes the handle
            try:
                tree = spawn_tree([self.python, "-m", "ottosmasher.jobs.worker", str(job_dir)], env={**os.environ, "PYTHONUTF8": "1"}, stderr=logf)
            except Exception:
                logf.close()
                raise
        except (OSError, ValueError) as exc:
            self._finish(jid, "failed", error={"code": "job-spawn-failed", "args": {"reason": str(exc)}})
            return
        run = _Running(tree)
        self._running[jid] = run
        self._emit(jid)
        try:
            threading.Thread(target=self._watch, args=(jid, run, logf), name=f"job-{jid[:8]}", daemon=True).start()
        except RuntimeError as exc:
            self._running.pop(jid, None)
            tree.kill()
            tree.close()
            logf.close()
            self._finish(jid, "failed", error={"code": "job-spawn-failed", "args": {"reason": str(exc)}})

    def _watch(self, jid: str, run: _Running, logf: Any) -> None:
        """监视线程：读子进程的事件行；不碰数据库，只投递回调。"""
        code = -1
        try:
            stdout = run.tree.popen.stdout
            assert stdout is not None
            with logf, stdout:
                for raw in stdout:
                    try:
                        msg = json.loads(raw)
                    except (ValueError, RecursionError):
                        continue
                    if isinstance(msg, dict):
                        self._worker_event(jid, run, msg)
            code = run.tree.popen.wait()
        except Exception as exc:
            log.exception("failed to monitor job %s", jid)
            run.error = CoreError("internal-error", method="job.watch", reason=repr(exc)).to_wire()
            run.tree.kill()
        finally:
            run.tree.close()
            self.post(lambda: self._exited(jid, run, code))

    def _worker_event(self, jid: str, run: _Running, msg: dict[str, Any]) -> None:
        t = msg.get("type")
        if t == "progress":
            prog = {k: msg.get(k) for k in ("stage", "done", "total", "code", "args")}
            done, total = prog["done"], prog["total"]
            if any(v is not None and (type(v) not in (int, float) or not math.isfinite(v)) for v in (done, total)):
                return
            prog["percent"] = round(100 * (done or 0) / total, 1) if total else None
            self.post(lambda: self._progress(jid, prog))
        elif t == "item":
            self.post(lambda: self._item(jid, msg))
        elif t == "result" and isinstance(msg.get("result"), dict):
            run.result = msg["result"]
        elif t == "error" and isinstance(msg.get("code"), str) and isinstance(msg.get("args", {}), dict):
            run.error = {"code": msg["code"], "args": msg.get("args", {})}
        elif t in ("result", "error"):
            run.error = CoreError("internal-error", method="job.watch", reason=f"Invalid worker {t}").to_wire()

    def _insert_items(self, jid: str, items: list[tuple[str, str]]) -> None:
        """在提交事务内冻结逐条记录，跳过的条目保留原序号，不计入待做总数。"""
        self.conn.executemany(
            "INSERT INTO job_item(job_id, idx, target, status) VALUES (?, ?, ?, ?)", ((jid, i, t, st) for i, (t, st) in enumerate(items))
        )
        self.conn.execute(
            "UPDATE job SET items_total=?, items_ok=0, items_failed=0 WHERE id=?", (sum(1 for _, st in items if st == "queued"), jid)
        )

    def _item(self, jid: str, msg: dict[str, Any]) -> None:
        """工作进程报告一条的结果：只记状态与原因；登记由任务结束时的采纳函数做（取消不留半成品登记）。"""
        status, idx = msg.get("status"), msg.get("idx")
        if status not in ("ok", "failed") or type(idx) is not int:
            return
        err = msg.get("error")
        with transaction(self.conn):
            cur = self.conn.execute(
                "UPDATE job_item SET status=?, error=?, result_ref=? WHERE job_id=? AND idx=? AND status='queued'",
                (status, dumps(err) if err else None, msg.get("ref"), jid, idx),
            )
            if cur.rowcount:
                col = "items_ok" if status == "ok" else "items_failed"
                self.conn.execute(f"UPDATE job SET {col}=COALESCE({col}, 0) + 1 WHERE id=?", (jid,))

    def _progress(self, jid: str, prog: dict[str, Any]) -> None:
        cur = self.conn.execute("UPDATE job SET progress=? WHERE id=? AND status='running'", (dumps(prog), jid))
        if cur.rowcount:
            self._emit(jid)

    def _exited(self, jid: str, run: _Running, code: int) -> None:
        self._running.pop(jid, None)
        try:
            if run.cancel_requested:
                self._finish(jid, "cancelled")
            elif code == 0 and run.error is None and run.result is not None:
                self._adopt_result(jid, run.result)
            else:
                err = run.error or {"code": "job-worker-exited", "args": {"exit_code": code}}
                err = {**err, "args": {**err.get("args", {}), "log": str(self.jobs_dir / jid / "log.txt")}}
                self._finish(jid, "failed", error=err)
        finally:
            self._schedule_pump()

    def _adopt_result(self, jid: str, result: dict[str, Any]) -> None:
        row = self._row(jid)
        kind = row["kind"]
        try:
            if row["items_total"] is not None and row["items_ok"] + row["items_failed"] != row["items_total"]:
                raise CoreError("internal-error", method=kind, reason="Incomplete worker item results")
            adopter = self.adopters.get(kind)
            if adopter is not None:
                with actor_mod.acting(self.conn, row["actor_kind"], row["actor_session"]):
                    adopter(dict(row), result)
            err = _all_failed(self._row(jid), result)
            summary = _small(result)
        except CoreError as exc:
            self._finish(jid, "failed", error=exc.to_wire())
            return
        except Exception as exc:
            log.exception("job %s (%s) adoption failed", jid, kind)
            self._finish(jid, "failed", error={"code": "internal-error", "args": {"method": kind, "reason": repr(exc)}})
            return
        self._finish(jid, "failed" if err else "succeeded", error=err, result=summary)
        if err is None and kind in INTERMEDIATE_JOBS:
            try:
                cleanup_intermediates(self.jobs_dir, jid, kind, self.jobs_dir.parent / "Measurements" / "f0", result.get("f0") or ())
            except Exception:
                log.exception("job %s cleanup failed after adoption", jid)

    def _finish(self, jid: str, status: str, *, error: dict[str, Any] | None = None, result: Any = None) -> None:
        self.conn.execute(
            "UPDATE job SET status=?, finished_at=?, error=?, result=? WHERE id=?",
            (status, now_iso(), None if error is None else dumps(error), None if result is None else dumps(result), jid),
        )
        self._emit(jid)
        kind = self.conn.execute("SELECT kind FROM job WHERE id=?", (jid,)).fetchone()[0]
        for hook in list(self.finish_hooks):
            try:
                hook(jid, kind, status)
            except Exception:  # noqa: BLE001 — 回调出错不影响任务记录
                log.exception("finish hook failed")


def _all_failed(row: sqlite3.Row, result: dict[str, Any]) -> dict[str, Any] | None:
    """有逐条工作、一条都没做成 → 失败的原因；否则 None。语音分析里只有音高没测成不算（对齐结果在，记成提醒）。"""
    if row["items_total"] and not row["items_ok"] and row["items_failed"]:
        return {"code": "job-all-items-failed", "args": {"failed": row["items_failed"]}}
    if row["kind"] == "f0.measure" and result.get("f0Errors") and not result.get("f0"):
        return {"code": "job-all-items-failed", "args": {"failed": len(result["f0Errors"])}}
    return None


def _small(result: dict[str, Any]) -> dict[str, Any]:
    """任务摘要里只留小结果（规格 16 R19.4）；大的结果由登记函数写进对应的表或文件。"""
    enc = dumps(result)
    if len(enc) <= 4096:
        return result
    # 任务级提醒（如语音分析里音高没测成）不能因为结果大就丢掉（P6）
    return {"truncated": True, "bytes": len(enc)} | ({"warnings": result["warnings"]} if result.get("warnings") else {})


def _summary(row: sqlite3.Row) -> dict[str, Any]:
    result = {
        "id": row["id"],
        "kind": row["kind"],
        "channel": row["channel"],
        "status": row["status"],
        "affects": loads(row["affects"]),
        "progress": loads(row["progress"]),
        "error": loads(row["error"]),
        "result": loads(row["result"]),
        "device": loads(row["device"]),
        "retry_of": row["retry_of"],
        "items": None if row["items_total"] is None else {"total": row["items_total"], "ok": row["items_ok"], "failed": row["items_failed"]},
        "created_at": row["created_at"],
        "started_at": row["started_at"],
        "finished_at": row["finished_at"],
        "background": bool(row["background"]),
        "promoted": row["promote_seq"] is not None,
        # 谁提交的（用户 / 脚本 / agent + 会话；任务抽屉给命令行提交的任务一个小标记）
        "actor": {"kind": row["actor_kind"], "session": row["actor_session"]},
    }
    if row["kind"] == "separate":
        params = loads(row["params"]) or {}
        requested = params.get("device")
        result["separationDevice"] = {
            "requested": requested if requested in ("auto", "cpu", "cuda", "mps") else None,
            "deviceId": params.get("deviceId"),
        }
    return result
