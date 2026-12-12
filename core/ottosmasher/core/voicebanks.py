"""Persisted voicebank drafts over existing workspace audio and Japanese analysis."""

from __future__ import annotations

import hashlib
import math
import re
import unicodedata
from collections import defaultdict
from copy import deepcopy
from importlib.resources import files
from typing import Any

from ..domain.mapping import Mapping, check_range
from ..store.db import transaction
from . import actor, assets, sample_filter, units
from .clock import new_id, now_iso
from .edits import dumps, loads
from .errors import CoreError
from .search_index import speech_keys
from .voicebank_search import (
    CANDIDATE_LIMIT, DEFAULT_SEARCH_OPTIONS, JOB_KIND, MIN_VOWEL_MS, SHORT_VOWEL_MS,
    aligned_vowel_end, source_interval_key, vowel_duration_ms,
)

TARGETS = ("gpt-sovits", "so-vits-svc", "diffsinger")
DEFAULT_BAND = {"id": "main", "name": "A3", "captureMidi": 57, "captureMinMidi": 54,
                "captureMaxMidi": 60, "minMidi": 0, "maxMidi": 127}
DATA_FIELDS = ("start", "end", "text", "speaker", "phones")
MAX_SLOTS = 1536
_PAUSES = {"pau", "sil", "sp", "AP", "SP"}

Dict = dict[str, Any]


def _invalid(reason: str) -> CoreError:
    return CoreError("voicebank-invalid", reason=reason)


def _digest(x: Any) -> str:
    return hashlib.sha256(dumps(x).encode("utf-8")).hexdigest()


def _presets() -> Dict:
    lines = files("ottosmasher.core").joinpath("voicebank_cv.tsv").read_text(encoding="utf-8").splitlines()
    cv = [{"alias": alias, "phones": phones.split()} for alias, phones in (x.split("\t") for x in lines)]
    return {"vowels": cv[:5], "cv": cv}


def _summary(row: Any, state: Dict) -> Dict:
    return {"id": row["id"], "name": row["name"], "kind": row["kind"], "version": row["version"],
            "updatedAt": row["updated_at"], "archived": state.get("archived", False)}


def _item(rows: list[Dict], item_id: str) -> Dict:
    for row in rows:
        if row["id"] == item_id:
            return row
    raise _invalid("unknown-item")


def _slots(state: Dict) -> list[Dict]:
    old = {x["id"]: x for x in state["slots"]}
    slots = []
    for band in state["registers"]:
        for alias in state["aliases"]:
            sid = _digest([band["id"], alias["alias"]])[:24]
            slots.append(old.get(sid) or {"id": sid, "alias": alias["alias"], "registerId": band["id"],
                                        "candidates": [], "selected": None, "oto": None,
                                        "approved": False, "reviewer": None, "stale": False})
    return slots


def _preset_aliases(aliases: list[Dict]) -> list[Dict]:
    out = []
    seen = set()
    for item in aliases:
        name = unicodedata.normalize("NFC", item["alias"]).strip()
        if not name or len(name) > 80 or name in seen or any(ch in name for ch in "=,\r\n"):
            raise _invalid("alias")
        phones = [ph.strip() for ph in item["phones"]]
        if not 1 <= len(phones) <= 4 or any(not re.fullmatch(r"[A-Za-z]+", ph) for ph in phones):
            raise _invalid("alias-phones")
        seen.add(name)
        out.append({"alias": name, "phones": phones})
    if not out:
        raise _invalid("empty-aliases")
    return out


