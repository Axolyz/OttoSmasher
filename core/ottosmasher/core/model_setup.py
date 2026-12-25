"""Model files, device probes and compiled dictionaries."""

from __future__ import annotations

import os
import shutil
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any

from ..models import registry
from ..store.db import transaction
from ..store.workspace import Workspace
from . import settings as settings_mod
from .clock import new_id, now_iso
from .edits import EditService
from .errors import CoreError
from .json_codec import dumps, loads
from .probes import record_probes
from .scheduler import Scheduler


class ModelSetup:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, support_dir: Path, jobs: Scheduler,
                 edits: EditService, emit: Callable[[str, Any], None]) -> None:
        self.conn = conn
        self.ws = ws
        self.support_dir = support_dir
        self.jobs = jobs
        self.edits = edits
        self.emit = emit
        self.jobs.adopters["models.verify"] = self._adopt_hashes
        self.jobs.adopters["models.download"] = self._adopt_hashes
        self.jobs.adopters["models.import"] = self._adopt_hashes
        self.jobs.adopters["models.probe"] = self._adopt_probes
        self.jobs.adopters["dictionary.compile"] = self._adopt_dictionary
        self.jobs.adopters["dictionary.preview"] = self._adopt_probes

    def _cached_hashes(self) -> dict[str, tuple[int, int, str]]:
        return {r[0]: (r[1], r[2], r[3]) for r in self.conn.execute("SELECT path, size, mtime_ns, sha256 FROM file_hash_cache")}

    def models_status(self, p: dict[str, Any]) -> dict[str, Any]:
        """文件、运行库、实测三者分开（R19.7）；实测只列当前设备设置下的记录。"""
        device = settings_mod.device_snapshot(settings_mod.values(self.conn))
        probes = [
            {"model": r["model"], "device": loads(r["device_setting"]), "status": r["status"], "nodes": loads(r["ep_node_counts"]) if r["ep_node_counts"] else None,
             "error": r["error"], "tested_at": r["tested_at"]}
            for r in self.conn.execute("SELECT * FROM model_probe WHERE device_setting=? ORDER BY model", (dumps(device),))
        ]
        return {
            "models_dir": str(self.ws.models),
            "support_dir": str(self.support_dir),
            "files": registry.file_status(self.ws.models, self.support_dir, self._cached_hashes()),
            "runtime": registry.runtime_status(),
            "device": device,
            "probes": probes,
            "downloading": self._downloading(),
        }

    def models_download_plan(self, p: dict[str, Any]) -> list[dict[str, Any]]:
        from ..models import download

        return download.plan(self.ws.models, self.support_dir, self._cached_hashes(), p.get("models"))

    def models_download(self, p: dict[str, Any]) -> list[dict[str, Any]]:
        """显式下载（14 §14.1：模型准备是显式动作）：每个模型一个任务；同一个模型已经在下载就不重复提交。"""
        items = self.models_download_plan(p)
        busy = self._downloading()
        items = [it for it in items if it["model"] not in busy]
        if not items:
            raise CoreError("models-nothing-to-download")
        return [{"model": it["model"], "job": self.jobs.submit("models.download", {"item": it, "tag": new_id()[:8]})} for it in items]

    def _downloading(self) -> dict[str, str]:
        """正在下载（排队或运行）的模型 → 任务 ID。"""
        out = {}
        for jid, params in self.conn.execute("SELECT id, params FROM job WHERE kind='models.download' AND status IN ('queued', 'running')"):
            m = (loads(params).get("item") or {}).get("model")
            if m:
                out[m] = jid
        return out

    def models_import(self, p: dict[str, Any]) -> dict[str, Any]:
        return self.jobs.submit("models.import", {"paths": [str(x) for x in p["paths"]], "models_dir": str(self.ws.models), "support_dir": str(self.support_dir)})

    def models_verify(self, p: dict[str, Any]) -> dict[str, Any]:
        paths = [str(x) for x in registry.all_files(self.ws.models, self.support_dir) if x.exists()]
        return self.jobs.submit("models.verify", {"paths": paths})

    # ---------- 用户辞典（08 §8.2.4）

    def dictionary_check(self, p: dict[str, Any]) -> dict[str, Any]:
        from ..lang.ja import dictionary

        entries, errors = dictionary.parse(str(p["text"]))
        return {"entries": len(entries), "errors": errors}

    def dictionary_save(self, p: dict[str, Any]) -> dict[str, Any]:
        from ..lang.ja import dictionary

        dictionary.check(str(p["text"]))
        return self.jobs.submit("dictionary.compile", {"text": str(p["text"]), "base_version": int(p["version"])})

    def dictionary_preview(self, p: dict[str, Any]) -> dict[str, Any]:
        from ..lang.ja import dictionary

        text = p.get("text")
        if text is not None:
            dictionary.check(str(text))
        cur = settings_mod.values(self.conn)["frontend.user_dictionary"]["compiled"]
        return self.jobs.submit("dictionary.preview", {
            "sentence": str(p["sentence"]), "text": text, "current": str(self.ws.dictionary / cur) if cur else None,
            "models_dir": str(self.ws.models), "support_dir": str(self.support_dir),
        })

    def _adopt_dictionary(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        """编译成功：产物按内容名放进 Data/Dictionary（已有同名就是同一份内容），再经编辑通道启用；期间辞典被改过 → edit-conflict，任务失败。"""
        params = loads(job["params"])
        name = result.get("name")
        if name:
            dst = self.ws.dictionary / name
            if not dst.exists():
                self.ws.dictionary.mkdir(parents=True, exist_ok=True)
                tmp = self.ws.staging / f"{name}.{job['id'][:8]}.tmp"
                tmp.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(result["path"], tmp)
                os.replace(tmp, dst)
        self.edits.apply(
            {
                "label": {"code": "dictionary-save", "args": {"n": int(result.get("entries", 0))}},
                "ops": [{"entity": "setting", "id": "frontend.user_dictionary", "version": params["base_version"], "fields": {"value": {"text": params["text"], "compiled": name}}}],
            }
        )

    def models_probe(self, p: dict[str, Any]) -> dict[str, Any]:
        return self.jobs.submit("models.probe", {"models_dir": str(self.ws.models), "support_dir": str(self.support_dir)})

    def _adopt_probes(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        """实测记录按（模型、设备设置）保存（14 §14.7）；任何带模型推理的任务都可以交回 probes。"""
        record_probes(self.conn, result.get("probes") or [])
        self.emit("models.changed", {})

    def _adopt_hashes(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        ts = now_iso()
        with transaction(self.conn):
            for path, h in result.get("hashes", {}).items():
                self.conn.execute(
                    "INSERT INTO file_hash_cache(path, size, mtime_ns, sha256, computed_at) VALUES (?, ?, ?, ?, ?)"
                    " ON CONFLICT(path) DO UPDATE SET size=excluded.size, mtime_ns=excluded.mtime_ns,"
                    " sha256=excluded.sha256, computed_at=excluded.computed_at",
                    (path, h["size"], h["mtime_ns"], h["sha256"], ts),
                )
        self.emit("models.changed", {})
