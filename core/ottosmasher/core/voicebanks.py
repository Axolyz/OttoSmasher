"""Training corpus selections over workspace audio and optional transcripts."""

from __future__ import annotations

import hashlib
from typing import Any

from ..domain.mapping import Mapping, check_range
from ..store.db import transaction
from . import assets, sample_filter, units
from .clock import new_id, now_iso
from .edits import dumps, loads
from .errors import CoreError

Dict = dict[str, Any]


def _invalid(reason: str) -> CoreError:
    return CoreError("voicebank-invalid", reason=reason)


def _digest(x: Any) -> str:
    return hashlib.sha256(dumps(x).encode("utf-8")).hexdigest()


def _summary(row: Any, state: Dict) -> Dict:
    return {"id": row["id"], "name": row["name"], "kind": row["kind"], "version": row["version"],
            "updatedAt": row["updated_at"], "archived": state.get("archived", False)}


def _item(rows: list[Dict], item_id: str) -> Dict:
    for row in rows:
        if row["id"] == item_id:
            return row
    raise _invalid("unknown-item")


def public_clip(clip):
    # Legacy review data remains in project history and storage, never in new exports.
    keys = ("start", "end", "sourceRange", "speaker", "text")
    public = {k: clip[k] for k in (*keys, "id", "sampleId", "assetId", "sourceId", "segmentId", "excluded", "stale", "fingerprint") if k in clip}
    public["original"] = {k: clip["original"][k] for k in keys}
    return public


