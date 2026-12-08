"""Plan, freeze and publish a voicebank export from a reviewed project snapshot."""

from __future__ import annotations

import hashlib
import shutil
import sqlite3
from typing import Any

from ..jobs.voicebank_export import JOB_KIND, TARGETS, freeze_audio, path_component, publish, validate_export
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
                elif clip["stale"] and clip["approvals"].get(target) is not None:
                    blockers.append({"id": clip["id"], "reason": "stale-item"})
                elif clip["approvals"].get(target) is None:
                    skipped.append({"id": clip["id"], "reason": "not-approved"})
                else:
                    items.append(clip)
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
        if not blockers:
            try:
                validate_export(payload)
            except CoreError as exc:
                blockers.append({"id": exc.args_["id"], "reason": exc.args_["reason"]})
        token = hashlib.sha256(dumps(payload).encode("utf-8")).hexdigest()
        return {
            "id": project["id"], "version": project["version"], "target": target, "token": token,
            "count": len(frozen), "blockers": blockers, "skipped": skipped,
            "items": [{"id": item["id"], "speaker": item["speaker"], "start": item["start"], "end": item["end"],
                       "alias": item.get("alias")} for item in frozen],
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
        return self.jobs.submit(JOB_KIND, payload, affects)

    def _adopt(self, job: dict[str, Any], result: dict[str, Any]) -> None:
        params = loads(job["params"])
        project = self.projects.get(params["projectId"])
        if project["version"] != params["version"]:
            raise CoreError("voicebank-export-invalid", reason="stale-project", id=params["projectId"])
        for item in params["items"]:
            self.projects.verify_item(item)
            audio = item["audio"]
            probe.check_unchanged(audio["ref"]["path"], audio["snapshot"])
            if freeze_audio(self.conn, self.ws, item) != audio:
                raise CoreError("voicebank-export-invalid", reason="stale-item", id=item["id"])
        name = f'{path_component(params["name"])}-{params["target"]}-{job["id"]}'
        destination = self.ws.library / "Exports" / "Voicebanks" / name
        publish(self.ws.jobs / job["id"], destination, result)

    def _clean(self, job_id: str, kind: str, status: str) -> None:
        if kind == JOB_KIND and status != "succeeded":
            shutil.rmtree(self.ws.jobs / job_id / "voicebank", ignore_errors=True)
