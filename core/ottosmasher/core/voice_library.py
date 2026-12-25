"""Role voice libraries, versioned cell edits and task-owned suggestions (ARCHITECTURE §4.11)."""

from __future__ import annotations

import hashlib
import math
import os
import sqlite3
from contextlib import closing
from typing import TYPE_CHECKING, Any, Literal, NotRequired, TypedDict

from ..api import types as T

from ..domain.mapping import Mapping
from ..media import wavfile
from ..store.db import connect, transaction
from . import actor, assets as asset_store, voice_handoff
from .clock import new_id, now_iso
from .json_codec import dumps, loads
from .errors import CoreError
from .search_index import speech_keys
from .voice_library_filters import candidate_rank, needs_rescan, passes, ranking_for, validate_filter
from .voice_library_phones import VOWELS, all_pronunciations, grid, removed_target, split
from .voice_library_search import KIND, RESULT_DB
from .pronunciation import Frames, default_fixed, query, resolve


if TYPE_CHECKING:
    from ..store.workspace import Workspace
    from .edits import EditService
    from .exports import ExportService
    from .rhythm import RhythmService
    from .samples import SampleService
    from .scheduler import Scheduler
    from .speech_read import SpeechReader


class StoredTake(TypedDict):
    """Staleness is computed on read, never persisted."""
    id: str
    revision: int
    kind: Literal["raw", "assembled"]
    raw: T.VoiceLibraryRaw | None
    parts: list[T.VoiceLibraryPart]
    actor: str
    session: str | None


class EntryState(TypedDict):
    key: str
    listed: bool
    takes: list[StoredTake]
    excluded: list[T.VoiceLibraryExclusion]
    layouts: NotRequired[dict[str, dict[str, Any]]]
    mergedColors: NotRequired[bool]


def invalid(reason: str) -> CoreError:
    return CoreError("voice-library-invalid", reason=reason)


def _digest(*parts) -> str:
    return hashlib.sha256(dumps(parts).encode()).hexdigest()[:32]


def _version(row: Any, expected: int, identity: str) -> None:
    actual = row["version"] if row else 0
    if expected != actual:
        raise CoreError("voice-library-changed", id=identity, expected=expected, actual=actual)


def _required(row, identity):
    if row is None:
        raise CoreError("voice-library-not-found", id=identity)
    return row


def _empty(key: str) -> EntryState:
    return {"key": key, "listed": False, "takes": [], "excluded": []}


def _character(value):
    value = value.strip() if value else None
    if value is not None and (not value.startswith("character:") or not value[10:]):
        raise invalid("role")
    return value


def _public_role(row: sqlite3.Row) -> T.VoiceLibraryRole:
    state = loads(row["state"])
    return {"id": row["id"], "version": row["version"],
            **{k: state[k] for k in ("name", "character", "scope", "archived")}}


def _search_cut(data: str) -> T.VoiceLibraryRaw:
    raw = loads(data)
    # Older search snapshots used onset as a placeholder. Only seed unsaved
    # candidates here. An equal pair in a retained take is a valid edit.
    if raw.get("fixed") in (None, raw["onset"]):
        raw["fixed"] = default_fixed(raw["onset"], raw["end"])
    return raw


def _recordings(state: EntryState) -> EntryState:
    # Three-marker builds let edits move past the unused fixed point.
    # Repair only the read snapshot, preserving every usable manual mark.
    for take in state["takes"]:
        for item in ([take] if take["raw"] else take["parts"]):
            raw = item["raw"]
            if raw.get("fixed") is None or not raw["onset"] <= raw["fixed"] < raw["end"]:
                raw["fixed"] = default_fixed(raw["onset"], raw["end"])
                if item.get("marks") and "fixed" in item["marks"]:
                    item["marks"]["fixed"] = raw["fixed"]
    # Old colors shared one take list. Keep memberships, anchors and per-color
    # exclusions in storage for undo, without extending a local exclusion to all takes.
    if state.get("layouts") and "mergedColors" not in state:
        state["listed"] |= any(layout["listed"] for layout in state["layouts"].values())
        state["mergedColors"] = True
    if removed_target(state["key"]):
        state["listed"] = False
    return state


def _filters(p):
    defaults = validate_filter(p.get("filter", {}))
    overrides = p.get("cellFilters", {})
    if len(overrides) > 2500:
        raise invalid("search-options")
    for key, settings in overrides.items():
        split(key)
        validate_filter(settings)
    return defaults, overrides


