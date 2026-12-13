"""Plan, freeze and publish a voicebank export from a versioned project snapshot."""

from __future__ import annotations

import hashlib
import shutil
import sqlite3
from typing import Any

from ..jobs.voicebank_export import JOB_KIND, TARGETS, export_issues, freeze_audio, path_component, publish
from ..media import probe
from ..store.workspace import Workspace
from .edits import dumps, loads
from .errors import CoreError
from .scheduler import Scheduler


class VoicebankExportService:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, jobs: Scheduler, projects: Any) -> None:
        self.conn = conn
        self.ws = ws
        self.jobs = jobs
        self.projects = projects
        jobs.adopters[JOB_KIND] = self._adopt
        jobs.finish_hooks.append(self._clean)

    def _plan(self, params: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        project = self.projects.get(params["id"])
        if project["version"] != params["version"]:
            raise CoreError("voicebank-export-invalid", reason="stale-project", id=params["id"])
        if project.get("archived"):
            raise CoreError("voicebank-export-invalid", reason="archived-project", id=params["id"])
        target = params["target"]
        if target not in TARGETS or (target == "utau") != (project["kind"] == "utau"):
            raise CoreError("voicebank-export-invalid", reason="invalid-target", id=project["id"])

        blockers = []
        skipped = []
        items = []
        if target == "utau":
            for slot in project["slots"]:
                selected = slot["selected"]
                if slot["stale"] and slot["approved"]:
                    blockers.append({"id": slot["id"], "reason": "stale-item"})
                elif not slot["approved"] or selected is None or slot["oto"] is None:
                    (skipped if params.get("partial", False) else blockers).append({"id": slot["id"], "reason": "not-approved"})
                else:
                    items.append({**selected, "id": slot["id"], "alias": slot["alias"], "registerId": slot["registerId"],
                                  "oto": slot["oto"], "reviewer": slot.get("reviewer")})
        else:
            for clip in project["clips"]:
                if clip["excluded"]:
                    skipped.append({"id": clip["id"], "reason": "excluded"})
                else:
                    # A changed transcript must not invalidate an audio-only preview.
                    item = {**clip, "checkText": target in ("wav-text", "gpt-sovits")}
                    item.pop("stale", None)
                    items.append(item)
        frozen = []
        for item in items:
            try:
                self.projects.verify_item(item)
                item_audio = freeze_audio(self.conn, self.ws, item)
            except CoreError as exc:
                blockers.append({"id": item["id"], "reason": exc.code})
            else:
                frozen.append({**item, "audio": item_audio})
        payload = {
            "projectId": project["id"], "version": project["version"], "target": target, "name": project["name"],
            "scope": project["scope"], "partial": target == "utau" and params.get("partial", False),
            "cache": str(self.ws.data / "Cache"), "registers": project["registers"], "items": frozen,
        }
        if frozen or not blockers:
            blockers.extend({"id": exc.args_["id"], "reason": exc.args_["reason"]} for exc in export_issues(payload))
        invalid = {issue["id"] for issue in blockers}
        ready = [item for item in frozen if item["id"] not in invalid]
        token = hashlib.sha256(dumps(payload).encode("utf-8")).hexdigest()
        return {
            "id": project["id"], "version": project["version"], "target": target, "token": token,
            "count": len(ready), "blockers": blockers, "skipped": skipped,
            "items": [{"id": item["id"], "speaker": item["speaker"], "start": item["start"], "end": item["end"],
                       "alias": item.get("alias")} for item in ready],
        }, payload

    def preview(self, params: dict[str, Any]) -> dict[str, Any]:
        preview, _ = self._plan(params)
        return preview

    def submit(self, params: dict[str, Any]) -> dict[str, Any]:
        preview, payload = self._plan(params)
        if preview["token"] != params["token"]:
            raise CoreError("voicebank-export-invalid", reason="stale-preview", id=params["id"])
        if preview["blockers"]:
            first = preview["blockers"][0]
            raise CoreError("voicebank-export-invalid", reason=first["reason"], id=first["id"])
        affects = {
            "source": sorted({item["sourceId"] for item in payload["items"]}),
            "sample": sorted({item["sampleId"] for item in payload["items"] if item["sampleId"]}),
        }
        job = self.jobs.submit(JOB_KIND, payload, affects)
        self.jobs.add_items(job["id"], [(item["id"], "queued") for item in payload["items"]])
        return self.jobs.summary(job["id"])

    def results(self, job_id: str) -> list[dict[str, Any]]:
        job = self.conn.execute("SELECT params, status FROM job WHERE id=? AND kind=?", (job_id, JOB_KIND)).fetchone()
        if job is None:
            raise CoreError("job-not-found", id=job_id)
        reported = {row["idx"]: row for row in self.conn.execute(
            "SELECT idx, status, error FROM job_item WHERE job_id=?", (job_id,),
        )}
        return [{
            "id": item["id"], "label": item.get("alias") or item.get("text") or item["speaker"],
            "status": reported[i]["status"] if i in reported else ("ok" if job["status"] == "succeeded" else "queued"),
            "error": loads(reported[i]["error"]) if i in reported and reported[i]["error"] else None,
        } for i, item in enumerate(loads(job["params"])["items"])]

    def _adopt(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        params = loads(job["params"])
        for item in params["items"]:
            try:
                self.projects.verify_item(item)
                audio = item["audio"]
                probe.check_unchanged(audio["ref"]["path"], audio["snapshot"])
                if freeze_audio(self.conn, self.ws, item) != audio:
                    raise CoreError("voicebank-stale", id=item["id"])
            except CoreError as exc:
                raise CoreError("voicebank-export-invalid", reason=exc.code, id=item["id"]) from exc
        name = f'{path_component(params["name"])}-{params["target"]}-{job["id"]}'
        destination = self.ws.library / "Exports" / "Voicebanks" / name
        publish(self.ws.jobs / job["id"], destination, result)

    def _clean(self, job_id: str, kind: str, status: str) -> None:
        if kind == JOB_KIND and status != "succeeded":
            shutil.rmtree(self.ws.jobs / job_id / "voicebank", ignore_errors=True)
