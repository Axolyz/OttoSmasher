"""Role voice libraries, versioned cell edits and task-owned suggestions (ARCHITECTURE §4.11)."""

from __future__ import annotations

import hashlib
import math
import os
import sqlite3
from bisect import bisect_right
from collections import defaultdict
from contextlib import closing
from typing import Any

from ..domain.mapping import Mapping
from ..media import wavfile
from ..store.db import connect
from . import actor, assets as asset_store
from .clock import now_iso
from .edits import dumps, loads, new_id
from .errors import CoreError
from .search_index import speech_keys
from .voice_library_filters import needs_rescan, passes, priority_filter, validate_filter
from .voice_library_phones import VOWELS, all_pronunciations, grid, split
from .voice_library_recommendation import COMMON, evidence, ranges, recommend
from .voice_library_search import DEFAULTS, KIND, RESULT_DB, Frames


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


def _empty(key: str) -> dict:
    return {"key": key, "listed": False, "takes": [], "excluded": [], "boundaries": {}}


MAIN = "main"


def _character(value):
    value = value.strip() if value else None
    if value is not None and (not value.startswith("character:") or not value[10:]):
        raise invalid("role")
    return value


def _colors(state):
    return [{"id": MAIN, "name": ""}, *state.get("colors", [])]


def _recordings(state):
    for take in state["takes"]:
        if "memberships" not in take:
            take["memberships"] = {MAIN: {key: take.pop(key) for key in ("anchor", "universal")}}
    return state


def _layout(state, color):
    """Project a shared recording into one color's independent selection."""
    if color == MAIN:
        meta = {field: state[field] for field in ("listed", "excluded", "boundaries")}
    else:
        meta = state.get("layouts", {}).get(color, {"listed": False, "excluded": [], "boundaries": {}})
    return {**meta, "key": state["key"], "takes": [
        take | take["memberships"][color] for take in state["takes"] if color in take["memberships"]
    ]}


def _store_layout(state, color, layout):
    selected = {t["id"]: t for t in layout["takes"]}
    remaining = []
    for take in state["takes"]:
        if take["id"] not in selected:
            take["memberships"].pop(color, None)
            if take["memberships"]:
                remaining.append(take)
    for take in selected.values():
        take["memberships"][color] = {key: take.pop(key) for key in ("anchor", "universal")}
    state["takes"] = [*remaining, *selected.values()]
    meta = {field: layout[field] for field in ("listed", "excluded", "boundaries")}
    if color == MAIN:
        state.update(meta)
    else:
        state.setdefault("layouts", {})[color] = meta


def pitch_regions(state: dict) -> list[dict]:
    anchors = sorted((t["anchor"], t["id"]) for t in state["takes"] if t["anchor"] is not None)
    if not anchors:
        return [{"takeId": t["id"], "low": 0, "high": 127} for t in state["takes"] if t["universal"]]
    start, regions = 0, []
    for (low, left), (high, right) in zip(anchors, anchors[1:]):
        edge = state["boundaries"].get(f"{left}:{right}", math.ceil((low + high) / 2))
        regions.append({"takeId": left, "low": start, "high": edge - 1})
        start = edge
    return [*regions, {"takeId": anchors[-1][1], "low": start, "high": 127}]


def _cuts(cuts):
    if len(cuts) > 12 or cuts != sorted(set(cuts)) or any(not 1 <= cut <= 127 for cut in cuts):
        raise invalid("search-options")
    return cuts


