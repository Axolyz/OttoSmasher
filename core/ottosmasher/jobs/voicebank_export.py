"""Render approved voicebank clips in the job directory before Core publishes the package."""

from __future__ import annotations

import csv
import json
import math
import os
import re
import sqlite3
from collections import Counter, defaultdict
from dataclasses import asdict
from pathlib import Path
from typing import TYPE_CHECKING, Any
from zipfile import ZIP_DEFLATED, ZipFile

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

from ..core import assets
from ..core.errors import CoreError
from ..domain.mapping import Mapping, check_range
from ..media import decode, probe

if TYPE_CHECKING:
    from ..store.workspace import Workspace
    from .worker import Ctx

JOB_KIND = "voicebank.export"
RATE = 44_100
TARGETS = ("utau", "gpt-sovits", "so-vits-svc", "diffsinger")
_NOTES = ("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")
_SILENCE = {"pau": "SP", "sil": "SP", "sp": "SP", "br": "AP"}
_NO_ALIASES = re.compile(r"[,=\r\n\t]")
_COMPONENT = re.compile(r"[^a-zA-Z0-9_]+")


def _invalid(reason: str, item: dict[str, Any] | None = None) -> CoreError:
    return CoreError("voicebank-export-invalid", reason=reason, id=(item or {}).get("id", ""))


def path_component(name: str) -> str:
    return _COMPONENT.sub("_", name).strip("_").lower()[:48] or "voice"


def _note(midi: int) -> str:
    return f"{_NOTES[midi % 12]}{midi // 12 - 1}"


def _write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")