def _bands(registers: list[Dict]) -> list[Dict]:
    ids, names = set(), set()
    ordered = sorted(registers, key=lambda b: b["minMidi"])
    previous = -1
    for b in ordered:
        name = b["name"].strip()
        folded = name.casefold()
        if (not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", b["id"]) or b["id"] in ids or not name or len(name) > 64
                or folded in names or name in {".", ".."} or any(ch in name for ch in '/\\:*?"<>|\r\n')):
            raise _invalid("register-name")
        if not 0 <= b["captureMinMidi"] <= b["captureMidi"] <= b["captureMaxMidi"] <= 127:
            raise _invalid("capture-range")
        if not previous < b["minMidi"] <= b["maxMidi"] <= 127:
            raise _invalid("playback-range")
        ids.add(b["id"])
        names.add(folded)
        previous = b["maxMidi"]
    if not ordered or len(ordered) > 16:
        raise _invalid("register-count")
    return [{**b, "name": b["name"].strip()} for b in ordered]


def _oto(item: Dict) -> Dict:
    """Derive editable UTAU landmarks; all numbers are milliseconds from the WAV start."""
    length = (item["end"] - item["start"]) * 1000
    preutter = min(length, max(0.0, (item["onset"] - item["start"]) * 1000))
    return {"offset": 0.0, "preutter": round(preutter, 3), "overlap": 0.0,
            "consonant": round(preutter + (length - preutter) * 0.25, 3), "cutoff": 0.0}


def _check_oto(oto: Dict, item: Dict) -> None:
    length = (item["end"] - item["start"]) * 1000 + 1e-3
    if any(not math.isfinite(x) for x in oto.values()):
        raise _invalid("oto-time")
    offset = oto["offset"]
    end = length - oto["cutoff"] if oto["cutoff"] >= 0 else offset - oto["cutoff"]
    if not (0 <= offset <= end <= length and 0 <= oto["preutter"] <= end - offset
            and oto["preutter"] <= oto["consonant"] <= end - offset and oto["overlap"] <= oto["preutter"]):
        raise _invalid("oto-time")


def _check_phones(phones: list[Dict], start: float, end: float) -> None:
    prev = start
    for p in phones:
        if (not p["label"].strip() or any(ch.isspace() for ch in p["label"])
                or not prev - 1e-6 <= p["start"] < p["end"] <= end + 1e-6):
            raise _invalid("phone-time")
        prev = p["end"]