class VoicebankService:
    def __init__(self, conn, ws, samples, speech, edits, emit) -> None:
        self.conn = conn
        self.ws = ws
        self.samples = samples
        self.speech = speech
        self.edits = edits
        self.emit = emit

    def _load(self, project_id: str, version: int | None = None, *, writable: bool = False):
        row = self.conn.execute("SELECT * FROM voicebank_project WHERE id=? AND kind='corpus'", (project_id,)).fetchone()
        if row is None:
            raise CoreError("voicebank-not-found", id=project_id)
        if version is not None and row["version"] != version:
            raise CoreError("voicebank-changed", expected=version, actual=row["version"])
        state = loads(row["state"])
        if writable and state.get("archived"):
            raise _invalid("archived")
        return row, state

    def list(self) -> list[Dict]:
        return [_summary(row, loads(row["state"])) for row in self.conn.execute(
            "SELECT * FROM voicebank_project WHERE kind='corpus' ORDER BY updated_at DESC, id")]

    def get(self, project_id: str, version: int | None = None) -> Dict:
        row, state = self._load(project_id, version)
        if state.setdefault("collectionCoverage", None) is not None:
            state["collectionCoverage"].pop("noAnalysis", None)
        checks = {}
        state["clips"] = [public_clip(c) for c in state["clips"]]
        for clip in state["clips"]:
            clip["stale"] = self._stale(clip, checks)
        edit = self.edits.latest_for_entity("voicebank_project", project_id)
        state["canUndo"] = edit[1] if edit is not None else self._legacy_revision(project_id) is not None
        # Earlier development builds stored alias grids and review state even
        # in corpus projects. Keep those keys on disk, outside the public API.
        return _summary(row, state) | {k: state[k] for k in ("scope", "clips", "collectionCoverage", "canUndo")}

    def create(self, name: str, kind: str) -> Dict:
        name = self._name(name)
        project_id = new_id()
        if kind != "corpus":
            raise _invalid("corpus-only")
        state = {"scope": {}, "clips": [], "collectionCoverage": None, "archived": False}
        with transaction(self.conn):
            self.conn.execute("INSERT INTO voicebank_project(id,name,kind,state,updated_at) VALUES (?,?,?,?,?)",
                              (project_id, name, kind, dumps(state), now_iso()))
        return self._changed(project_id, 1)

    @staticmethod
    def _name(name: str) -> str:
        clean = name.strip()
        if not clean or len(clean) > 120 or any(ch in clean for ch in "\r\n\x00"):
            raise _invalid("name")
        return clean

    def _changed(self, project_id: str, version: int) -> Dict:
        self.emit("voicebanks.changed", {"id": project_id, "version": version})
        return self.get(project_id)

    def _save(self, row: Any, state: Dict, name: str | None = None):
        name = row["name"] if name is None else name
        self.edits.apply({
            "label": {"code": "voicebank-project", "args": {"name": name}},
            "ops": [{"entity": "voicebank_project", "id": row["id"], "version": row["version"],
                     "fields": {"name": name, "state": state}}],
        }, internal=True)
        return self.get(row["id"])

    def archive(self, project_id: str, version: int, archived: bool) -> Dict:
        row, state = self._load(project_id, version)
        state["archived"] = archived
        return self._save(row, state)

    def undo(self, project_id: str, version: int) -> Dict:
        row, _state = self._load(project_id, version)
        edit = self.edits.latest_for_entity("voicebank_project", project_id)
        if edit is not None:
            self.edits.undo_one(edit[0])
            return self.get(project_id)
        with transaction(self.conn):
            previous = self._legacy_revision(project_id)
            if previous is None:
                raise _invalid("nothing-to-undo")
            cur = self.conn.execute("UPDATE voicebank_project SET name=?,state=?,version=version+1,updated_at=? WHERE id=? AND version=?",
                                    (previous["name"], previous["state"], now_iso(), project_id, row["version"]))
            if cur.rowcount != 1:
                self._load(project_id, version)
            self.conn.execute("DELETE FROM voicebank_revision WHERE project_id=? AND version=?", (project_id, previous["version"]))
        return self._changed(project_id, version + 1)

    def _legacy_revision(self, project_id: str):
        return self.conn.execute(
            "SELECT * FROM voicebank_revision WHERE project_id=? ORDER BY version DESC LIMIT 1", (project_id,)
        ).fetchone()

    def _sound(self, asset_id: str, start: float, end: float, memo: Dict | None = None) -> tuple:
        key = ("asset", asset_id)
        cached = memo.get(key) if memo is not None else None
        asset = cached[0] if cached is not None else assets.get(self.conn, asset_id)
        rate = cached[1] if cached is not None else assets.rate_of(self.conn, asset)
        start, end = check_range(start, end, asset["duration"], frame=1 / rate)
        if cached is not None and cached[3].covers(start, end):
            return asset, start, end, *cached[2:]
        ref, window, media = assets.locate(self.conn, self.ws.root, asset, start, end)
        assets.check_media(media)
        if memo is not None:
            memo[key] = (asset, rate, ref, window, media)
        return asset, start, end, ref, window, media

    @staticmethod
    def _sound_fields(asset: Dict, start: float, end: float, window: Any, media: Dict) -> Dict:
        m = Mapping.of(asset["mapping"])
        return {"start": start, "end": end, "sourceRange": [m.to_source(start), m.to_source(end)],
                "fingerprint": _digest([asset["id"], asset["mapping"], assets.measured_as(media, window)])}

    def _clip_text(self, item):
        segments = self.speech.read_segments(item["sourceId"], *item["original"]["sourceRange"])
        if item.get("segmentId"):
            segments = [s for s in segments if s["id"] == item["segmentId"]]
        return " ".join((s["text"] or "").strip() for s in segments).strip()

    def verify_item(self, item: Dict, memo: Dict | None = None) -> tuple:
        asset, a, b, ref, window, media = self._sound(item["assetId"], item["start"], item["end"], memo)
        binding = self._sound_fields(asset, a, b, window, media)
        if binding["fingerprint"] != item["fingerprint"] or binding["sourceRange"] != item["sourceRange"]:
            raise CoreError("voicebank-stale", id=item["id"])
        if (item.get("checkText", True) and item["text"] == item["original"]["text"]
                and self._clip_text(item) != item["original"]["text"]):
            raise CoreError("voicebank-stale", id=item["id"])
        return asset, ref, window, media

    def _stale(self, item: Dict, memo: Dict | None = None) -> bool:
        key = (item["id"], item["start"], item["end"])
        if memo is not None and key in memo:
            return memo[key]
        try:
            self.verify_item(item, memo)
        except CoreError:
            stale = True
        else:
            stale = False
        if memo is not None:
            memo[key] = stale
        return stale

    def _require_samples(self, ids: list[str]) -> None:
        for start in range(0, len(ids), 900):
            part = ids[start:start + 900]
            found = {row[0] for row in self.conn.execute(
                f"SELECT id FROM sample WHERE candidate_state<>2 AND id IN ({','.join('?' * len(part))})", part,
            )}
            for sample_id in part:
                if sample_id not in found:
                    raise CoreError("sample-not-found", id=sample_id)

    def _scope_samples(self, scope: Dict, requested: list[str] | None = None) -> list[str]:
        filters = {k: v for k, v in scope.items() if k != "sampleIds"}
        pinned = scope.get("sampleIds")
        if pinned is not None:
            self._require_samples(pinned)
        if requested is not None:
            self._require_samples(requested)
        if pinned is not None and requested is not None:
            chosen = set(requested)
            explicit = [sample_id for sample_id in pinned if sample_id in chosen]
        else:
            explicit = pinned if pinned is not None else requested
        if explicit is None:
            return self.samples.ids(**filters)
        ids = list(dict.fromkeys(explicit))
        if not ids or not filters:
            return ids
        matches = set(self.samples.ids(**filters))
        return [sample_id for sample_id in ids if sample_id in matches]

    def update(self, p: Dict) -> Dict:
        row, state, name = self._draft(p)
        return self._save(row, state, name)

    def _draft(self, p: Dict) -> tuple[Any, Dict, str | None]:
        row, state = self._load(p["id"], p["version"], writable=True)
        if "scope" in p and p["scope"] != state["scope"]:
            scope = dict(p["scope"])
            sample_filter.where(self.conn, scope)
            if "sampleIds" in scope:
                scope["sampleIds"] = list(dict.fromkeys(scope["sampleIds"]))
                self._require_samples(scope["sampleIds"])
            if scope != state["scope"]:
                state.update(scope=scope, collectionCoverage=None)
        edits = [*p.get("clips", []), *([p["clip"]] if "clip" in p else [])]
        for edit in edits:
            self._update_clip(_item(state["clips"], edit["id"]), edit)
        return row, state, self._name(p["name"]) if "name" in p else None

    def _source_seeds(self, source_id: str):
        asset_id = self.speech.default_track(source_id, source_id)
        if asset_id is None:
            raise _invalid("no-speaking-track")
        asset = assets.get(self.conn, asset_id)
        m = Mapping.of(asset["mapping"])
        for segment in self.speech.read_segments(source_id, m.source_start, m.source_end):
            yield {
                "id": "", "asset_id": asset_id, "source_id": source_id, "people": [],
                "start": m.to_local(max(segment["start"], m.source_start)),
                "end": m.to_local(min(segment["end"], m.source_end)),
                "_segment": segment,
            }

    def selection(self, ids: list[str]) -> Dict:
        ids = self._scope_samples({}, ids)
        if not ids:
            raise _invalid("empty-selection")
        rows = self.samples.rows_by_id(ids)
        memo, clips = {}, []
        for sid in ids:
            if sid not in rows:
                raise CoreError("sample-not-found", id=sid)
            clip = public_clip(self._make_clip(rows[sid], memo))
            # Distinct samples may share the same interval but have different labels.
            clips.append({**clip, "id": sid})
        return {"snapshot": _digest(clips), "clips": clips}

    def selection_plan(self, params: Dict) -> Dict:
        selection = self.selection(params["ids"])
        if selection["snapshot"] != params["snapshot"]:
            raise CoreError("voicebank-export-invalid", reason="stale-selection", id=params["snapshot"])
        by_id = {clip["id"]: clip for clip in selection["clips"]}
        for edit in params["edits"]:
            if edit["id"] not in by_id or edit.get("refresh"):
                raise _invalid("unknown-item")
            self._update_clip(by_id[edit["id"]], edit)
        return {"id": selection["snapshot"], "version": 1, "name": "Corpus",
                "scope": {"sampleIds": list(by_id)}, "clips": selection["clips"]}

    def collect(self, project_id: str, version: int, sample_ids: list[str] | None = None) -> Dict:
        row, state = self._load(project_id, version, writable=True)
        scope = state["scope"]
        source_id = scope.get("sourceId")
        fixed = sample_ids is not None or "sampleIds" in scope
        if sample_ids is None and source_id and scope.keys() == {"sourceId"}:
            seeds = self._source_seeds(source_id)
        else:
            ids = self._scope_samples(scope, sample_ids)
            rows = self.samples.rows_by_id(ids)
            seeds = (rows[i] for i in ids if i in rows)
        seen = {(x["assetId"], x["original"]["start"], x["original"]["end"]) for x in state["clips"]}
        positions = {}
        coverage = {"attempted": 0, "added": 0, "duplicates": 0, "unavailable": 0}
        for seed in seeds:
            coverage["attempted"] += 1
            try:
                clip = self._make_clip(seed, positions)
            except CoreError:
                if fixed:
                    raise
                coverage["unavailable"] += 1
                continue
            key = (clip["assetId"], clip["start"], clip["end"])
            if key in seen:
                coverage["duplicates"] += 1
                continue
            seen.add(key)
            state["clips"].append(clip)
            coverage["added"] += 1
        state["collectionCoverage"] = coverage
        return self._save(row, state)

    def _make_clip(self, seed: Dict, memo: Dict | None = None) -> Dict:
        asset_id, start, end = seed["asset_id"], seed["start"], seed["end"]
        asset, start, end, _ref, window, media = self._sound(asset_id, start, end, memo)
        binding = self._sound_fields(asset, start, end, window, media)
        segment = seed.get("_segment")
        linked = segment
        if linked is None and seed["id"]:
            row = self.conn.execute("SELECT origin FROM sample WHERE id=?", (seed["id"],)).fetchone()
            origin = loads(row[0]) if row is not None and row[0] else {}
            if origin.get("kind") == "segment" and isinstance(origin.get("segment"), str):
                subtitle = self.speech._segment(origin["segment"])
                src_start, src_end = binding["sourceRange"]
                if (subtitle is not None and not subtitle["deleted"] and subtitle["source_id"] == seed["source_id"]
                        and src_start < subtitle["end"] and subtitle["start"] < src_end):
                    linked = subtitle
        segments = [linked] if linked is not None else self.speech.read_segments(seed["source_id"], *binding["sourceRange"])
        people = set(units.speakers(segments))
        if linked is None or not people:
            people.update(p["name"] if isinstance(p, dict) else p for p in seed.get("people", []))
        original = {"start": start, "end": end, "sourceRange": binding["sourceRange"],
                    "text": " ".join((s["text"] or "").strip() for s in segments).strip(),
                    "speaker": next(iter(people)) if len(people) == 1 else ""}
        item = {**binding, **original, "id": _digest([asset_id, start, end])[:24], "sampleId": seed["id"],
                "assetId": asset_id, "sourceId": seed["source_id"], "original": original,
                "excluded": False, "stale": False}
        if linked is not None:
            item["segmentId"] = linked["id"]
        return item

    def _update_clip(self, clip: Dict, edit: Dict) -> None:
        if edit.get("refresh"):
            # Explicitly refresh the transcript only. Keep the selected interval and sound identity.
            clip["text"] = clip["original"]["text"] = self._clip_text(clip)
        for key in ("speaker", "text"):
            if key in edit:
                clip[key] = edit[key].strip()
        if len(clip["speaker"]) > 120 or any(c in clip["speaker"] for c in "/\\|\r\n\x00"):
            raise _invalid("speaker")
        if len(clip["text"]) > 16000 or "\x00" in clip["text"]:
            raise _invalid("text")
        if "excluded" in edit:
            clip["excluded"] = edit["excluded"]