def _write_json(path: Path, value: Any) -> None:
    _write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def _write_csv(path: Path, fields: list[str], rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        writer.writerows(rows)


def _named_roles(items: list[dict[str, Any]]) -> dict[str, str]:
    names = sorted({item["speaker"].strip() for item in items})
    return {name: f"speaker_{index:03d}_{path_component(name)}" for index, name in enumerate(names, start=1)}


def freeze_audio(conn: sqlite3.Connection, ws: Workspace, item: dict[str, Any]) -> dict[str, Any]:
    """Resolve once so reruns and background work cannot silently switch to another audio file."""
    asset = assets.get(conn, item["assetId"])
    start, end = check_range(item["start"], item["end"], asset["duration"], frame=1 / assets.rate_of(conn, asset))
    ref, window, media = assets.locate(conn, ws.root, asset, start, end)
    assets.check_media(media)
    rate = ref.sample_rate
    a, b = round(window.to_file(start) * rate), round(window.to_file(end) * rate)
    lo, hi = window.to_local(a / rate, frame=1 / rate), window.to_local(b / rate, frame=1 / rate)
    if hi <= lo or b <= a:
        raise _invalid("wav-duration", item)
    return {
        "ref": asdict(ref), "a": a, "b": b, "assetStart": lo, "assetEnd": hi,
        "snapshot": media["snapshot"], "mapping": Mapping.of(asset["mapping"]).crop(lo, hi).to_list(),
    }


def _output_frames(audio: dict[str, Any]) -> int:
    return round((audio["b"] - audio["a"]) * RATE / audio["ref"]["sample_rate"])


def _write_audio(path: Path, item: dict[str, Any], cache: Path) -> int:
    audio = item["audio"]
    ref = decode.StreamRef(**audio["ref"])
    probe.check_unchanged(ref.path, audio["snapshot"])
    a, b = audio["a"], audio["b"]
    pcm = decode.decode_frames(ref, a, b, cache=cache)
    probe.check_unchanged(ref.path, audio["snapshot"])
    if len(pcm) != b - a or not np.isfinite(pcm).all():
        raise _invalid("wav-duration", item)
    mono = pcm.mean(axis=1)
    if ref.sample_rate != RATE:
        divisor = math.gcd(RATE, ref.sample_rate)
        mono = resample_poly(mono, RATE // divisor, ref.sample_rate // divisor)
    size = _output_frames(audio)
    if not size or len(mono) < size:
        raise _invalid("wav-duration", item)
    path.parent.mkdir(parents=True, exist_ok=True)
    wavfile.write(path, RATE, np.rint(np.clip(mono[:size] * 32768.0, -32768, 32767)).astype("<i2"))
    # PCM16, mono, no peak normalization or cropping of quiet material.
    return size


def _span(phones: list[dict[str, Any]], audio: dict[str, Any], size: int,
          item: dict[str, Any]) -> list[tuple[str, int, int]]:
    """Approved asset times -> rendered WAV samples. Gaps in the approved alignment are spaces."""
    start = audio["assetStart"]
    result = []
    current = 0
    has_phone = False
    for phone in phones:
        label = _SILENCE.get(phone["label"], phone["label"])
        if not label or any(char.isspace() for char in label) or "/" in label:
            raise _invalid("phoneme-label", item)
        a = max(0, min(size, round((phone["start"] - start) * RATE)))
        b = max(0, min(size, round((phone["end"] - start) * RATE)))
        if a < current or b < a:
            raise _invalid("phoneme-order", item)
        if b == a:
            if label == "SP":
                continue
            raise _invalid("phoneme-duration", item)
        if a > current:
            result.append(("SP", current, a))
        result.append((label, a, b))
        current = b
        has_phone |= label not in ("SP", "AP")
    if not has_phone:
        raise _invalid("phoneme-required", item)
    if current < size:
        result.append(("SP", current, size))
    return result


def _oto_values(item: dict[str, Any], frames: int) -> list[float]:
    oto = item["oto"]
    values = [float(oto[key]) for key in ("offset", "consonant", "cutoff", "preutter", "overlap")]
    offset, fixed, cutoff, preutter, overlap = values
    duration = frames / RATE * 1000
    usable_end = offset - cutoff if cutoff < 0 else duration - cutoff
    # OTO time marks are relative to offset, except a positive cutoff measured back from file end.
    if (not all(math.isfinite(x) for x in values) or not 0 <= offset < usable_end <= duration + .5
            or not 0 <= preutter <= fixed <= usable_end - offset + .5 or overlap > preutter):
        raise _invalid("utau-oto", item)
    return values


def _pitch_map(registers: list[dict[str, Any]]) -> dict[int, str]:
    capture = [reg["captureMidi"] for reg in registers]
    if len(capture) != len(set(capture)):
        raise _invalid("utau-pitch-duplicate")
    pitch_map: dict[int, str] = {}
    for reg in registers:
        low, high = reg["minMidi"], reg["maxMidi"]
        if not 0 <= low <= high <= 127 or not 0 <= reg["captureMidi"] <= 127:
            raise _invalid("utau-pitch-range")
        for midi in range(low, high + 1):
            if midi in pitch_map:
                raise _invalid("utau-pitch-overlap")
            pitch_map[midi] = f'_{_note(reg["captureMidi"])}'
    return pitch_map


def export_issues(params: dict[str, Any]) -> list[CoreError]:
    """Report package and item errors using the exact bounds the worker will render."""
    target, items = params["target"], params["items"]
    if target not in TARGETS or not items:
        return [_invalid("empty-export")]
    if any(char in params["name"] for char in "\r\n"):
        return [_invalid("invalid-name")]
    issues: list[CoreError] = []
    if target == "utau":
        try:
            _pitch_map(params["registers"])
        except CoreError as exc:
            issues.append(exc)
        registers = {reg["id"] for reg in params["registers"]}
        seen: set[tuple[str, str]] = set()
        for item in items:
            alias, reg = item["alias"], item["registerId"]
            key = (alias.casefold(), reg)
            if not alias.strip() or _NO_ALIASES.search(alias) or key in seen or reg not in registers:
                issues.append(_invalid("utau-alias", item))
                continue
            seen.add(key)
            try:
                _oto_values(item, _output_frames(item["audio"]))
            except CoreError as exc:
                issues.append(exc)
        return issues
    counts = Counter(item["speaker"].strip() for item in items)
    phonemes: set[str] = set()
    for item in items:
        try:
            speaker = item["speaker"].strip()
            if not speaker:
                raise _invalid("speaker-required", item)
            frames = _output_frames(item["audio"])
            if frames <= 0:
                raise _invalid("wav-duration", item)
            if target == "gpt-sovits":
                text = item["text"].strip()
                if not text or any(char in text for char in "|\n\r"):
                    raise _invalid("gpt-text", item)
            elif target == "so-vits-svc":
                if frames < round(RATE * .3):
                    raise _invalid("svc-too-short", item)
                if counts[speaker] < 3:
                    raise _invalid("svc-speaker-needs-three", item)
            else:
                phonemes.update(label for label, _, _ in _span(item.get("phones", []), item["audio"], frames, item))
        except CoreError as exc:
            issues.append(exc)
    if target == "diffsinger" and not issues:
        # DiffSinger's acoustic binarizer always checks that both reserved phones occur in the corpus.
        missing = {"SP", "AP"} - phonemes
        if missing == {"SP", "AP"}:
            issues.append(_invalid("diffsinger-silence-and-breath-required"))
        elif "SP" in missing:
            issues.append(_invalid("diffsinger-silence-required"))
        elif "AP" in missing:
            issues.append(_invalid("diffsinger-breath-required"))
        validation_count = len(_validation_ids(items)[0])
        if not validation_count:
            issues.append(_invalid("diffsinger-validation-required"))
        elif validation_count == len(items):
            issues.append(_invalid("diffsinger-training-required"))
    return issues


def validate_export(params: dict[str, Any]) -> None:
    issues = export_issues(params)
    if issues:
        raise issues[0]


def _write_utau(package: Path, params: dict[str, Any], rendered: list[dict[str, Any]]) -> None:
    registers = {reg["id"]: reg for reg in params["registers"]}
    multiple = len(registers) > 1
    oto_rows: dict[str, list[str]] = defaultdict(list)
    for item in rendered:
        reg_id = item["registerId"]
        suffix = f'_{_note(registers[reg_id]["captureMidi"])}' if multiple else ""
        alias = item["alias"] + suffix
        values = _oto_values(item, item["frames"])
        numbers = ",".join(f"{value:.3f}" for value in values)
        file = Path(item["file"])
        oto_rows[str(file.parent)].append(f"{file.name}={alias},{numbers}")
    for directory, rows in oto_rows.items():
        _write_text(package / directory / "oto.ini", "\n".join(rows) + "\n")
    _write_text(package / "character.txt", f'name={params["name"]}\n')
    # Explicitly declare the text encoding to OpenUtau while retaining classic flat metadata.
    _write_text(package / "character.yaml", "text_file_encoding: utf-8\n")
    if multiple:
        pitch_map = _pitch_map(params["registers"])
        _write_text(package / "prefix.map", "".join(f"{_note(midi)}\t\t{suffix}\n" for midi, suffix in sorted(pitch_map.items())))


def _write_gpt(package: Path, rendered: list[dict[str, Any]]) -> None:
    rows: dict[str, list[str]] = defaultdict(list)
    for item in rendered:
        text = item["text"].strip()
        role = item["role"]
        local = Path(item["file"]).relative_to(role).as_posix()
        rows[role].append(f"{local}|{role}|ja|{text}")
    for role, lines in rows.items():
        _write_text(package / role / "annotation.list", "\n".join(lines) + "\n")


def _validation_ids(items: list[dict[str, Any]]) -> tuple[set[str], str]:
    """Hold out a complete source unless clips in it were explicitly placed in both splits."""
    explicit = [item for item in items if item.get("validation") is not None]
    validation_sources = {item["sourceId"] for item in explicit if item["validation"]}
    train_sources = {item["sourceId"] for item in explicit if not item["validation"]}
    if validation_sources:
        validation = {item["id"] for item in items if item.get("validation") is True
                      or (item.get("validation") is None and item["sourceId"] in validation_sources - train_sources)}
        return validation, "manual"
    sources = Counter(item["sourceId"] for item in items)
    eligible = sources.keys() - train_sources
    if len(sources) > 1 and eligible:
        test_source = min(eligible, key=lambda source: (sources[source], source))
        return {item["id"] for item in items if item["sourceId"] == test_source}, "manual" if explicit else "source"
    last_auto = next((item["id"] for item in reversed(items) if item.get("validation") is None), None)
    validation = {last_auto} if len(items) > 1 and last_auto is not None else set()
    return validation, "manual" if explicit else "clip"


def _write_diffsinger(package: Path, rendered: list[dict[str, Any]]) -> dict[str, Any]:
    rows: dict[str, list[dict[str, Any]]] = defaultdict(list)
    recordings: dict[str, list[dict[str, Any]]] = defaultdict(list)
    phonemes = set()
    for item in rendered:
        spans = _span(item.get("phones", []), item["audio"], item["frames"], item)
        labels = [label for label, _, _ in spans]
        phonemes.update(labels)
        wave = Path(item["file"])
        rows[item["role"]].append({
            "name": wave.stem, "ph_seq": " ".join(labels),
            "ph_dur": " ".join(f"{(b - a) / RATE:.9f}" for _, a, b in spans),
        })
        recordings[item["role"]].append(item)
        _write_text(
            package / wave.with_suffix(".lab"),
            "".join(f"{round(a * 10_000_000 / RATE)} {round(b * 10_000_000 / RATE)} {label}\n" for label, a, b in spans),
        )
    # Minimal training vocabulary built from the actual corpus. A lyric dictionary is a separate inference asset.
    _write_text(package / "dictionaries" / "ja.txt", "".join(f"{p}\t{p}\n" for p in sorted(phonemes - {"AP", "SP"})))
    datasets = []
    coverage: dict[str, Any] = {}
    validation_ids, split_policy = _validation_ids(rendered)
    for speaker_id, (role, role_items) in enumerate(sorted(recordings.items())):
        _write_csv(package / "dataset" / role / "transcriptions.csv", ["name", "ph_seq", "ph_dur"], rows[role])
        validation = [Path(item["file"]).stem for item in role_items if item["id"] in validation_ids]
        for item in role_items:
            item["split"] = "validation" if item["id"] in validation_ids else "train"
        datasets.append({"speaker": role, "spk_id": speaker_id, "language": "ja",
                         "raw_data_dir": f"dataset/{role}", "test_prefixes": validation})
        train_counts: Counter[str] = Counter()
        validation_counts: Counter[str] = Counter()
        for row in rows[role]:
            counts = validation_counts if row["name"] in validation else train_counts
            counts.update(row["ph_seq"].split())
        coverage[role] = {"splitPolicy": split_policy, "trainClips": len(role_items) - len(validation),
                          "validationClips": len(validation),
                          "trainingPhones": dict(train_counts), "validationPhones": dict(validation_counts),
                          "missingFromTraining": sorted(set(validation_counts) - set(train_counts))}
    _write_json(package / "datasets.yaml", {
        "num_spk": len(datasets), "num_lang": 1, "use_spk_id": len(datasets) > 1,
        "dictionaries": {"ja": "dictionaries/ja.txt"}, "datasets": datasets,
    })
    return coverage


def _destination(target: str, item: dict[str, Any], name: str, role: str,
                 registers: dict[str, dict[str, Any]]) -> Path:
    wav = f"{name}.wav"
    if target == "utau":
        return Path(_note(registers[item["registerId"]]["captureMidi"])) / wav if len(registers) > 1 else Path(wav)
    if target == "gpt-sovits":
        return Path(role) / "wavs" / wav
    if target == "so-vits-svc":
        return Path("dataset_raw") / role / wav
    return Path("dataset") / role / "wavs" / wav


def run_job(params: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    """Output stays private until the scheduler sees a successful, uncancelled worker."""
    validate_export(params)
    target = params["target"]
    items = params["items"]
    package = ctx.job_dir / "voicebank"
    package.mkdir()
    roles = {} if target == "utau" else _named_roles(items)
    registers = {reg["id"]: reg for reg in params.get("registers", [])}
    rendered = []
    first_error = None
    for index, item in enumerate(items, start=1):
        ctx.progress("encoding", index - 1, len(items))
        role = "" if target == "utau" else roles[item["speaker"].strip()]
        relative = _destination(target, item, f"clip_{index:06d}", role, registers)
        try:
            n = _write_audio(package / relative, item, Path(params["cache"]))
        except CoreError as exc:
            ctx.emit({"type": "item", "idx": index - 1, "status": "failed", "error": exc.to_wire()})
            if first_error is None:
                first_error = _invalid(exc.args_.get("reason", exc.code), item)
            continue
        except OSError as exc:
            error = CoreError("job-exception", type=type(exc).__name__, message=str(exc))
            ctx.emit({"type": "item", "idx": index - 1, "status": "failed", "error": error.to_wire()})
            raise _invalid("publish-failed", item) from exc
        ctx.emit({"type": "item", "idx": index - 1, "status": "ok"})
        rendered.append({**item, "file": relative.as_posix(), "role": role, "frames": n})
    if first_error is not None:
        raise first_error
    metadata = {}
    if target == "utau":
        _write_utau(package, params, rendered)
        metadata = {"registers": params["registers"], "partial": params["partial"]}
    elif target == "gpt-sovits":
        _write_gpt(package, rendered)
    elif target == "diffsinger":
        metadata = {"phonemeCoverage": _write_diffsinger(package, rendered)}
    for item in rendered:
        audio = item["audio"]
        try:
            probe.check_unchanged(audio["ref"]["path"], audio["snapshot"])
        except CoreError as exc:
            raise _invalid(exc.code, item) from exc
    _write_json(package / "manifest.json", {
        "schema": 1, "name": params["name"], "target": target, "sampleRate": RATE,
        "projectId": params["projectId"], "projectVersion": params["version"], "scope": params["scope"],
        **metadata,
        "items": [
            {key: value for key, value in item.items() if key not in {"audio", "phones"}}
            | {"mapping": _rendered_mapping(item)}
            for item in rendered
        ],
    })
    if target == "utau":
        files = sorted(path for path in package.rglob("*") if path.is_file())
        prefix = Path(f'{path_component(params["name"])}-bank')
        with ZipFile(package / "voicebank.zip", "w", compression=ZIP_DEFLATED) as archive:
            for path in files:
                archive.write(path, (prefix / path.relative_to(package)).as_posix())
    ctx.progress("encoding", len(items), len(items))
    return {"stage": str(package), "target": target, "count": len(items)}


def _rendered_mapping(item: dict[str, Any]) -> list[list[float]]:
    mapping = Mapping.of(item["audio"]["mapping"])
    # Resampling rounds frame count. Reexpress the same source interval on the output WAV clock.
    duration = item["frames"] / RATE
    inner = Mapping(((0.0, 0.0), (duration, mapping.duration)))
    return mapping.compose(inner).to_list()


def publish(job_dir: Path, destination: Path, result: dict[str, Any]) -> None:
    """The Core adopter runs only after the worker succeeds and cancellation has been checked."""
    stage = job_dir / "voicebank"
    if not (stage / "manifest.json").is_file():
        raise _invalid("missing-stage")
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        raise CoreError("export-exists", path=str(destination))
    try:
        os.rename(stage, destination)
    except OSError as exc:
        raise _invalid("publish-failed") from exc
    result.pop("stage", None)
    result["path"] = str(destination)