class VoiceLibrary:
    def __init__(self, conn: sqlite3.Connection, ws: Workspace, jobs: Scheduler, samples: SampleService,
                 speech: SpeechReader, rhythm: RhythmService, edits: EditService) -> None:
        self.conn, self.ws, self.jobs = conn, ws, jobs
        self.samples, self.speech, self.rhythm, self.edits = samples, speech, rhythm, edits
        self._last_mix = None

    def _role(self, role_id: str, writable: bool = False) -> T.VoiceLibraryRole:
        row = _required(self.conn.execute("SELECT * FROM voice_library_role WHERE id=?", (role_id,)).fetchone(), role_id)
        role = _public_role(row)
        if writable and role["archived"]:
            raise invalid("archived")
        return role

    def _entry(self, role_id: str, key: str) -> tuple[str, sqlite3.Row | None, EntryState]:
        split(key)
        identity = _digest(role_id, key)
        row = self.conn.execute("SELECT * FROM voice_library_entry WHERE id=?", (identity,)).fetchone()
        state = loads(row["state"]) if row else _empty(key)
        return identity, row, _recordings(state)

    def _record(self, take: StoredTake) -> T.VoiceLibraryTake:
        public = {k: v for k, v in take.items() if k not in ("memberships", "anchor", "universal")}
        return {**public, "stale": self._stale(take)}

    def roles(self) -> list[T.VoiceLibraryRole]:
        return [_public_role(r) for r in self.conn.execute("SELECT * FROM voice_library_role ORDER BY updated_at DESC,id")]

    def create(self, p: T.VoiceLibraryCreate) -> T.VoiceLibraryRole:
        name, character = p["name"].strip(), _character(p.get("character"))
        if not 0 < len(name) <= 120:
            raise invalid("role")
        scope = p.get("scope", {})
        self._scope(scope)
        role_id, now = new_id(), now_iso()
        state = {"name": name, "character": character, "scope": scope, "archived": False}
        self.conn.execute("INSERT INTO voice_library_role(id,state,created_at,updated_at) VALUES (?,?,?,?)",
                          (role_id, dumps(state), now, now))
        return self._role(role_id)

    def update_role(self, p: T.VoiceLibraryUpdateRole) -> T.VoiceLibraryRole:
        role = self._role(p["id"])
        _version(role, p["version"], p["id"])
        state = loads(self.conn.execute("SELECT state FROM voice_library_role WHERE id=?", (role["id"],)).fetchone()[0])
        if "character" in p:
            state["character"] = _character(p["character"])
        if "scope" in p:
            self._scope(p["scope"])
            state["scope"] = p["scope"]
        if "archived" in p:
            state["archived"] = p["archived"]
        self._save("voice_library_role", role["id"], role["version"], state, role["name"])
        return self._role(role["id"])

    def delete_role(self, p: T.VoiceLibraryRoleVersion) -> None:
        rid = p["id"]
        with transaction(self.conn):
            role = self._role(rid)
            _version(role, p["version"], rid)
            if not role["archived"]:
                raise invalid("not-archived")
            if self.conn.execute(
                """SELECT 1 FROM job WHERE status IN ('queued','running')
                   AND json_extract(affects,'$.voiceLibrary[0]')=? LIMIT 1""", (rid,),
            ).fetchone():
                raise CoreError("voice-library-busy")
            # _save records one entity per edit. Delete undo pairs together before
            # dropping the entries that identify this role's history.
            self.conn.execute(
                """DELETE FROM edit WHERE id IN (
                     SELECT edit_id FROM edit_change
                     WHERE (entity='voice_library_role' AND entity_id=?)
                        OR (entity='voice_library_entry' AND entity_id IN
                            (SELECT id FROM voice_library_entry WHERE role_id=?))
                   )""", (rid, rid),
            )
            self.conn.execute("DELETE FROM ui_state WHERE page=?", (f"voiceLibrary.{rid}",))
            self.conn.execute("DELETE FROM voice_library_entry WHERE role_id=?", (rid,))
            self.conn.execute("DELETE FROM voice_library_role WHERE id=?", (rid,))

    def _scope(self, scope):
        exact = scope.get("sampleIds")
        filters = scope.get("filters", {})
        if exact is not None:
            exact = list(dict.fromkeys(exact))
            if not filters:
                available = self.samples.rows_by_id(exact)
                return [sid for sid in exact if sid in available]
        ids = self.samples.ids(**filters)
        if exact is None:
            return ids
        matches = set(ids)
        return [sid for sid in exact if sid in matches]

    def _job_rows(self, role_id):
        return self.conn.execute(
            """SELECT id,status,json_extract(otto_text(params),'$.mode') AS mode,json_extract(otto_text(params),'$.keys') AS keys,
                       json_extract(otto_text(params),'$.options') AS options,json_extract(otto_text(params),'$.scope') AS scope,
                       json_extract(otto_text(params),'$.groups') AS groups_,json_extract(otto_text(params),'$.unified') AS unified
                FROM job WHERE kind=? AND json_extract(affects,'$.voiceLibrary[0]')=?
                  ORDER BY rowid DESC""",
            (KIND, role_id),
        )

    def _searches(self, role_id, only=None):
        # Row order is submission order. A later refresh cannot be displaced by
        # a slower old job. Keep showing completed results during a rescan.
        current, pending, local, presearch, legacy = {}, {}, {}, {}, {}
        for job in self._job_rows(role_id):
            if job["status"] not in ("succeeded", "running", "queued"):
                continue
            if only and only not in loads(job["keys"]):
                continue
            groups = loads(job["groups_"]) if job["groups_"] else [
                dict(keys=loads(job["keys"]), scope=loads(job["scope"]), options=loads(job["options"]))]
            for group in groups:
                group["options"].pop("octaveSize", None)
                item = dict(id=job["id"], status=job["status"], options=group["options"], scope=group["scope"])
                for key in group["keys"]:
                    if only and key != only:
                        continue
                    (local if job["mode"] == "local" else presearch).setdefault(key, item)
                    if key in current:
                        continue
                    if job["status"] != "succeeded":
                        pending.setdefault(key, item)
                    elif job["unified"] or job["mode"] == "local":
                        current[key] = item
                    else:
                        legacy.setdefault(key, item)
        # Before unified searches, local snapshots had precedence over presearch.
        for key, item in legacy.items():
            current.setdefault(key, item)
        return current, pending, local, presearch

    def overview(self, role_id: str, p: T.VoiceLibraryOverviewParams | None = None) -> T.VoiceLibraryOverview:
        role = self._role(role_id)
        defaults, overrides = _filters(p or {})
        rows = self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=?", (role_id,))
        states = [_recordings(loads(row["state"])) for row in rows]
        entries = {s["key"]: {
            "key": s["key"], "listed": s["listed"], "raw": sum(t["kind"] == "raw" for t in s["takes"]),
            "assembled": sum(t["kind"] == "assembled" for t in s["takes"]), "suggestions": 0,
        } for s in states}
        current, pending, _, _ = self._searches(role_id)
        hidden = {s["key"]: {x["id"] for x in s["excluded"]} | {t["raw"]["id"] for t in s["takes"] if t["raw"]} for s in states}
        sources = {k: v["id"] for k, v in current.items() if not removed_target(k)}
        for jid in set(sources.values()):
            path = self.jobs.jobs_dir / jid / RESULT_DB
            if not path.is_file():
                continue
            with closing(connect(path, readonly=True)) as db:
                def visible(key, identity, data):
                    if jid != sources.get(key) or identity in hidden.get(key, ()):
                        return False
                    base = defaults if "filter" in (p or {}) else current[key]["options"]
                    return passes(loads(data), key, overrides.get(key, base))
                db.create_function("visible", 3, visible, deterministic=True)
                for key, n in db.execute("SELECT entry,COUNT(*) FROM candidate WHERE visible(entry,id,data) GROUP BY entry"):
                    row = entries.setdefault(key, {"key": key, "listed": False, "raw": 0, "assembled": 0, "suggestions": 0})
                    row["suggestions"] = n
        return {"role": role, "searched": list(current), "pending": list(pending),
                "grid": grid(s["key"] for s in states if s["listed"] and ">" not in s["key"]), "entries": list(entries.values())}

    def entry(self, role_id: str, key: str) -> T.VoiceLibraryEntry:
        self._role(role_id)
        identity, row, state = self._entry(role_id, key)
        current, pending, local, presearch = self._searches(role_id, key)
        return {"id": identity, "version": row["version"] if row else 0, "key": key, "listed": state["listed"],
                "takes": [self._record(t) for t in state["takes"]], "excluded": state["excluded"],
                "current": current.get(key), "pending": pending.get(key),
                "local": local.get(key), "presearch": presearch.get(key)}

    def _pronunciation_ids(self, scope):
        # Resolve the person on the occurrence itself. A multi-speaker or
        # wide sample may not have a single sample-level character tag.
        filters = scope.get("filters") or {}
        tags = filters.get("tags") or {}
        facets = tags.get("facets", [])
        if any(f["facet"] == "person" for f in facets):
            other = [f for f in facets if f["facet"] != "person"]
            filters = filters | {"tags": tags | {"facets": other}}
        return self._scope(scope | {"filters": filters})

    def pronunciation(self, p: T.PronunciationParams) -> T.JobSummary:
        role = self._role(p["roleId"]) if "roleId" in p else {}
        scope = p.get("scope", role.get("scope", {}))
        character = role.get("character") or _character(p.get("character"))
        if role and p.get("saveResult"):
            raise invalid("scope")
        sequence = query(p)
        ids = self._pronunciation_ids(scope)
        frozen = {sid: key[0] for sid, key in speech_keys(self.conn, ids, full_range=True).items()}
        return self.jobs.submit("search.pronunciation", {
            "roleId": role.get("id"), "character": character, "scope": scope, "samples": frozen,
            "fixedQuery": p if p.get("saveResult") else None,
            "keys": [], "options": {"sequence": sequence}, "db": str(self.ws.db_path),
        }, affects={})

    def _pronunciation_job(self, job_id):
        row = self.conn.execute("SELECT params,result FROM job WHERE id=? AND kind='search.pronunciation' AND status='succeeded'", (job_id,)).fetchone()
        path = self.jobs.jobs_dir / job_id / RESULT_DB
        if not row or not path.is_file():
            raise invalid("search-result")
        return row, closing(connect(path, readonly=True))

    def pronunciation_results(self, p: T.PronunciationPageParams) -> T.PronunciationPage:
        offset, limit = p.get("offset", 0), p.get("limit", 20)
        if offset < 0 or not 1 <= limit <= 100:
            raise invalid("page")
        job, result = self._pronunciation_job(p["jobId"])
        with result as db:
            count = db.execute("SELECT count(DISTINCT bucket) FROM hit").fetchone()[0]
            buckets = db.execute("SELECT bucket FROM hit GROUP BY bucket ORDER BY min(rank),bucket LIMIT ? OFFSET ?", (limit, offset))
            rows = [{"hits": [loads(row[0])["hit"] for row in db.execute(
                "SELECT data FROM hit WHERE bucket=? ORDER BY rank,id", (b[0],))]} for b in buckets]
        return {"rows": rows, "count": count, "coverage": loads(job["result"])["coverage"]}

    def pronunciation_clip(self, p: T.PronunciationRef, *, role_id: str | None = None, key: str | None = None) -> T.VoiceLibraryRaw:
        job, result = self._pronunciation_job(p["jobId"])
        with result as db:
            data = db.execute("SELECT data FROM hit WHERE id=?", (p["hitId"],)).fetchone()
        if not data or role_id and loads(job["params"])["roleId"] != role_id:
            raise invalid("search-result")
        raw = resolve(loads(data[0]), p["cut"], key)
        self._validate_candidate(raw, media=True)
        return raw

    def search(self, p: T.VoiceLibrarySearch) -> T.JobSummary:
        role = self._role(p["roleId"], writable=True)
        prior = None
        if job_id := p.get("fromJobId"):
            row = self.conn.execute("SELECT params,status FROM job WHERE id=? AND kind=?", (job_id, KIND)).fetchone()
            prior = loads(_required(row, job_id)["params"])
            if prior["roleId"] != role["id"] or row["status"] != "succeeded" or p.get("batch"):
                raise invalid("search-result")
            p = {"mode": prior["mode"], "keys": prior["keys"]} | p
        mode = p.get("mode", "local" if p.get("keys") else "pronunciations")
        if mode == "local" and not p.get("keys"):
            raise invalid("entry")
        batch = p.get("batch", "initialize" if not prior and not p.get("keys") else None)
        if batch == "refresh" and ("scope" in p or "options" in p):
            raise invalid("search-options")
        current, pending = self._searches(role["id"])[:2] if batch else ({}, {})
        if "keys" in p:
            keys = list(dict.fromkeys(p["keys"]))
            if not keys or prior and not set(keys).issubset(prior["keys"]):
                raise invalid("entry")
        elif batch == "refresh":
            keys = [key for key in current if (">" in key) == (mode == "transitions")]
        else:
            custom = [loads(row[0])["key"] for row in self.conn.execute(
                "SELECT state FROM voice_library_entry WHERE role_id=?", (role["id"],))]
            targets = list(dict.fromkeys([*all_pronunciations(), *(k for k in custom if ">" not in k and k != "cl")]))
            keys = targets if mode != "transitions" else list(dict.fromkeys([
                *(f"{v}>{key}" for v in VOWELS for key in targets), *(k for k in custom if ">" in k)]))
        # Old search snapshots and custom entries may still refer to retired cells.
        if "keys" not in p:
            keys = [key for key in keys if not removed_target(key)]
        if len(keys) > 2500:
            raise invalid("entry")
        grouped = {}
        prior_by_key = {k: group for group in (prior or {}).get("groups", []) for k in group["keys"]}
        for key in keys:
            split(key)
            if batch and (key in pending or (key in current) != (batch == "refresh")):
                continue
            original = current.get(key) or prior_by_key.get(key) or prior or {}
            scope = p.get("scope", original.get("scope", role["scope"]))
            options = dict(p.get("options", original.get("options", {})))
            options.pop("octaveSize", None)
            validate_filter(options)
            group = grouped.setdefault(dumps([scope, options]), dict(scope=scope, options=options, keys=[]))
            group["keys"].append(key)

        # A refresh with different per-cell scopes is one job. Freeze and scan
        # once per distinct set of conditions; keep sample maps out of the UI metadata.
        groups = list(grouped.values())
        scans = []
        for group in groups:
            ids = self._pronunciation_ids(group["scope"])
            scans.append({sid: key[0] for sid, key in speech_keys(self.conn, ids, full_range=True).items()})
        params = dict(roleId=role["id"], character=role["character"], mode=mode, unified=True,
                      keys=[k for g in groups for k in g["keys"]], db=str(self.ws.db_path))
        if len(groups) == 1:
            params.update(groups[0], samples=scans[0])
        else:
            params.update(groups=groups, scans=scans, options={}, scope={}, samples={})
        return self.jobs.submit(KIND, params, affects={"voiceLibrary": [role["id"]]})

    def _result(self, role_id, job_id, key):
        job = self.conn.execute("SELECT status,params,result FROM job WHERE id=? AND kind=?", (job_id, KIND)).fetchone()
        p = loads(_required(job, job_id)["params"])
        if p["roleId"] != role_id or key not in p["keys"] or job["status"] != "succeeded":
            raise invalid("search-result")
        return job, self.jobs.jobs_dir / job_id / RESULT_DB

    def results(self, p: T.VoiceLibraryResultParams) -> T.VoiceLibraryResults:
        key, role_id = p["key"], p["roleId"]
        self._role(role_id)
        _, _, state = self._entry(role_id, key)
        job, path = self._result(role_id, p["jobId"], key)
        offset, limit = p.get("offset", 0), p.get("limit", 5)
        if offset < 0 or not 1 <= limit <= 100:
            raise invalid("page")
        excluded = {x["id"] for x in state["excluded"]}
        retained = {t["raw"]["id"] for t in state["takes"] if t["raw"]}
        params = loads(job["params"])
        group_index = next((i for i, g in enumerate(params.get("groups", [])) if key in g["keys"]), None)
        options = params["options"] if group_index is None else params["groups"][group_index]["options"]
        settings = validate_filter(p.get("filter", options))
        previous = validate_filter(p["previousFilter"]) if "previousFilter" in p else None
        result = loads(job["result"])
        hidden = excluded | retained
        coverage = result["coverage"] if group_index is None else result["groupCoverage"][group_index]
        selected = None
        with closing(connect(path, readonly=True)) as db:
            db.create_function("unreviewed", 1, lambda id_: id_ not in hidden, deterministic=True)
            db.create_function("fits", 1, lambda data: passes(loads(data), key, settings), deterministic=True)
            where = "FROM candidate WHERE entry=? AND unreviewed(id)"
            total, count = db.execute(f"SELECT count(*),count(*) FILTER (WHERE fits(data)) {where}", (key,)).fetchone()
            # The default order is already indexed. Other sorts must cover all matches before paging.
            ordering = "rank"
            if not result.get("contextPool") or ranking_for(settings) != "duration":
                voiced = split(key)[0][-1] in (*VOWELS, "N")
                db.create_function("ordering", 1, lambda data: candidate_rank(loads(data), settings, voiced=voiced),
                                   deterministic=True)
                ordering = "ordering(data)"
            rows = db.execute(f"SELECT data {where} AND fits(data) ORDER BY {ordering},id LIMIT ? OFFSET ?", (key, limit, offset))
            items = [_search_cut(row[0]) for row in rows]
            filtered = total - count
            if not result.get("contextPool"):
                old = db.execute("SELECT count FROM filtered WHERE entry=?", (key,)).fetchone()
                filtered += old[0] if old else 0
            if p.get("selected") and p["selected"] not in hidden:
                row = db.execute("SELECT data FROM candidate WHERE entry=? AND id=?", (key, p["selected"])).fetchone()
                selected = _search_cut(row[0]) if row else None
        response = {"items": items, "count": count, "filtered": filtered, "coverage": coverage}
        if "selected" in p:
            response.update(selected=selected, outsideFilter=selected is not None and not passes(selected, key, settings))
        if "filter" in p:
            response["retainedMatching"] = sum(
                take["raw"] is not None and passes(take["raw"], key, settings) for take in state["takes"]
            )
        if previous is not None:
            response["newlyVisible"] = [raw["id"] for raw in items
                                        if not passes(raw, key, previous)]
        if needs_rescan(key, settings, options, result):
            response["needsRescan"] = True
        return response

    def _candidate(self, role_id: str, key: str, ref: T.VoiceLibraryCandidate) -> T.VoiceLibraryRaw:
        _, path = self._result(role_id, ref["jobId"], key)
        with closing(connect(path, readonly=True)) as db:
            row = db.execute("SELECT data FROM candidate WHERE entry=? AND id=?", (key, ref["candidateId"])).fetchone()
        raw = _search_cut(_required(row, ref["candidateId"])[0])
        self._validate_candidate(raw)
        return raw

    def manual(self, p: T.VoiceLibraryManual) -> T.VoiceLibraryRaw:
        raw = self._manual(p)
        self._validate_candidate(raw)
        return raw

    def _manual(self, p: T.VoiceLibraryManual) -> T.VoiceLibraryRaw:
        sample_id = p.get("sampleId")
        if bool(sample_id) == bool(p.get("assetId")):
            raise invalid("source")
        sample = _required(self.samples.rows_by_id([sample_id]).get(sample_id), sample_id) if sample_id else None
        asset_id = sample["asset_id"] if sample else p.get("assetId")
        asset = _required(self.conn.execute("SELECT * FROM sound_asset WHERE id=?", (asset_id,)).fetchone(), asset_id)
        start, end = p["start"], p["end"]
        lo, hi = (sample["start"], sample["end"]) if sample else (0, asset["duration"])
        if not lo <= start < end <= hi:
            raise invalid("range")
        if p.get("sourceVersion") != (sample["version"] if sample else asset["version"]):
            raise CoreError("voice-library-stale", id=sample_id or asset_id)
        mapping = Mapping.of(loads(asset["mapping"]))
        onset = p.get("onset", start)
        return {"id": _digest(asset_id, start, end), "assetId": asset_id, "assetVersion": asset["version"],
                "sampleId": sample_id, "sampleVersion": sample["version"] if sample else None,
                "start": start, "end": end, "onset": onset, "fixed": p.get("fixed", default_fixed(onset, end)),
                "contextStart": lo if sample else max(0, start - 0.5), "contextEnd": hi if sample else min(hi, end + 0.5),
                "sourceId": asset["source_id"], "sourceStart": mapping.to_source(start), "sourceEnd": mapping.to_source(end),
                "runId": None, "indexKey": None, "name": (sample or {}).get("name", asset["stem_name"] or asset_id),
                "midi": None, "spread": None, "effectiveMs": (end-start)*1000, "evidence": "manual"}

    def _take_key(self, raw: T.VoiceLibraryRaw, *, check_media: bool = False) -> str:
        """收藏只绑定实际声音和映射，原采样与标注版本保留作出处（DECISIONS §13）。"""
        asset = asset_store.get(self.conn, raw["assetId"])
        _, win, media = asset_store.locate(self.conn, self.ws.root, asset, raw["start"], raw["end"])
        if check_media:
            asset_store.check_media(media)
        return _digest(asset["id"], asset["mapping"], asset_store.measured_as(media, win))

    def _validate_raw(self, raw: T.VoiceLibraryRaw, *, retained: bool) -> sqlite3.Row:
        asset = self.conn.execute("SELECT version,duration,content_id FROM sound_asset WHERE id=?", (raw["assetId"],)).fetchone()
        if not asset or (not (retained and raw.get("soundKey")) and asset["version"] != raw["assetVersion"]):
            raise CoreError("voice-library-stale", id=raw["id"])
        if not 0 <= raw["start"] <= raw["onset"] <= raw["fixed"] < raw["end"] <= asset["duration"]:
            raise invalid("markers")
        return asset

    def validate_retained(self, raw: T.VoiceLibraryRaw, *, media: bool = False) -> None:
        self._validate_raw(raw, retained=True)
        key = self._take_key(raw, check_media=media)
        if raw.get("soundKey", key) != key:
            raise CoreError("voice-library-stale", id=raw["id"])

    def _check_media(self, raw: T.VoiceLibraryRaw) -> None:
        track = asset_store.get(self.conn, raw["assetId"])
        _, _, file = asset_store.locate(self.conn, self.ws.root, track, raw["start"], raw["end"])
        asset_store.check_media(file)

    def _validate_candidate(self, raw: T.VoiceLibraryRaw, *, media: bool = False) -> None:
        asset = self._validate_raw(raw, retained=False)
        if media:
            self._check_media(raw)
        if raw.get("runId") and not self.conn.execute(
            "SELECT 1 FROM phoneme_current WHERE enabled=1 AND id=? AND content_id=?",
            (raw["runId"], asset["content_id"]),
        ).fetchone():
            raise CoreError("voice-library-stale", id=raw["id"])
        if raw["sampleId"]:
            sample = self.samples.rows_by_id([raw["sampleId"]]).get(raw["sampleId"])
            # 已索引的录音按声音、范围和标注版本检查。星标等整理动作不改变这些输入。
            if not sample or (not raw["indexKey"] and sample["version"] != raw["sampleVersion"]):
                raise CoreError("voice-library-stale", id=raw["id"])
            if raw["indexKey"]:
                k = speech_keys(self.conn, [raw["sampleId"]], full_range=True).get(raw["sampleId"])
                if k is None or k[0] != raw["indexKey"]:
                    raise CoreError("voice-library-stale", id=raw["id"])

    def _stale(self, take: StoredTake) -> bool:
        try:
            if take["raw"]:
                self.validate_retained(take["raw"])
            else:
                for part in take["parts"]:
                    self.validate_retained(part["raw"])
            return False
        except CoreError:
            return True

    def _marks(self, raw: T.VoiceLibraryRaw, marks: T.VoiceLibraryMarks, *, retained: bool = True) -> T.VoiceLibraryRaw:
        updated = raw | marks
        if "fixed" not in marks and not updated["onset"] <= updated["fixed"] < updated["end"]:
            updated["fixed"] = max(updated["onset"], min(updated["fixed"], updated["end"] - 0.001))
        if retained:
            self.validate_retained(updated, media=True)
        else:
            self._validate_raw(updated, retained=False)
            self._check_media(updated)
        mapping = Mapping.of(loads(self.conn.execute("SELECT mapping FROM sound_asset WHERE id=?", (raw["assetId"],)).fetchone()[0]))
        updated.update(sourceStart=mapping.to_source(updated["start"]), sourceEnd=mapping.to_source(updated["end"]))
        return updated

    def _recut(self, key: str, raw: T.VoiceLibraryRaw, marks: T.VoiceLibraryMarks) -> T.VoiceLibraryRaw:
        updated = self._marks(raw, marks)
        phones, front = split(key)
        is_voiced = phones[-1] in (*VOWELS, "N")
        start = updated["onset"] if is_voiced else updated["start"]
        end = updated["onset"] if front and not is_voiced else updated["end"]
        changed = any(raw[mark] != updated[mark] for mark in ("start", "end", "onset"))
        if (changed or raw["evidence"] == "manual") and (is_voiced or front):
            frames = Frames(self.speech, raw["assetId"], updated["start"], updated["end"])
            midi, spread = frames.pitch(start, end)
            updated.update(midi=midi, spread=spread)
            if is_voiced:
                updated["voicedRun"] = frames.voiced_run(start, end)
        if changed or raw["evidence"] == "manual":
            duration_start = updated["onset"] if front and not is_voiced else start
            updated["effectiveMs"] = (updated["end"] - duration_start) * 1000
        return updated

    def components(self, role_id: str) -> list[T.VoiceLibraryComponent]:
        self._role(role_id)
        rows = self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=?", (role_id,))
        return [{"key": s["key"], "take": self._record(t)}
                for row in rows for s in (_recordings(loads(row["state"])),) for t in s["takes"] if t["raw"]]

    def _parts(self, role_id: str, refs: list[T.VoiceLibraryPartRef]) -> list[T.VoiceLibraryPart]:
        if not 2 <= len(refs) <= 8:
            raise invalid("parts")
        parts = []
        for ref in refs:
            _, _, state = self._entry(role_id, ref["key"])
            take = _required(next((t for t in state["takes"] if t["id"] == ref["takeId"]), None), ref["takeId"])
            _version({"version": take["revision"]}, ref["revision"], take["id"])
            if not take["raw"] or abs(ref.get("gainDb", 0)) > 24 or not 0 <= ref.get("joinMs", 0) <= 100:
                raise invalid("parts")
            raw = self._marks(take["raw"], ref.get("marks", {}))
            parts.append({**ref, "raw": raw})
        return parts

    def _save(self, entity, identity, version, state, name):
        self.edits.apply({"label": {"code": "voice-library-edit", "args": {"name": name}}, "ops": [
            {"entity": entity, "id": identity, "version": version, "fields": {"state": state}},
        ]}, internal=True)

    def edit(self, p: T.VoiceLibraryEdit) -> T.VoiceLibraryEntry:
        role_id, key = p["roleId"], p["key"]
        self._role(role_id, writable=True)
        identity, row, state = self._entry(role_id, key)
        _version(row, p["version"], identity)
        op = p["op"]
        take = next((t for t in state["takes"] if t["id"] == p.get("takeId")), None)
        if op in ("adopt", "add", "assemble"):
            self._add(state, p)
        elif op == "list":
            if p.get("listed", True) and removed_target(key):
                raise invalid("entry")
            state["listed"] = p.get("listed", True)
        elif op in ("exclude", "restore"):
            candidate = p.get("candidate")
            if op == "exclude":
                if candidate is None:
                    raise invalid("recording")
                raw = self._candidate(role_id, key, candidate)
                if not any(x["id"] == raw["id"] for x in state["excluded"]):
                    kind, session = actor.current(self.conn)
                    state["excluded"].append({k: raw[k] for k in ("id", "name", "assetId", "sourceStart", "sourceEnd")} |
                                             {"actor": kind, "session": session})
            else:
                state["excluded"] = [x for x in state["excluded"] if x["id"] != p.get("excludedId")]
        else:
            _required(take, p.get("takeId", ""))
            if op == "remove":
                state["takes"].remove(take)
            elif op == "revise":
                if take["raw"]:
                    take["raw"] = self._recut(key, take["raw"], p.get("marks", {}))
                else:
                    take["parts"] = self._parts(role_id, p.get("parts", []))
                take["revision"] = row["version"] + 1
                take["actor"], take["session"] = actor.current(self.conn)
            else:
                raise invalid("entry")
        if row is None:
            now = now_iso()
            self.conn.execute("INSERT INTO voice_library_entry(id,role_id,state,created_at,updated_at) VALUES (?,?,?,?,?)",
                              (identity, role_id, dumps(_empty(key)), now, now))
        self._save("voice_library_entry", identity, row["version"] if row else 1, state, key)
        return self.entry(role_id, key)

    def _add(self, state: EntryState, p: T.VoiceLibraryEdit) -> None:
        op, role_id, key = p["op"], p["roleId"], p["key"]
        target, _ = split(key)
        if any(phone in (*VOWELS, "N") for phone in target[:-1]):
            raise invalid("single-target")
        raw = None
        if op == "adopt":
            if bool(p.get("candidate")) == bool(p.get("pronunciation")):
                raise invalid("recording")
            if "pronunciation" in p:
                raw = self.pronunciation_clip(p["pronunciation"], role_id=role_id, key=key)
            else:
                raw = self._candidate(role_id, key, p["candidate"])
        if op == "add":
            if "manual" not in p:
                raise invalid("recording")
            raw = self._manual(p["manual"])
        parts = self._parts(role_id, p.get("parts", [])) if op == "assemble" else []
        if raw:
            raw = self._recut(key, raw, p.get("marks", {}))
            raw["soundKey"] = self._take_key(raw)
            if any(x["id"] == raw["id"] for x in state["excluded"]):
                raise invalid("excluded")
            if any(t["raw"] and t["raw"]["id"] == raw["id"] for t in state["takes"]):
                raise invalid("duplicate")
        kind, session = actor.current(self.conn)
        state["takes"].append({"id": new_id(), "revision": 1, "kind": "raw" if raw else "assembled", "raw": raw,
                               "parts": parts, "actor": kind, "session": session})
        state["listed"] = True

    def undo(self, p: T.VoiceLibraryVersion) -> T.VoiceLibraryEntry:
        role_id, key = p["roleId"], p["key"]
        self._role(role_id, writable=True)
        identity, row, _ = self._entry(role_id, key)
        _version(row, p["version"], identity)
        edit = self.edits.latest_for_entity("voice_library_entry", identity)
        if edit:
            self.edits.undo_one(edit[0])
        return self.entry(role_id, key)

    def retained(self, p: T.VoiceRetainedParams) -> list[T.VoiceLibraryTake]:
        settings = validate_filter(p.get("filter", {}))
        key = p["key"]
        target = p.get("targetMidi")
        if target is not None and not 0 <= target <= 127:
            raise invalid("search-options")
        takes = self.entry(p["roleId"], key)["takes"]
        items = [t for t in takes if not settings or t["raw"] and passes(t["raw"], key, settings, retained=True)]
        if target is not None:
            def distance(t):
                pitch = (t["raw"] or {}).get("midi")
                return abs(target - pitch) if pitch is not None else math.inf
            items.sort(key=distance)
        return items

    def export_utau(self, p: T.VoiceLibraryExportUtau) -> T.JobSummary:
        from ..jobs.voicebank_export import freeze_audio

        role = self._role(p["id"])
        _version(role, p["version"], role["id"])
        name = p.get("name", role["name"]).strip()
        try:
            if not 0 < len(name) <= 120 or any(c in name for c in "\r\n\0") or name.encode("cp932").decode("cp932") != name:
                raise invalid("utau-name")
        except UnicodeError as exc:
            raise invalid("utau-name") from exc
        takes, counts, sources = [], {}, set()
        rows = self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=? ORDER BY id", (role["id"],))
        for row in rows:
            cell = _recordings(loads(row["state"]))
            key = cell["key"]
            base = " ".join({"N": "\u3093", "cl": "\u3063"}.get(s, s.replace(".", "")) for s in key.split(">"))
            for take in cell["takes"]:
                counts[base] = counts.get(base, 0) + 1
                parts = []
                for part in ([take] if take["raw"] else take["parts"]):
                    raw = part["raw"]
                    self.validate_retained(raw, media=True)
                    sources.add(raw["sourceId"])
                    bounds = {k: raw[k] for k in ("id", "assetId", "start", "onset", "fixed", "end")}
                    parts.append(dict(**bounds, gainDb=part.get("gainDb", 0), joinMs=part.get("joinMs", 0),
                                      audio=freeze_audio(self.conn, self.ws, raw)))
                alias = base if counts[base] == 1 else f"{base}{counts[base]}"
                takes.append(dict(key=key, alias=alias, takeId=take["id"],
                                  revision=take["revision"], parts=parts))
        if not takes:
            raise invalid("empty-export")
        return self.jobs.submit("voiceLibrary.exportUtau",
                                dict(roleId=role["id"], name=name, takes=takes, cache=str(self.ws.data / "Cache")),
                                affects={"source": sorted(sources), "voiceLibrary": [role["id"]]})

    def handoff(self, p: T.VoiceHandoffParams) -> T.VoiceHandoff:
        cell = self.entry(p["roleId"], p["key"])
        _version(cell, p["version"], cell["id"])
        by_id = {t["id"]: t for t in cell["takes"]}
        chosen = []
        for ref in p["takes"]:
            take = _required(by_id.pop(ref["takeId"], None), ref["takeId"])
            _version({"version": take["revision"]}, ref["revision"], take["id"])
            chosen.append((take, ref.get("adjustMs", 0)))
        return voice_handoff.export(self, p["roleId"], p["key"], chosen)

    def _recording(self, p: T.VoiceLibraryAudition) -> tuple[T.VoiceLibraryRole, T.VoiceLibraryRaw | None, list[T.VoiceLibraryPart]]:
        role_id, key = p["roleId"], p["key"]
        role = self._role(role_id)
        if sum(bool(p.get(field)) for field in ("candidate", "manual", "parts", "takeId")) != 1:
            raise invalid("recording")
        raw, parts = None, []
        if p.get("candidate"):
            raw = self._candidate(role_id, key, p["candidate"])
        elif p.get("manual"):
            raw = self._manual(p["manual"])
        elif p.get("parts"):
            parts = self._parts(role_id, p["parts"])
        elif p.get("takeId"):
            _, _, state = self._entry(role_id, key)
            take = _required(next((t for t in state["takes"] if t["id"] == p["takeId"]), None), p["takeId"])
            if "revision" in p:
                _version({"version": take["revision"]}, p["revision"], take["id"])
            raw, parts = take["raw"], take["parts"]
        else:
            raise invalid("recording")
        if "revision" in p and not p.get("takeId"):
            raise invalid("recording")
        return role, raw, parts

    def export_wav(self, p: T.VoiceLibraryExportWav, exports: ExportService) -> T.VoiceLibraryWav:
        from ..algo.flatten import note_name
        from .exports import processing_label, track_label

        ref = p["recording"]
        if ref.get("mode", "cut") != "cut":
            raise invalid("recording")
        role, raw, parts = self._recording(ref)
        words = p.get("words", {})
        name = ref["key"].replace(".", "").replace(">", "-") + "_" + role["name"]
        if raw:
            if candidate := ref.get("candidate"):
                current = self._searches(role["id"], ref["key"])[0].get(ref["key"])
                _, _, state = self._entry(role["id"], ref["key"])
                if (not current or current["id"] != candidate["jobId"]
                        or any(r["id"] == raw["id"] for r in state["excluded"])
                        or any(t["raw"] and t["raw"]["id"] == raw["id"] for t in state["takes"])):
                    raise CoreError("voice-library-stale", id=raw["id"])
            # Name the actual cut with the same measurements as a saved edit.
            raw = self._recut(ref["key"], raw, ref.get("marks", {}))
            if raw.get("midi") is not None:
                name += "_" + note_name(math.floor(raw["midi"] + .5))
            name += f"_{round(1000 * (raw['end'] - raw['start']))}ms"
            asset = asset_store.get(self.conn, raw["assetId"])
            out = exports.export_wav(raw["assetId"], raw["start"], raw["end"], content=name, legacy=True,
                                     track=track_label(asset, words), processing=processing_label(asset, words))
            return {k: out[k] for k in ("path", "reused", "key")}

        if "marks" in ref:
            raise invalid("markers")
        rendered = self._render(parts, False)
        path = self.rhythm.render_dir / f"{rendered['key']}.wav"
        rate, _, _, frames = wavfile.info(path)
        name += "_" + words.get("assembled", "mix") + f"_{round(1000 * frames / rate)}ms"
        # Keep the established mix identity even when the render includes UI metadata.
        keys = exports.keys(["voice-mix", 1, self._mix_key(parts), rate], name)
        return exports.copy_render(path, keys, name)

    def audition(self, p: T.VoiceLibraryAudition) -> T.VoiceLibraryAudio:
        _, raw, parts = self._recording(p)
        mode = p.get("mode", "cut")
        if raw:
            raw = self._marks(raw, p.get("marks", {}), retained=bool(p.get("takeId")))
            start, end = raw["start"], raw["end"]
            if mode == "context":
                start, end = raw["contextStart"], raw["contextEnd"]
            if mode in ("loop", "seam"):
                estimate = (raw.get("transition") or {}).get("consonantStart") if mode == "seam" else None
                center = raw["onset"] if estimate is None else min(end, max(start, estimate))
                start, end = max(start, center - 0.09), min(end, center + 0.16)
            return {"audio": {"assetId": raw["assetId"], "start": start, "end": end}, "render": None}
        return {"audio": None, "render": self._render(parts, mode == "loop")}

    @staticmethod
    def _mix_key(parts):
        return _digest([(p["raw"]["assetId"], p["raw"].get("soundKey"), p["raw"]["assetVersion"],
                         p["raw"]["start"], p["raw"]["end"], p.get("gainDb", 0), p.get("joinMs", 0)) for p in parts])

    def _mix(self, parts):
        from ..media.voice_mix import mix_parts

        def read(part):
            raw = part["raw"]
            self.validate_retained(raw, media=True)
            pcm, sr, media = self.rhythm.read_audio(raw["assetId"], raw["start"], raw["end"])
            asset_store.check_media(media)
            return pcm, sr

        return mix_parts(parts, read)

    def _render(self, parts: list[T.VoiceLibraryPart], loop: bool) -> T.VoiceLibraryRender:
        plan = hashlib.sha1(dumps(["voice-library", 1, parts, loop]).encode()).hexdigest()
        path = self.rhythm.render_dir / f"{plan}.wav"
        if path.is_file():
            for part in parts:
                self.validate_retained(part["raw"], media=True)
        else:
            out, rate, first_join, _ = self._mix(parts)
            if loop:
                out = out[max(0, first_join - rate // 8):first_join + rate // 6]
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{new_id()}.tmp")
            try:
                wavfile.save_wav24(tmp, out, rate)
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
        sr, _, _, frames = wavfile.info(path)
        return {"key": plan, "duration": frames / sr}
