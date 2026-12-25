"""Plan role and default track changes as one undoable edit."""

from __future__ import annotations

import sqlite3
from typing import Any

from . import assets as assets_mod
from .edits import EditService
from .errors import CoreError


class TrackService:
    def __init__(self, conn: sqlite3.Connection, edits: EditService) -> None:
        self.conn = conn
        self.edits = edits

    def original_as_vocal(self, p: dict[str, Any]) -> dict[str, Any]:
        """批量「原混音设为人声与默认人声轨」（所有者 2026-10-10：游戏语音、已经是干声的素材一次上千个，逐个开「人声 / 音效与默认轨」做不完）。
        已经有默认人声轨的不动（例如分离出的人声）；媒体已释放的跳过；整批一个编辑、可撤销。"""
        ops: list[dict[str, Any]] = []
        skipped = 0
        for sid in dict.fromkeys(p["sourceIds"]):
            src = self.conn.execute("SELECT version, default_audio_stream, media_state FROM source WHERE id=?", (sid,)).fetchone()
            if src is None:
                raise CoreError("source-not-found", id=sid)
            has = self.conn.execute("SELECT 1 FROM default_track WHERE source_id=? AND role='vocal'", (sid,)).fetchone()
            a = self.conn.execute(
                "SELECT id, version FROM sound_asset WHERE source_id=? AND origin='stream' AND stream_ordinal IS ?", (sid, src["default_audio_stream"])
            ).fetchone()
            if has or a is None or src["media_state"] != "available":
                skipped += 1
                continue
            roles = [r[0] for r in self.conn.execute("SELECT role FROM asset_role WHERE asset_id=? AND state='on'", (a["id"],))]
            if "vocal" not in roles:
                ops.append({"entity": "asset", "id": a["id"], "version": a["version"], "fields": {"roles": sorted({*roles, "vocal"})}})
            ops.append({"entity": "source", "id": sid, "version": src["version"], "fields": {"default_vocal": a["id"]}})
        n = sum(1 for o in ops if o["entity"] == "source")
        if not n:
            return {"edit_id": None, "applied": 0, "skipped": skipped}
        res = self.edits.apply({"label": {"code": "tracks-original-vocal", "args": {"n": n}}, "ops": ops})
        return {"edit_id": res["edit_id"], "applied": n, "skipped": skipped}

    def _separated_vocals_of(self, source_id: str) -> list[dict[str, Any]]:
        """这个原素材的整轨人声声部（分离来的、带人声角色）。"""
        if self.conn.execute("SELECT 1 FROM source WHERE id=?", (source_id,)).fetchone() is None:
            raise CoreError("source-not-found", id=source_id)
        return [
            tr for tr in assets_mod.tracks(self.conn, source_id)["tracks"]
            if tr["origin"] == "separation" and "vocal" in tr["roles"] and (tr["production"] or {}).get("model") and tr["stemName"]
        ]

    def separated_vocals(self, p: dict[str, Any]) -> list[dict[str, Any]]:
        counts: dict[tuple[str, str], int] = {}
        for sid in dict.fromkeys(p["sourceIds"]):
            for key in {(tr["production"]["model"], tr["stemName"]) for tr in self._separated_vocals_of(sid)}:
                counts[key] = counts.get(key, 0) + 1
        ordered = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))
        return [{"model": model, "stem": stem, "sources": n} for (model, stem), n in ordered]

    def default_from_separation(self, p: dict[str, Any]) -> dict[str, Any]:
        """批量设默认人声轨（所有者 2026-11-03）：分离不自动设默认轨，这是用户明确点的那一步；已经是它的、没有它的都不动。"""
        ops: list[dict[str, Any]] = []
        skipped = 0
        for sid in dict.fromkeys(p["sourceIds"]):
            hit = next((tr for tr in reversed(self._separated_vocals_of(sid)) if tr["production"]["model"] == p["model"] and tr["stemName"] == p["stem"]), None)  # 同名的取最新（不做自动复用，可能有好几条）
            cur = self.conn.execute("SELECT asset_id FROM default_track WHERE source_id=? AND role='vocal'", (sid,)).fetchone()
            if hit is None or (cur is not None and cur[0] == hit["id"]):
                skipped += 1
                continue
            version = self.conn.execute("SELECT version FROM source WHERE id=?", (sid,)).fetchone()[0]
            ops.append({"entity": "source", "id": sid, "version": version, "fields": {"default_vocal": hit["id"]}})
        if not ops:
            return {"edit_id": None, "applied": 0, "skipped": skipped}
        res = self.edits.apply({"label": {"code": "tracks-default-separation", "args": {"n": len(ops)}}, "ops": ops})
        return {"edit_id": res["edit_id"], "applied": len(ops), "skipped": skipped}

    def set_default(self, p: dict[str, Any]) -> dict[str, Any]:
        """就地指定默认轨（原来在界面里拼：NewSamplesSheet、TracksDialog）：没有该角色的整轨 = 同时赋予角色并设为默认。"""
        sid, role, aid = p["sourceId"], p["role"], p.get("assetId")
        src = self.conn.execute("SELECT version FROM source WHERE id=?", (sid,)).fetchone()
        if src is None:
            raise CoreError("source-not-found", id=sid)
        ops: list[dict[str, Any]] = []
        if aid is not None:
            tr = next((t for t in assets_mod.tracks(self.conn, sid)["tracks"] if t["id"] == aid), None)
            if tr is None:
                raise CoreError("asset-not-found", id=aid)
            if role not in tr["roles"]:
                ops.append({"entity": "asset", "id": aid, "version": tr["version"], "fields": {"roles": [*tr["roles"], role]}})
        ops.append({"entity": "source", "id": sid, "version": src[0], "fields": {f"default_{role}": aid}})
        return self.edits.apply({"label": {"code": "tracks", "args": {}}, "ops": ops})

    def set_role(self, p: dict[str, Any]) -> dict[str, Any]:
        a = self.conn.execute("SELECT source_id, version FROM sound_asset WHERE id=?", (p["assetId"],)).fetchone()
        if a is None:
            raise CoreError("asset-not-found", id=p["assetId"])
        role = p["role"]
        roles = [r[0] for r in self.conn.execute("SELECT role FROM asset_role WHERE asset_id=? AND state='on'", (p["assetId"],))]
        new = sorted({*roles, role}) if p["on"] else [r for r in roles if r != role]
        ops: list[dict[str, Any]] = [{"entity": "asset", "id": p["assetId"], "version": a["version"], "fields": {"roles": new}}]
        # 去掉默认轨的角色 = 同时取消这个默认轨
        is_default = self.conn.execute("SELECT 1 FROM default_track WHERE source_id=? AND role=? AND asset_id=?", (a["source_id"], role, p["assetId"])).fetchone()
        if not p["on"] and is_default:
            ver = self.conn.execute("SELECT version FROM source WHERE id=?", (a["source_id"],)).fetchone()[0]
            ops.append({"entity": "source", "id": a["source_id"], "version": ver, "fields": {f"default_{role}": None}})
        return self.edits.apply({"label": {"code": "tracks", "args": {}}, "ops": ops})
