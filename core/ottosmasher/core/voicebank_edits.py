"""Freeze the selection used for a versioned project edit."""

from __future__ import annotations

from hashlib import sha256
from typing import TYPE_CHECKING, Any

from .edits import dumps, loads
from .errors import CoreError
from .voicebanks import public_clip

if TYPE_CHECKING:
    from .voicebanks import VoicebankService


def _changes(before: list[dict], after: list[dict]) -> list[dict[str, Any]]:
    old = {entry["id"]: entry for entry in before}
    new = {entry["id"]: entry for entry in after}
    return [
        {"id": item_id, "before": old.get(item_id), "after": new.get(item_id)}
        for item_id in sorted(old.keys() | new.keys())
        if old.get(item_id) != new.get(item_id)
    ]


def _preview(row: Any, state: dict[str, Any], name: str | None) -> dict[str, Any]:
    before = loads(row["state"])
    final_name = row["name"] if name is None else name
    token = sha256(dumps([row["id"], row["version"], final_name, state]).encode("utf-8")).hexdigest()
    slots = _changes(before["slots"], state["slots"])
    clips = _changes([public_clip(x) for x in before["clips"]], [public_clip(x) for x in state["clips"]])
    return {
        "id": row["id"],
        "version": row["version"],
        "token": token,
        "changed": state != before or final_name != row["name"],
        "slotIds": [entry["id"] for entry in slots],
        "clipIds": [entry["id"] for entry in clips],
        "slots": slots,
        "clips": clips,
    }


def preview_update(projects: VoicebankService, params: dict[str, Any]) -> dict[str, Any]:
    return _preview(*projects._draft(params))


def update(projects: VoicebankService, params: dict[str, Any]) -> dict[str, Any]:
    token = params.get("previewToken")
    if token is None:
        return projects.update(params)
    row, state, name = projects._draft(params)
    if token != _preview(row, state, name)["token"]:
        raise CoreError("voicebank-invalid", reason="stale-preview")
    return projects._save(row, state, name)