def _spot_check(clips: list[Dict]) -> None:
    groups: dict[tuple[str, str], list[Dict]] = defaultdict(list)
    for c in clips:
        c["spotCheck"] = False
        if not c["excluded"]:
            groups[c["speaker"], c["sourceId"]].append(c)
    for rows in groups.values():
        rows.sort(key=lambda c: _digest([c["sourceId"], c["sampleId"], c["original"]["start"], c["original"]["end"]]))
        for c in rows[:(len(rows) + 9) // 10]:
            c["spotCheck"] = True


class VoicebankService:
    def __init__(self, conn, ws, jobs, samples, speech, primitives, edits, emit) -> None:
        self.conn = conn
        self.ws = ws
        self.jobs = jobs
        self.samples = samples
        self.speech = speech
        self.primitives = primitives
        self.edits = edits
        self.emit = emit
        jobs.adopters[JOB_KIND] = self._adopt_search

    @staticmethod
    def presets() -> Dict:
        return _presets()

    def _load(self, project_id: str, version: int | None = None, *, writable: bool = False):
        row = self.conn.execute("SELECT * FROM voicebank_project WHERE id=?", (project_id,)).fetchone()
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
            "SELECT * FROM voicebank_project ORDER BY updated_at DESC, id")]

    def get(self, project_id: str, version: int | None = None) -> Dict:
        row, state = self._load(project_id, version)
        state.setdefault("collectionCoverage", None)
        state.setdefault("searchOptions", dict(DEFAULT_SEARCH_OPTIONS))
        checks = {}
        for slot in state["slots"]:
            slot["stale"] = bool(slot["selected"] and self._stale(slot["selected"], checks))
        for clip in state["clips"]:
            clip["stale"] = self._stale(clip, checks)
        edit = self.edits.latest_for_entity("voicebank_project", project_id)
        state["canUndo"] = edit[1] if edit is not None else self._legacy_revision(project_id) is not None
        return state | _summary(row, state)

    def create(self, name: str, kind: str) -> Dict:
        name = self._name(name)
        project_id = new_id()
        state = {"scope": {}, "aliases": [], "registers": [], "slots": [], "clips": [], "searchCoverage": None,
                 "collectionCoverage": None, "archived": False}
        if kind == "utau":
            state.update(aliases=_presets()["vowels"], registers=[dict(DEFAULT_BAND)])
            state["slots"] = _slots(state)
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

    def _reviewer(self) -> Dict:
        who, session = actor.current(self.conn)
        return {"actor": who, **({"session": session} if session is not None else {})}

    def _changed(self, project_id: str, version: int) -> Dict:
        self.emit("voicebanks.changed", {"id": project_id, "version": version})
        return self.get(project_id)

    def _save(self, row: Any, state: Dict, name: str | None = None, *, result: bool = True):
        name = row["name"] if name is None else name
        self.edits.apply({
            "label": {"code": "voicebank-project", "args": {"name": name}},
            "ops": [{"entity": "voicebank_project", "id": row["id"], "version": row["version"],
                     "fields": {"name": name, "state": state}}],
        }, internal=True)
        return self.get(row["id"]) if result else None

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

    def _bind(self, asset_id: str, start: float, end: float) -> Dict:
        asset, a, b, _ref, window, media = self._sound(asset_id, start, end)
        return self._sound_fields(asset, a, b, window, media)

    def _segment_versions(self, item: Dict, asset: Dict | None = None) -> Dict:
        # Resolve the original analysis lookups, even when the project-local clip has since been trimmed.
        lo, hi = item.get("original", item)["sourceRange"]
        asset = asset if asset is not None else assets.get(self.conn, item["assetId"])
        base = units.base_of(asset)
        linked = item.get("segmentId")
        groups = list(self._groups(base, lo, hi, linked))
        if "original" in item and "text" in item["original"]:
            segs = self.speech.read_segments(item["sourceId"], lo, hi)
            if linked:
                segs = [t for t in segs if t["id"] == linked]
            if self._transcript(segs, groups) != item["original"]["text"]:
                raise CoreError("voicebank-stale", id=item["id"])
        return {r["uid"]: _digest([r["id"], r["speakers"]]) for r in groups}

    @staticmethod
    def _transcript(segments, groups):
        texts = [s["text"] for s in segments] if segments else [r["seg_text"] for r in groups]
        return " ".join((text or "").strip() for text in texts).strip()

    def _groups(self, base, lo, hi, linked=None):
        seg = self.speech._segment(linked) if linked else None
        for run in units.current(self.conn, base, lo, hi):
            rows = units.linked_segments(self.conn, run["uid"])
            ids = [t["id"] for t in rows]
            # 单句语料忽略补边中的邻句。独立标注仍可填补本句。
            if seg and not seg["deleted"] and linked not in ids:
                if ids or run["lo"] >= seg["end"] or run["hi"] <= seg["start"]:
                    continue
            yield dict(run) | {"speakers": dumps(units.speakers(rows)), "segments": ids}

    def verify_item(self, item: Dict, memo: Dict | None = None) -> tuple:
        asset, a, b, ref, window, media = self._sound(item["assetId"], item["start"], item["end"], memo)
        binding = self._sound_fields(asset, a, b, window, media)
        sample_id = item["sampleId"]
        if sample_id and "original" not in item and self.conn.execute(
            "SELECT 1 FROM sample WHERE id=? AND asset_id=? AND candidate_state<>2", (sample_id, item["assetId"])
        ).fetchone() is None:
            raise CoreError("voicebank-stale", id=item["id"])
        if (binding["fingerprint"] != item["fingerprint"] or binding["sourceRange"] != item["sourceRange"]
                or self._segment_versions(item, asset) != item["analysisVersions"]):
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

    def search(self, project_id: str, version: int) -> Dict:
        row, state = self._load(project_id, version, writable=True)
        if row["kind"] != "utau":
            raise _invalid("utau-only")
        ids = self._scope_samples(state["scope"])
        return self.jobs.submit(JOB_KIND, {"id": project_id, "version": version, "db": str(self.ws.db_path),
                                           "samples": ids,
                                           "registers": state["registers"], "aliases": state["aliases"],
                                           "searchOptions": state.get("searchOptions", DEFAULT_SEARCH_OPTIONS),
                                           "supportDir": str(self.speech.support_dir)})

    def _adopt_search(self, job: Dict, result: Dict) -> None:
        params = loads(job["params"])
        row, state = self._load(params["id"], params["version"], writable=True)
        self._require_samples(state["scope"].get("sampleIds", []))
        path = self.jobs.jobs_dir / job["id"] / result["file"]
        winners = loads(path.read_text(encoding="utf-8"))
        ids = list({x["sampleId"] for band in winners.values() for slot in band.values() for x in slot})
        samples = self.samples.rows_by_id(ids)
        keys = speech_keys(self.conn, ids)
        minimum = params.get("searchOptions", DEFAULT_SEARCH_OPTIONS)["minVowelMs"]
        candidate_cache = {}
        for slot in state["slots"]:
            ranked = winners[slot["registerId"]][slot["alias"]]
            items = []
            source_intervals = set()
            for x in ranked:
                sample_id = x["sampleId"]
                sample = samples.get(sample_id)
                if sample is None or sample_id not in keys or x["indexKey"] != f"{sample_id}:{keys[sample_id][0]}":
                    continue
                cache_key = (sample_id, x["start"], x["onset"], x["end"], x.get("trimLabel"))
                if cache_key not in candidate_cache:
                    try:
                        candidate_cache[cache_key] = self._candidate(sample, x)
                    except CoreError:
                        candidate_cache[cache_key] = None
                item = candidate_cache[cache_key]
                if item is None or vowel_duration_ms(item) < minimum:
                    continue
                occurrence = source_interval_key(item["sourceId"], *item["sourceRange"])
                if occurrence in source_intervals:
                    continue
                source_intervals.add(occurrence)
                items.append(item)
                if len(items) == CANDIDATE_LIMIT:
                    break
            slot["candidates"] = items
        state["searchCoverage"] = result["coverage"]
        self._save(row, state, result=False)

    def _candidate(self, sample: Dict, x: Dict) -> Dict:
        asset_id, source_id = sample["asset_id"], sample["source_id"]
        item = {k: v for k, v in x.items() if k not in {"indexKey", "trimLabel"}}
        item["speaker"] = item["speaker"].removeprefix("character:")
        end = x["end"]
        if "trimLabel" in x:
            limit = aligned_vowel_end(self.speech.for_asset(asset_id, x["start"], end), x["onset"], x["trimLabel"])
            if limit is None:
                raise _invalid("vowel-not-aligned")
            end = min(end, limit)
        asset, start, bounded_end, _ref, window, media = self._sound(asset_id, x["start"], end)
        duration = vowel_duration_ms({"end": bounded_end, "onset": x["onset"]})
        if duration < MIN_VOWEL_MS:
            raise _invalid("short-vowel")
        if duration < SHORT_VOWEL_MS and "short-vowel" not in item["issues"]:
            item["issues"] = [*item["issues"], "short-vowel"]
        binding = self._sound_fields(asset, start, bounded_end, window, media)
        segs = self.speech.read_segments(source_id, *binding["sourceRange"])
        text = " ".join((s["text"] or "").strip() for s in segs).strip()
        context = [sample["start"], sample["end"]]
        if segs:
            mapping = Mapping.of(asset["mapping"])
            context = [
                mapping.to_local(max(mapping.source_start, min(s["start"] for s in segs))),
                mapping.to_local(min(mapping.source_end, max(s["end"] for s in segs))),
            ]
        item.update(binding, id=_digest([x["sampleId"], x["start"], x["onset"], end])[:24],
                    assetId=asset_id, sourceId=source_id, text=text, contextRange=context)
        item["analysisVersions"] = self._segment_versions(item, asset)
        return item

    def _update_slot(self, state: Dict, edit: Dict) -> None:
        slot = _item(state["slots"], edit["id"])
        selected = slot["selected"]
        if "selectedId" in edit:
            chosen_id = edit["selectedId"]
            if chosen_id is None:
                selected = None
            elif selected is None or selected["id"] != chosen_id or self._stale(selected):
                selected = deepcopy(_item(slot["candidates"], chosen_id))
        if selected is None:
            if any(k in edit for k in ("start", "end", "oto")) or edit.get("approve"):
                raise _invalid("candidate-required")
            slot.update(selected=None, oto=None, approved=False, reviewer=None)
            return
        oto = _oto(selected) if selected != slot["selected"] else slot["oto"]
        if "start" in edit or "end" in edit:
            self.verify_item(selected)
            selected = dict(selected)
            start, end = edit.get("start", selected["start"]), edit.get("end", selected["end"])
            if not start <= selected["onset"] < end:
                raise _invalid("candidate-onset")
            selected.update(self._bind(selected["assetId"], start, end))
            selected["analysisVersions"] = self._segment_versions(selected)
            oto = _oto(selected)
        oto = edit.get("oto", oto)
        _check_oto(oto, selected)
        if selected != slot["selected"] or oto != slot["oto"]:
            slot.update(approved=False, reviewer=None)
        slot.update(selected=selected, oto=oto)
        if "approve" in edit:
            if edit["approve"]:
                self.verify_item(selected)
            slot.update(approved=edit["approve"], reviewer=self._reviewer() if edit["approve"] else None)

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
                state.update(scope=scope, searchCoverage=None, collectionCoverage=None)
                for slot in state["slots"]:
                    slot["candidates"] = []
        if "searchOptions" in p:
            if row["kind"] != "utau":
                raise _invalid("utau-only")
            options = p["searchOptions"]
            if options["minVowelMs"] < MIN_VOWEL_MS:
                raise _invalid("vowel-minimum")
            if options != state.get("searchOptions", DEFAULT_SEARCH_OPTIONS):
                state.update(searchOptions=options, searchCoverage=None)
                for slot in state["slots"]:
                    slot["candidates"] = []
        if "aliases" in p or "registers" in p:
            if row["kind"] != "utau":
                raise _invalid("utau-only")
            aliases = _preset_aliases(p["aliases"]) if "aliases" in p else state["aliases"]
            bands = _bands(p["registers"]) if "registers" in p else state["registers"]
            if len(aliases) * len(bands) > MAX_SLOTS:
                raise _invalid("too-many-slots")
            old_alias = {x["alias"]: x["phones"] for x in state["aliases"]}
            old_bands = {x["id"]: [x[k] for k in ("captureMinMidi", "captureMidi", "captureMaxMidi")] for x in state["registers"]}
            changed_alias = {x["alias"] for x in aliases if old_alias.get(x["alias"]) != x["phones"]}
            changed_bands = {x["id"] for x in bands if old_bands.get(x["id"]) != [x[k] for k in ("captureMinMidi", "captureMidi", "captureMaxMidi")]}
            state.update(aliases=aliases, registers=bands)
            state["slots"] = [x for x in state["slots"] if x["alias"] not in changed_alias and x["registerId"] not in changed_bands]
            state["slots"] = _slots(state)
            if changed_alias or changed_bands:
                state["searchCoverage"] = None
        if "slot" in p:
            self._update_slot(state, p["slot"])
        edits = [*p.get("clips", []), *([p["clip"]] if "clip" in p else [])]
        for edit in edits:
            self._update_clip(row["id"], _item(state["clips"], edit["id"]), edit)
        if p.get("refresh"):
            for slot in state["slots"]:
                if slot["selected"] and self._stale(slot["selected"]):
                    slot.update(approved=False, reviewer=None)
            for clip in state["clips"]:
                if self._stale(clip):
                    clip["approvals"] = dict.fromkeys(TARGETS)
        if edits:
            _spot_check(state["clips"])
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

    def collect(self, project_id: str, version: int, sample_ids: list[str] | None = None) -> Dict:
        row, state = self._load(project_id, version, writable=True)
        if row["kind"] != "corpus":
            raise _invalid("corpus-only")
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
        coverage = {"attempted": 0, "added": 0, "duplicates": 0, "noAnalysis": 0, "unavailable": 0}
        for seed in seeds:
            coverage["attempted"] += 1
            try:
                clip = self._make_clip(seed, positions)
            except CoreError:
                if fixed:
                    raise
                coverage["unavailable"] += 1
                continue
            if clip is None:
                coverage["noAnalysis"] += 1
                continue
            key = (clip["assetId"], clip["start"], clip["end"])
            if key in seen:
                coverage["duplicates"] += 1
                continue
            seen.add(key)
            state["clips"].append(clip)
            coverage["added"] += 1
        state["collectionCoverage"] = coverage
        _spot_check(state["clips"])
        return self._save(row, state)

    def _make_clip(self, seed: Dict, memo: Dict | None = None) -> Dict | None:
        asset_id, start, end = seed["asset_id"], seed["start"], seed["end"]
        asset, start, end, _ref, window, media = self._sound(asset_id, start, end, memo)
        if not units.voiced(asset):
            return None
        binding = self._sound_fields(asset, start, end, window, media)
        m = Mapping.of(asset["mapping"])
        base = units.base_of(asset)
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
        versions = {}
        people = {p["name"] if isinstance(p, dict) else p for p in seed.get("people", [])}
        phones = []
        partial = False
        represented = set()
        groups = list(self._groups(base, *binding["sourceRange"], linked["id"] if linked is not None else None))
        for run in groups:
            represented.update(run["segments"])
            people.update(loads(run["speakers"]) or [])
            versions[run["uid"]] = _digest([run["id"], run["speakers"]])
            for p in units.to_reader(loads(run["result"])["phones"], m):
                a, b = max(start, p["start"]), min(end, p["end"])
                if b - a <= 1e-6:
                    continue
                if p["label"] not in _PAUSES and (p.get("clipped") or a > p["start"] + 1e-6 or b < p["end"] - 1e-6):
                    partial = True
                phones.append({"label": p["label"], "start": a, "end": b})
        if not versions:
            return None
        issues = []
        if any(seg["id"] not in represented for seg in segments):
            issues.append("missing-alignment")
        if partial:
            issues.append("clipped-phones")
        phones.sort(key=lambda p: (p["start"], p["end"], p["label"]))
        if any(a["end"] > b["start"] + 1e-6 for a, b in zip(phones, phones[1:])):
            # Preserve the untouched auto analysis separately so it can be compared after repair.
            issues.append("overlapping-phones")
        original = {"start": start, "end": end, "sourceRange": binding["sourceRange"],
                    "text": self._transcript(segments, groups),
                    "phones": phones, "speaker": next(iter(people)) if len(people) == 1 else ""}
        item = {
            **binding, **original, "id": _digest([asset_id, start, end])[:24], "sampleId": seed["id"], "assetId": asset_id,
            "sourceId": seed["source_id"], "original": deepcopy(original), "analysisVersions": versions,
            "approvals": dict.fromkeys(TARGETS), "excluded": False, "stale": False,
            "spotCheck": False, "issues": issues, "validation": None,
        }
        if linked is not None:
            item["segmentId"] = linked["id"]
        self._quality(item)
        return item

    @staticmethod
    def _quality(clip: Dict) -> None:
        current = {"short-clip", "long-clip", "missing-text", "missing-speaker", "missing-phones", "edge-alignment"}
        issues = [issue for issue in clip["issues"] if issue not in current]
        duration = clip["end"] - clip["start"]
        if duration < 1:
            issues.append("short-clip")
        elif duration > 15:
            issues.append("long-clip")
        if not clip["text"].strip():
            issues.append("missing-text")
        if not clip["speaker"].strip():
            issues.append("missing-speaker")
        voiced = [p for p in clip["phones"] if p["label"] not in _PAUSES]
        if not voiced:
            issues.append("missing-phones")
        elif voiced[0]["start"] - clip["start"] < 0.02 or clip["end"] - voiced[-1]["end"] < 0.02:
            issues.append("edge-alignment")
        clip["issues"] = issues

    def _refresh_clip(self, clip: Dict) -> None:
        original = clip["original"]
        segment = self.speech._segment(clip["segmentId"]) if "segmentId" in clip else None
        if "segmentId" in clip and (segment is None or segment["deleted"]):
            raise CoreError("voicebank-stale", id=clip["id"])
        start, end = original["start"], original["end"]
        people = []
        if clip["sampleId"]:
            # 字幕候选刷新后可能不再存在。沿用已经收集的区间，不能猜测替换的采样。
            sample = self.samples.rows_by_id([clip["sampleId"]]).get(clip["sampleId"])
            if sample and sample["asset_id"] == clip["assetId"]:
                start, end = sample["start"], sample["end"]
                people = sample["people"]
            elif original["speaker"] and segment is None:
                people = [original["speaker"]]
        elif segment is not None:
            m = Mapping.of(assets.get(self.conn, clip["assetId"])["mapping"])
            start = m.to_local(max(segment["start"], m.source_start))
            end = m.to_local(min(segment["end"], m.source_end))
        seed = {"id": clip["sampleId"], "asset_id": clip["assetId"], "source_id": clip["sourceId"],
                "start": start, "end": end, "people": people, "_segment": segment}
        updated = self._make_clip(seed)
        if updated is None:
            raise _invalid("no-analyzed-speech")
        clip.update(updated, id=clip["id"], excluded=clip["excluded"], validation=clip.get("validation"))

    def _update_clip(self, project_id: str, clip: Dict, edit: Dict) -> None:
        if edit.get("refresh"):
            self._refresh_clip(clip)
        previous = {k: clip[k] for k in DATA_FIELDS}
        if "start" in edit or "end" in edit:
            self.verify_item(clip)
            clip.update(self._bind(clip["assetId"], edit.get("start", clip["start"]), edit.get("end", clip["end"])))
            clip["phones"] = [
                {**p, "start": max(clip["start"], p["start"]), "end": min(clip["end"], p["end"])}
                for p in clip["phones"] if min(clip["end"], p["end"]) > max(clip["start"], p["start"])
            ]
            if clip["phones"] != previous["phones"]:
                clip["issues"] = list(dict.fromkeys([*clip["issues"], "clipped-phones"]))
        for key in ("text", "speaker"):
            if key in edit:
                clip[key] = edit[key].strip()
        if len(clip["speaker"]) > 120 or any(c in clip["speaker"] for c in "/\\|\r\n\x00"):
            raise _invalid("speaker")
        if len(clip["text"]) > 16000 or "\x00" in clip["text"]:
            raise _invalid("text")
        if "phones" in edit and "alignmentJobId" in edit:
            raise _invalid("ambiguous-alignment")
        if "phones" in edit or "alignmentJobId" in edit:
            if "alignmentJobId" in edit:
                proposal = self.realign_results(project_id, edit["alignmentJobId"])
                if proposal["clipId"] != clip["id"] or proposal["stale"]:
                    raise _invalid("stale-alignment")
                phones = proposal["phones"]
                meta = self._alignment_meta(edit["alignmentJobId"], project_id)
                if meta["input"] != self._align_key(clip):
                    raise _invalid("stale-alignment")
            else:
                phones = edit["phones"]
            _check_phones(phones, clip["start"], clip["end"])
            clip["phones"] = phones
            clip["issues"] = [s for s in clip["issues"] if s not in {"missing-alignment", "clipped-phones", "overlapping-phones"}]
        if edit.get("excluded", clip["excluded"]) != clip["excluded"]:
            clip["excluded"] = edit["excluded"]
            clip["approvals"] = dict.fromkeys(TARGETS)
        if "validation" in edit:
            clip["validation"] = edit["validation"]
        if any(clip[k] != previous[k] for k in ("start", "end", "speaker")):
            clip["approvals"] = dict.fromkeys(TARGETS)
        if clip["text"] != previous["text"]:
            clip["approvals"].update({"gpt-sovits": None, "diffsinger": None})
        if clip["phones"] != previous["phones"]:
            clip["approvals"]["diffsinger"] = None
        if "approve" in edit:
            target = edit.get("target")
            if target not in TARGETS:
                raise _invalid("approval-target")
            if edit["approve"]:
                self.verify_item(clip)
                if clip["excluded"] or not clip["speaker"] or (target != "so-vits-svc" and not clip["text"]):
                    raise _invalid("clip-incomplete")
                if target == "gpt-sovits" and any(char in clip["text"] for char in "|\n\r"):
                    raise _invalid("gpt-text")
                if target == "so-vits-svc" and clip["end"] - clip["start"] < 0.3:
                    raise _invalid("svc-too-short")
                if target == "diffsinger":
                    if not any(p["label"] not in _PAUSES for p in clip["phones"]):
                        raise _invalid("clip-incomplete")
                    if any("/" in p["label"] or any(char.isspace() for char in p["label"]) for p in clip["phones"]):
                        raise _invalid("phoneme-label")
                    _check_phones(clip["phones"], clip["start"], clip["end"])
            clip["approvals"][target] = self._reviewer() if edit["approve"] else None
        self._quality(clip)

    @staticmethod
    def _align_key(clip: Dict) -> str:
        return _digest([clip["assetId"], clip["start"], clip["end"], clip["text"], clip["fingerprint"],
                        clip["analysisVersions"], clip["phones"]])

    def realign(self, project_id: str, version: int, clip_id: str) -> Dict:
        _row, state = self._load(project_id, version, writable=True)
        clip = _item(state["clips"], clip_id)
        self.verify_item(clip)
        if not clip["text"].strip():
            raise _invalid("missing-text")
        ref = {k: clip[k] for k in ("assetId", "start", "end")}
        item = {"idx": 0, "text": clip["text"], **self.primitives.audio(ref)}
        extra = self.primitives._model_params()
        extra["voicebank"] = {"id": project_id, "clipId": clip_id, "input": self._align_key(clip)}
        return self.primitives._submit("speech.align", [item], extra)

    def _alignment_meta(self, job_id: str, project_id: str) -> Dict:
        job = self.conn.execute("SELECT kind,params FROM job WHERE id=?", (job_id,)).fetchone()
        if job is None:
            raise CoreError("job-not-found", id=job_id)
        meta = loads(job["params"]).get("voicebank") or {}
        if job["kind"] != "speech.align" or meta.get("id") != project_id:
            raise _invalid("alignment-job")
        return meta

    def realign_results(self, project_id: str, job_id: str) -> Dict:
        meta = self._alignment_meta(job_id, project_id)
        _row, state = self._load(project_id)
        clip = _item(state["clips"], meta["clipId"])
        result = self.primitives.results(job_id, "speech.align", limit=1)
        if not result or "result" not in result[0]:
            raise _invalid("alignment-result-unavailable")
        phones = [
            {"label": p["label"], "start": p["start"], "end": p["end"]}
            for p in result[0]["result"]["phones"] if p["end"] > p["start"]
        ]
        return {"clipId": clip["id"], "phones": phones, "stale": self._stale(clip) or self._align_key(clip) != meta["input"]}