def _saved_bands(role, color, mode):
    return next((b["cuts"] for b in role.get("presearchBands", ()) if b["color"] == color and b["mode"] == mode), None)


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
    def __init__(self, conn, ws, jobs, samples, speech, rhythm, edits):
        self.conn, self.ws, self.jobs = conn, ws, jobs
        self.samples, self.speech, self.rhythm, self.edits = samples, speech, rhythm, edits

    def _role(self, role_id: str, writable: bool = False):
        row = _required(self.conn.execute("SELECT * FROM voice_library_role WHERE id=?", (role_id,)).fetchone(), role_id)
        state = loads(row["state"])
        role = {"id": role_id, "version": row["version"], **state, "colors": _colors(state)}
        if writable and role["archived"]:
            raise invalid("archived")
        return role

    def _entry(self, role_id: str, key: str):
        split(key)
        identity = _digest(role_id, key)
        row = self.conn.execute("SELECT * FROM voice_library_entry WHERE id=?", (identity,)).fetchone()
        state = loads(row["state"]) if row else _empty(key)
        return identity, row, _recordings(state)

    def _color(self, role, color=MAIN):
        if not any(c["id"] == color for c in role["colors"]):
            raise invalid("color")
        return color

    def _record(self, take):
        public = {k: v for k, v in take.items() if k != "memberships"}
        return {**public, "colors": list(take["memberships"]), "stale": self._stale(take)}

    def roles(self):
        return [{"id": r["id"], "version": r["version"], **state, "colors": _colors(state)}
                for r in self.conn.execute("SELECT * FROM voice_library_role ORDER BY updated_at DESC,id")
                for state in (loads(r["state"]),)]

    def create(self, p):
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

    def update_role(self, p):
        role = self._role(p["id"])
        _version(role, p["version"], p["id"])
        state = {k: role[k] for k in ("name", "character", "scope", "archived")}
        state["colors"] = [c for c in role["colors"] if c["id"] != MAIN]
        if "presearchBands" in role:
            state["presearchBands"] = role["presearchBands"]
        if bands := p.get("presearchBands"):
            if role["archived"]:
                raise invalid("archived")
            self._color(role, bands["color"])
            _cuts(bands["cuts"])
            state["presearchBands"] = [b for b in state.get("presearchBands", ())
                                       if (b["color"], b["mode"]) != (bands["color"], bands["mode"])] + [bands]
        if "character" in p:
            state["character"] = _character(p["character"])
        if c := p.get("colorEdit"):
            name = c["name"].strip()
            identity = c.get("id")
            if not 0 < len(name) <= 60 or name.casefold() == MAIN or any(
                x["name"].casefold() == name.casefold() and x["id"] != identity for x in state["colors"]
            ):
                raise invalid("color")
            if identity is None:
                state["colors"].append({"id": new_id(), "name": name})
            else:
                existing = next((x for x in state["colors"] if x["id"] == identity), None)
                _required(existing, identity)["name"] = name
        if "scope" in p:
            self._scope(p["scope"])
            state["scope"] = p["scope"]
        if "archived" in p:
            state["archived"] = p["archived"]
        self._save("voice_library_role", role["id"], role["version"], state, role["name"])
        return self._role(role["id"])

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

    def _job_rows(self, role_id, color):
        return self.conn.execute(
            """SELECT id,status,json_extract(params,'$.mode') AS mode,json_extract(params,'$.keys') AS keys,
                       json_extract(params,'$.options') AS options,json_extract(params,'$.scope') AS scope,
                       json_extract(result,'$.candidatePool') AS candidate_pool
                FROM job WHERE kind=? AND json_extract(affects,'$.voiceLibrary[0]')=?
                  AND COALESCE(json_extract(params,'$.color'),'main')=? ORDER BY rowid DESC""",
            (KIND, role_id, color),
        )

    def overview(self, role_id: str, color=MAIN, p=None):
        role = self._role(role_id)
        self._color(role, color)
        defaults, overrides = _filters(p or {})
        rows = self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=?", (role_id,))
        states = [_layout(_recordings(loads(row["state"])), color) for row in rows]
        entries = {s["key"]: {
            "key": s["key"], "listed": s["listed"], "raw": sum(t["kind"] == "raw" for t in s["takes"]),
            "assembled": sum(t["kind"] == "assembled" for t in s["takes"]), "suggestions": 0,
        } for s in states}
        # Latest successful presearch per view, and latest local result per cell.
        local, bulk, options = {}, {}, {}
        for job in self._job_rows(role_id, color):
            if job["status"] != "succeeded":
                continue
            options[job["id"]] = loads(job["options"])
            if job["mode"] == "local":
                for key in loads(job["keys"]):
                    local.setdefault(key, job["id"])
            else:
                bulk.setdefault(job["mode"], job["id"])
        hidden = {s["key"]: {x["id"] for x in s["excluded"]} | {t["raw"]["id"] for t in s["takes"] if t["raw"]} for s in states}
        for jid in set([*local.values(), *bulk.values()]):
            path = self.jobs.jobs_dir / jid / RESULT_DB
            if not path.is_file():
                continue
            with closing(connect(path, readonly=True)) as db:
                def visible(key, identity, data):
                    source = local.get(key, bulk.get("transitions" if ">" in key else "pronunciations"))
                    return (jid == source and identity not in hidden.get(key, ())
                            and passes(loads(data), key, defaults | overrides.get(key, {}), options[jid]))
                db.create_function("visible", 3, visible, deterministic=True)
                for key, n in db.execute("SELECT entry,COUNT(*) FROM candidate WHERE visible(entry,id,data) GROUP BY entry"):
                    row = entries.setdefault(key, {"key": key, "listed": False, "raw": 0, "assembled": 0, "suggestions": 0})
                    row["suggestions"] = n
        return {"role": role, "grid": grid(s["key"] for s in states if s["listed"] and ">" not in s["key"]), "entries": list(entries.values())}

    def entry(self, role_id, key, color=MAIN):
        self._color(self._role(role_id), color)
        identity, row, shared = self._entry(role_id, key)
        state = _layout(shared, color)
        local, presearch = None, None
        for job in self._job_rows(role_id, color):
            if job["status"] in ("cancelled", "failed", "interrupted"):
                continue
            if key not in loads(job["keys"]):
                continue
            item = {"id": job["id"], "status": job["status"], "options": loads(job["options"]), "scope": loads(job["scope"])}
            if job["mode"] == "local" and local is None:
                local = item
            elif job["mode"] != "local" and presearch is None:
                presearch = item
            if local and presearch:
                break
        return {"id": identity, "version": row["version"] if row else 0, "key": key, "listed": state["listed"],
                "takes": [self._record(t) for t in state["takes"]], "excluded": state["excluded"],
                "regions": pitch_regions(state), "boundaries": state["boundaries"], "local": local, "presearch": presearch}

    def search(self, p):
        role = self._role(p["roleId"], writable=True)
        color = self._color(role, p.get("color", MAIN))
        if job_id := p.get("fromJobId"):
            row = self.conn.execute("SELECT params,status FROM job WHERE id=? AND kind=?", (job_id, KIND)).fetchone()
            prior = loads(_required(row, job_id)["params"])
            if prior["roleId"] != role["id"] or prior.get("color", MAIN) != color or row["status"] != "succeeded":
                raise invalid("search-result")
            p = {k: prior[k] for k in ("mode", "keys", "scope", "options")} | p
        mode = p.get("mode", "local" if p.get("keys") else "pronunciations")
        if not p.get("keys") and mode == "local":
            raise invalid("entry")
        basic = all_pronunciations()
        custom = [loads(row[0])["key"] for row in self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=?", (role["id"],))]
        targets = list(dict.fromkeys([*basic, *(k for k in custom if ">" not in k and k != "cl")]))
        automatic = targets if mode != "transitions" else [f"{v}>{key}" for v in VOWELS for key in targets]
        keys = list(dict.fromkeys(p.get("keys") or automatic))
        if len(keys) > 2500:
            raise invalid("entry")
        for key in keys:
            split(key)
        options = DEFAULTS | p.get("options", {})
        lo, hi = options.get("minMidi", 0), options.get("maxMidi", 127)
        if not 0 <= lo <= hi <= 127 or not 1 <= options["octaveSize"] <= 24 or not 0 <= options["minMs"] <= 5000 or not 0 <= options.get("minConsonantMs", 15) <= 5000:
            raise invalid("search-options")
        if "targetMidi" in options and not 0 <= options["targetMidi"] <= 127:
            raise invalid("search-options")
        scope = p.get("scope", role["scope"])
        ids = self._scope(scope)
        frozen = {sid: key[0] for sid, key in speech_keys(self.conn, ids, full_range=True).items()}
        return self.jobs.submit(KIND, {
            "roleId": role["id"], "color": color, "character": role["character"], "scope": scope, "samples": frozen, "mode": mode, "keys": keys,
            "options": options, "db": str(self.ws.db_path), "supportDir": str(self.speech.support_dir),
        }, affects={"voiceLibrary": [role["id"]]})

    def _result(self, role_id, job_id, key, color):
        job = self.conn.execute("SELECT status,params,result FROM job WHERE id=? AND kind=?", (job_id, KIND)).fetchone()
        p = loads(_required(job, job_id)["params"])
        if p["roleId"] != role_id or p.get("color", MAIN) != color or key not in p["keys"] or job["status"] != "succeeded":
            raise invalid("search-result")
        return job, self.jobs.jobs_dir / job_id / RESULT_DB

    def recommend(self, p):
        role = self._role(p["roleId"])
        color = self._color(role, p.get("color", MAIN))
        mode = p.get("mode", "pronunciations")
        transition = mode == "transitions"
        cuts = _cuts(p["cuts"]) if "cuts" in p else None if p.get("recalculate") else _saved_bands(role, color, mode)
        defaults, overrides = _filters(p)
        priorities = {(row["key"], row["midi"]): row for row in p.get("priorities", ())}
        if len(priorities) > 120:
            raise invalid("search-options")
        for key, note in priorities:
            split(key)
            if (">" in key) != transition or not 0 <= note <= 127:
                raise invalid("search-options")
            priority = priorities[key, note]
            validate_filter(priority_filter(key, priority))
            if "previousMidi" in priority and (not transition or not 0 <= priority["previousMidi"] <= 127):
                raise invalid("search-options")

        states = {s["key"]: s for row in self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=?", (role["id"],))
                  for s in (_layout(_recordings(loads(row["state"])), color),) if (">" in s["key"]) == transition}
        keys = {key for key, s in states.items() if s["listed"] and (transition or split(key)[0][-1] in (*VOWELS, "N"))}
        keys.update(key for key, _ in priorities)
        local, bulk, job_options = {}, None, {}
        for job in self._job_rows(role["id"], color):
            if job["status"] != "succeeded":
                continue
            job_options[job["id"]] = loads(job["options"])
            if job["mode"] == mode and bulk is None:
                bulk = job
            elif job["mode"] == "local":
                for key in loads(job["keys"]):
                    if (">" in key) == transition:
                        local.setdefault(key, job["id"])

        if bulk and not transition:
            keys.update(COMMON.intersection(loads(bulk["keys"])))
        jobs = defaultdict(set)
        coverage_keys = keys | (COMMON if not transition else set())
        for key, job_id in local.items():
            if transition or key in coverage_keys:
                jobs[job_id].add(key)
        if bulk:
            jobs[bulk["id"]].update((key for key in loads(bulk["keys"]) if ">" in key) if transition else keys)
        song_filters = defaultdict(dict)
        for (key, note), priority in priorities.items():
            song_filters[key][note] = priority_filter(key, priority)
        rescan = None
        if bulk and any(needs_rescan(key, defaults | overrides.get(key, {}) | delta,
                                     job_options[bulk["id"]], bulk["candidate_pool"])
                        for key in jobs[bulk["id"]] for delta in ({}, *song_filters[key].values())):
            rescan = bulk["id"]

        pending = []
        for job_id, targets in jobs.items():
            path = self.jobs.jobs_dir / job_id / RESULT_DB
            if not path.is_file() or not targets:
                continue
            with closing(connect(path, readonly=True)) as db:
                for key, data in db.execute("SELECT entry,data FROM candidate WHERE entry IN (SELECT value FROM json_each(?))",
                                            (dumps(sorted(targets)),)):
                    raw = loads(data)
                    if raw["midi"] is not None:
                        pending.append((key, job_id, raw))
        sample_ids = {raw["sampleId"] for _, _, raw in pending}
        versions = {r[0]: (r[1], r[2]) for r in self.conn.execute(
            """SELECT s.id,s.version,a.version FROM sample s JOIN sound_asset a ON a.id=s.asset_id
               WHERE s.candidate_state<>2 AND s.id IN (SELECT value FROM json_each(?))""", (dumps(sorted(sample_ids)),),
        )} if sample_ids else {}
        sample_keys = speech_keys(self.conn, list(versions), full_range=True) if versions else {}
        hidden = {key: {x["id"] for x in s["excluded"]} | {t["raw"]["id"] for t in s["takes"] if t["raw"]}
                  for key, s in states.items()}
        retained = [(key, take) for key, state in states.items() for take in state["takes"] if take["raw"]]
        # Older search jobs and saved takes identify the alignment run only.
        segments = {raw["runId"]: raw["segmentId"] for _, _, raw in pending if raw.get("segmentId")}
        segments.update({t["raw"]["runId"]: t["raw"]["segmentId"] for _, t in retained if t["raw"].get("segmentId")})
        rows = defaultdict(dict)
        song_rows = defaultdict(dict)

        def record(key, raw, job_id):
            settings = defaults | overrides.get(key, {})
            options = job_options.get(job_id, {})
            destinations = [(rows[key], settings)]
            destinations.extend((song_rows[key, note], settings | delta) for note, delta in song_filters.get(key, {}).items())
            identity = ("candidate" if job_id else "take", raw["id"])
            for target, criteria in destinations:
                if identity in target and target[identity].eligible:
                    continue
                if item := evidence(raw, job_id, segments, criteria, options, key):
                    target[identity] = item

        for key, job_id, raw in pending:
            if (raw["id"] in hidden.get(key, ())
                    or versions.get(raw["sampleId"]) != (raw["sampleVersion"], raw["assetVersion"])
                    or sample_keys.get(raw["sampleId"], (None,))[0] != raw["indexKey"]):
                continue
            record(key, raw, job_id)
        for key, take in retained:
            if not self._stale(take):
                record(key, take["raw"], None)
        keys.update(key for key in rows if transition or key in COMMON)
        cuts, bands, gaps = recommend({key: list(items.values()) for key, items in rows.items()}, sorted(keys), cuts, [
            (priority, list(song_rows[key, note].values()), song_filters[key][note]) for (key, note), priority in priorities.items()
        ])
        return {"jobId": bulk["id"] if bulk else None, "cuts": cuts, "bands": bands, "gaps": gaps,
                **({"rescanJobId": rescan} if rescan else {})}

    def results(self, p):
        key, role_id = p["key"], p["roleId"]
        role = self._role(role_id)
        color = self._color(role, p.get("color", MAIN))
        _, _, shared = self._entry(role_id, key)
        state = _layout(shared, color)
        job, path = self._result(role_id, p["jobId"], key, color)
        offset, limit = p.get("offset", 0), p.get("limit", 5)
        if offset < 0 or not 1 <= limit <= 100:
            raise invalid("page")
        excluded = {x["id"] for x in state["excluded"]}
        retained = {t["raw"]["id"] for t in state["takes"] if t["raw"]}
        params = loads(job["params"])
        settings = validate_filter(p.get("filter", {}))
        previous = validate_filter(p["previousFilter"]) if "previousFilter" in p else None
        result = loads(job["result"])
        mode = params["mode"]
        cuts = _saved_bands(role, color, mode)
        bounds = dict(ranges(cuts)) if cuts is not None else {}
        starts = list(bounds)
        focus = p.get("focus")
        order, focus_params = ("id=? DESC,rank", (focus,)) if focus else ("rank", ())
        hidden = excluded | retained
        options = params["options"]
        selected = None
        with closing(connect(path, readonly=True)) as db:
            db.create_function("unreviewed", 1, lambda id_: id_ not in hidden, deterministic=True)
            db.create_function("fits", 1, lambda data: passes(loads(data), key, settings, options), deterministic=True)
            if cuts is not None:
                def group_for(midi):
                    return "unknown" if midi is None else str(starts[bisect_right(starts, max(0, math.floor(midi + 0.5))) - 1])
                db.create_function("pitch_group", 1, group_for, deterministic=True)
            grouping = "pitch_group(json_extract(data,'$.midi'))" if cuts is not None else "group_id"
            groups = []
            for group, count in db.execute(f"SELECT {grouping} AS bucket,COUNT(*) FROM candidate WHERE entry=? AND unreviewed(id) AND fits(data) "
                                           "GROUP BY bucket ORDER BY bucket='unknown',CAST(bucket AS INTEGER)", (key,)):
                rows = db.execute(f"SELECT data FROM candidate WHERE entry=? AND {grouping}=? AND unreviewed(id) AND fits(data) "
                                  f"ORDER BY {order} LIMIT ? OFFSET ?",
                                  (key, group, *focus_params, limit, offset)) if p.get("group") in (None, group) else ()
                item = {"id": group, "count": count, "items": [loads(r[0]) for r in rows]}
                if bounds and group != "unknown":
                    item.update(low=int(group), high=bounds[int(group)])
                groups.append(item)
            filtered = db.execute("SELECT count FROM filtered WHERE entry=?", (key,)).fetchone()
            hidden_count = db.execute("SELECT COUNT(*) FROM candidate WHERE entry=? AND unreviewed(id) AND NOT fits(data)", (key,)).fetchone()[0]
            if p.get("selected") and p["selected"] not in hidden:
                row = db.execute("SELECT data FROM candidate WHERE entry=? AND id=?", (key, p["selected"])).fetchone()
                selected = loads(row[0]) if row else None
        response = {"groups": groups, "filtered": (filtered[0] if filtered else 0) + hidden_count, "coverage": result["coverage"]}
        if "selected" in p:
            response.update(selected=selected, outsideFilter=selected is not None and not passes(selected, key, settings, options))
        if "filter" in p:
            response["retainedMatching"] = sum(
                take["raw"] is not None and passes(take["raw"], key, settings, options) for take in state["takes"]
            )
        if previous is not None:
            response["newlyVisible"] = [raw["id"] for group in groups for raw in group["items"]
                                        if not passes(raw, key, previous, options)]
        if needs_rescan(key, settings, options, result.get("candidatePool")):
            response["needsRescan"] = True
        return response

    def _candidate(self, role_id, key, ref, color):
        _, path = self._result(role_id, ref["jobId"], key, color)
        with closing(connect(path, readonly=True)) as db:
            row = db.execute("SELECT data FROM candidate WHERE entry=? AND id=?", (key, ref["candidateId"])).fetchone()
        raw = loads(_required(row, ref["candidateId"])[0])
        self._validate_raw(raw, analysis=True)
        return raw

    def manual(self, p):
        raw = self._manual(p)
        self._validate_raw(raw, analysis=True)
        return raw

    def _manual(self, p):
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
        return {"id": _digest(asset_id, start, end), "assetId": asset_id, "assetVersion": asset["version"],
                "sampleId": sample_id, "sampleVersion": sample["version"] if sample else None,
                "start": start, "end": end, "onset": p.get("onset", start), "fixed": p.get("fixed", p.get("onset", start)),
                "contextStart": lo if sample else max(0, start - 0.5), "contextEnd": hi if sample else min(hi, end + 0.5),
                "sourceId": asset["source_id"], "sourceStart": mapping.to_source(start), "sourceEnd": mapping.to_source(end),
                "runId": None, "indexKey": None, "name": (sample or {}).get("name", asset["stem_name"] or asset_id),
                "midi": None, "spread": None, "effectiveMs": (end-start)*1000, "evidence": "manual"}

    def _take_key(self, raw, *, check_media=False):
        """收藏只绑定实际声音和映射，原采样与标注版本保留作出处（DECISIONS §13）。"""
        asset = asset_store.get(self.conn, raw["assetId"])
        _, win, media = asset_store.locate(self.conn, self.ws.root, asset, raw["start"], raw["end"])
        if check_media:
            asset_store.check_media(media)
        return _digest(asset["id"], asset["mapping"], asset_store.measured_as(media, win))

    def _validate_raw(self, raw, analysis=False, *, media=False, retained=False):
        asset = self.conn.execute("SELECT version,duration,content_id FROM sound_asset WHERE id=?", (raw["assetId"],)).fetchone()
        if not asset or (not (retained and raw.get("soundKey")) and asset["version"] != raw["assetVersion"]):
            raise CoreError("voice-library-stale", id=raw["id"])
        if not 0 <= raw["start"] <= raw["onset"] < raw["end"] <= asset["duration"]:
            raise invalid("markers")
        # fixed is historical metadata only. It must never limit a new beat marker.
        if retained:
            key = self._take_key(raw, check_media=media)
            if raw.get("soundKey", key) != key:
                raise CoreError("voice-library-stale", id=raw["id"])
            return
        if media:
            track = asset_store.get(self.conn, raw["assetId"])
            _, _, file = asset_store.locate(self.conn, self.ws.root, track, raw["start"], raw["end"])
            asset_store.check_media(file)
        if analysis and raw.get("runId") and not self.conn.execute(
            "SELECT 1 FROM phoneme_current WHERE enabled=1 AND id=? AND content_id=?",
            (raw["runId"], asset["content_id"]),
        ).fetchone():
            raise CoreError("voice-library-stale", id=raw["id"])
        if analysis and raw["sampleId"]:
            sample = self.samples.rows_by_id([raw["sampleId"]]).get(raw["sampleId"])
            # 已索引的录音按声音、范围和标注版本检查。星标等整理动作不改变这些输入。
            if not sample or (not raw["indexKey"] and sample["version"] != raw["sampleVersion"]):
                raise CoreError("voice-library-stale", id=raw["id"])
            if raw["indexKey"]:
                k = speech_keys(self.conn, [raw["sampleId"]], full_range=True).get(raw["sampleId"])
                if k is None or k[0] != raw["indexKey"]:
                    raise CoreError("voice-library-stale", id=raw["id"])

    def _stale(self, take):
        try:
            if take["raw"]:
                self._validate_raw(take["raw"], retained=True)
            else:
                for part in take["parts"]:
                    self._validate_raw(part["raw"], retained=True)
            return False
        except CoreError:
            return True

    def _marks(self, raw, marks, *, retained=True, media=False):
        updated = raw | marks
        self._validate_raw(updated, media=media, retained=retained)
        mapping = Mapping.of(loads(self.conn.execute("SELECT mapping FROM sound_asset WHERE id=?", (raw["assetId"],)).fetchone()[0]))
        updated.update(sourceStart=mapping.to_source(updated["start"]), sourceEnd=mapping.to_source(updated["end"]))
        return updated

    def _recut(self, key, raw, marks):
        updated = self._marks(raw, marks, media=True)
        phones, front = split(key)
        is_voiced = phones[-1] in (*VOWELS, "N")
        start = updated["onset"] if is_voiced else updated["start"]
        end = updated["onset"] if front and not is_voiced else updated["end"]
        changed = any(raw[mark] != updated[mark] for mark in ("start", "end", "onset"))
        if (changed or raw["evidence"] == "manual") and (is_voiced or front):
            midi, spread = Frames(self.speech, raw["assetId"], updated["start"], updated["end"]).pitch(start, end)
            updated.update(midi=midi, spread=spread)
        if changed:
            duration_start = updated["onset"] if front and not is_voiced else start
            updated["effectiveMs"] = (updated["end"] - duration_start) * 1000
        return updated

    def components(self, role_id):
        self._role(role_id)
        rows = self.conn.execute("SELECT state FROM voice_library_entry WHERE role_id=?", (role_id,))
        return [{"key": s["key"], "take": self._record(t | t["memberships"].get(MAIN, {"anchor": None, "universal": False}))}
                for row in rows for s in (_recordings(loads(row["state"])),) for t in s["takes"] if t["raw"]]

    def _parts(self, role_id, refs):
        if not 2 <= len(refs) <= 8:
            raise invalid("parts")
        parts = []
        for ref in refs:
            _, _, state = self._entry(role_id, ref["key"])
            take = _required(next((t for t in state["takes"] if t["id"] == ref["takeId"]), None), ref["takeId"])
            _version({"version": take["revision"]}, ref["revision"], take["id"])
            if not take["raw"] or abs(ref.get("gainDb", 0)) > 24 or not 0 <= ref.get("joinMs", 0) <= 100:
                raise invalid("parts")
            raw = self._marks(take["raw"], ref.get("marks", {}), media=True)
            parts.append({**ref, "raw": raw})
        return parts

    def _save(self, entity, identity, version, state, name):
        self.edits.apply({"label": {"code": "voice-library-edit", "args": {"name": name}}, "ops": [
            {"entity": entity, "id": identity, "version": version, "fields": {"state": state}},
        ]}, internal=True)

    def edit(self, p):
        role_id, key = p["roleId"], p["key"]
        role = self._role(role_id, writable=True)
        color = self._color(role, p.get("color", MAIN))
        identity, row, shared = self._entry(role_id, key)
        _version(row, p["version"], identity)
        state = _layout(shared, color)
        op = p["op"]
        take = next((t for t in state["takes"] if t["id"] == p.get("takeId")), None)
        if op in ("adopt", "add", "assemble"):
            self._add(state, shared, p, color)
        elif op == "list":
            state["listed"] = p.get("listed", True)
        elif op in ("exclude", "restore"):
            candidate = p.get("candidate")
            if op == "exclude":
                if candidate is None:
                    raise invalid("recording")
                raw = self._candidate(role_id, key, candidate, color)
                if not any(x["id"] == raw["id"] for x in state["excluded"]):
                    kind, session = actor.current(self.conn)
                    state["excluded"].append({k: raw[k] for k in ("id", "name", "assetId", "sourceStart", "sourceEnd")} |
                                             {"actor": kind, "session": session})
            else:
                state["excluded"] = [x for x in state["excluded"] if x["id"] != p.get("excludedId")]
        elif op == "boundary":
            self._boundary(state, p)
        else:
            _required(take, p.get("takeId", ""))
            if op == "remove":
                state["takes"].remove(take)
            elif op == "share":
                target = self._color(role, p.get("targetColor", MAIN))
                take["memberships"].setdefault(target, {"anchor": None, "universal": False})
                if target == MAIN:
                    shared["listed"] = True
                else:
                    shared.setdefault("layouts", {}).setdefault(target, {"listed": True, "excluded": [], "boundaries": {}})["listed"] = True
            elif op == "revise":
                if take["raw"]:
                    take["raw"] = self._recut(key, take["raw"], p.get("marks", {}))
                else:
                    take["parts"] = self._parts(role_id, p.get("parts", []))
                take["revision"] = row["version"] + 1
                take["actor"], take["session"] = actor.current(self.conn)
            elif op == "anchor":
                self._anchor(state, take, p)
        neighbors = {(a["takeId"], b["takeId"]): (a["high"] + 1) for a, b in zip(pitch_regions(state), pitch_regions(state)[1:])}
        state["boundaries"] = {f"{l}:{r}": edge for (l, r), edge in neighbors.items() if f"{l}:{r}" in state["boundaries"]}
        if row is None:
            now = now_iso()
            self.conn.execute("INSERT INTO voice_library_entry(id,role_id,state,created_at,updated_at) VALUES (?,?,?,?,?)",
                              (identity, role_id, dumps(_empty(key)), now, now))
        _store_layout(shared, color, state)
        self._save("voice_library_entry", identity, row["version"] if row else 1, shared, key)
        return self.entry(role_id, key, color)

    def _add(self, state, shared, p, color):
        op, role_id, key = p["op"], p["roleId"], p["key"]
        if op == "adopt" and not p.get("candidate") or op == "add" and not p.get("manual"):
            raise invalid("recording")
        raw = self._candidate(role_id, key, p["candidate"], color) if op == "adopt" else self._manual(p["manual"]) if op == "add" else None
        parts = self._parts(role_id, p.get("parts", [])) if op == "assemble" else []
        if raw:
            raw = self._recut(key, raw, p.get("marks", {}))
            raw["soundKey"] = self._take_key(raw)
            if any(x["id"] == raw["id"] for x in state["excluded"]):
                raise invalid("excluded")
            existing = next((t for t in shared["takes"] if t["raw"] and t["raw"]["id"] == raw["id"]), None)
            if existing:
                if color in existing["memberships"]:
                    raise invalid("duplicate")
                state["takes"].append(existing | {"anchor": None, "universal": False})
                state["listed"] = True
                return
        kind, session = actor.current(self.conn)
        state["takes"].append({"id": new_id(), "revision": 1, "kind": "raw" if raw else "assembled", "raw": raw,
                               "parts": parts, "memberships": {}, "anchor": None, "universal": False, "actor": kind, "session": session})
        state["listed"] = True

    def _anchor(self, state, take, p):
        midi, universal = p.get("midi"), p.get("universal", False)
        phones, front = split(state["key"])
        if universal and (front or len(phones) != 1 or phones[0] in (*VOWELS, "N")):
            raise invalid("anchor")
        if midi is not None and (not 0 <= midi <= 127 or universal):
            raise invalid("anchor")
        if any(t["id"] != take["id"] and t["anchor"] == midi for t in state["takes"] if midi is not None):
            raise invalid("duplicate-anchor")
        if midi is not None or universal:
            if self._stale(take):
                raise CoreError("voice-library-stale", id=take["id"])
            for t in state["takes"]:
                if universal:
                    t["anchor"] = None
                t["universal"] = False
        if midi != take["anchor"]:
            state["boundaries"] = {k: v for k, v in state["boundaries"].items() if take["id"] not in k.split(":")}
        take.update(anchor=midi, universal=universal)

    def _boundary(self, state, p):
        takes = {t["id"]: t["anchor"] for t in state["takes"] if t["anchor"] is not None}
        left, right, edge = p.get("leftId"), p.get("rightId"), p.get("midi")
        if left not in takes or right not in takes or not takes[left] < takes[right]:
            raise invalid("boundary")
        if any(takes[left] < v < takes[right] for v in takes.values()) or edge is not None and not takes[left] < edge <= takes[right]:
            raise invalid("boundary")
        key = f"{left}:{right}"
        if edge is None:
            state["boundaries"].pop(key, None)
        else:
            state["boundaries"][key] = edge

    def undo(self, p):
        role_id, key = p["roleId"], p["key"]
        color = self._color(self._role(role_id, writable=True), p.get("color", MAIN))
        identity, row, _ = self._entry(role_id, key)
        _version(row, p["version"], identity)
        edit = self.edits.latest_for_entity("voice_library_entry", identity)
        if edit:
            self.edits.undo_one(edit[0])
        return self.entry(role_id, key, color)

    def audition(self, p):
        role_id, key = p["roleId"], p["key"]
        color = self._color(self._role(role_id), p.get("color", MAIN))
        if sum(bool(p.get(field)) for field in ("candidate", "manual", "parts", "takeId")) != 1:
            raise invalid("recording")
        raw, parts = None, []
        if p.get("candidate"):
            raw = self._candidate(role_id, key, p["candidate"], color)
        elif p.get("manual"):
            raw = self._manual(p["manual"])
        elif p.get("parts"):
            parts = self._parts(role_id, p["parts"])
        elif p.get("takeId"):
            _, _, state = self._entry(role_id, key)
            take = _required(next((t for t in state["takes"] if t["id"] == p["takeId"]), None), p["takeId"])
            raw, parts = take["raw"], take["parts"]
        else:
            raise invalid("recording")
        mode = p.get("mode", "cut")
        if raw:
            raw = self._marks(raw, p.get("marks", {}), retained=bool(p.get("takeId")), media=True)
            start, end = raw["start"], raw["end"]
            if mode == "context":
                start, end = raw["contextStart"], raw["contextEnd"]
            if mode in ("loop", "seam"):
                estimate = (raw.get("transition") or {}).get("consonantStart") if mode == "seam" else None
                center = raw["onset"] if estimate is None else min(end, max(start, estimate))
                start, end = max(start, center - 0.09), min(end, center + 0.16)
            return {"audio": {"assetId": raw["assetId"], "start": start, "end": end}, "render": None}
        return {"audio": None, "render": self._render(parts, mode == "loop")}

    def _render(self, parts, loop):
        import numpy as np
        from scipy.signal import resample_poly

        rate = 44100
        plan = hashlib.sha1(dumps(["voice-library", 1, parts, loop]).encode()).hexdigest()
        path = self.rhythm.render_dir / f"{plan}.wav"
        decoded = []
        for p in parts:
            raw = p["raw"]
            self._validate_raw(raw, media=True, retained=bool(raw.get("soundKey")))
            pcm, sr, media = self.rhythm._audio(raw["assetId"], raw["start"], raw["end"]) if not path.is_file() else (None, rate, None)
            if media:
                asset_store.check_media(media)
            if pcm is not None:
                mono = np.asarray(pcm, dtype=np.float32)
                if mono.ndim > 1:
                    mono = mono.mean(axis=1)
                divisor = math.gcd(sr, rate)
                decoded.append(resample_poly(mono, rate // divisor, sr // divisor) * 10 ** (p.get("gainDb", 0) / 20))
        if decoded:
            out, first_join = decoded[0], len(decoded[0])
            for pcm, p in zip(decoded[1:], parts[1:]):
                n = min(round(rate * p.get("joinMs", 0) / 1000), len(out), len(pcm))
                if n:
                    blend = np.arange(n, dtype=np.float32) / n
                    out = np.concatenate((out[:-n], out[-n:] * (1 - blend) + pcm[:n] * blend, pcm[n:]))
                else:
                    out = np.concatenate((out, pcm))
            if loop:
                out = out[max(0, first_join - rate // 8):first_join + rate // 6]
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{new_id()}.tmp")
            try:
                wavfile.save_wav24(tmp, np.clip(out, -1, 1)[:, None], rate)
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)
        sr, _, _, frames = wavfile.info(path)
        return {"key": plan, "duration": frames / sr}
