"""Render selected training corpus clips in the job directory before Core publishes the package."""

from __future__ import annotations

import json
import math
import os
import re
import sqlite3
from collections import defaultdict
from dataclasses import asdict
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
from scipy.io import wavfile
from scipy.signal import resample_poly

from ..store.workspace import ensure_output, output_failure
from ..core import assets
from ..core.errors import CoreError
from ..domain.mapping import Mapping, check_range
from ..media import decode, probe

if TYPE_CHECKING:
    from ..store.workspace import Workspace
    from .worker import Ctx

JOB_KIND = "voicebank.export"
RATE = 44_100
TARGETS = ("wav", "wav-text", "gpt-sovits", "so-vits-svc")
_COMPONENT = re.compile(r"[^a-zA-Z0-9_]+")


def _invalid(reason: str, item: dict[str, Any] | None = None) -> CoreError:
    return CoreError("voicebank-export-invalid", reason=reason, id=(item or {}).get("id", ""))


def path_component(name: str) -> str:
    return _COMPONENT.sub("_", name).strip("_").lower()[:48] or "voice"


def _write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8", newline="\n")


def _write_json(path: Path, value: Any) -> None:
    _write_text(path, json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def _named_roles(items: list[dict[str, Any]]) -> dict[str, str]:
    names = sorted({item["speaker"].strip() for item in items})
    return {name: f"speaker_{index:03d}_{path_component(name)}" if name else "unassigned" for index, name in enumerate(names, start=1)}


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


def _decode_audio(item: dict[str, Any], cache: Path) -> tuple[np.ndarray, int]:
    audio = item["audio"]
    ref = decode.StreamRef(**audio["ref"])
    probe.check_unchanged(ref.path, audio["snapshot"])
    a, b = audio["a"], audio["b"]
    pcm = decode.decode_frames(ref, a, b, cache=cache)
    probe.check_unchanged(ref.path, audio["snapshot"])
    if len(pcm) != b - a or not np.isfinite(pcm).all():
        raise _invalid("wav-duration", item)
    return pcm, ref.sample_rate


def _write_audio(path: Path, item: dict[str, Any], cache: Path) -> int:
    audio = item["audio"]
    pcm, rate = _decode_audio(item, cache)
    mono = pcm.mean(axis=1)
    if rate != RATE:
        divisor = math.gcd(RATE, rate)
        mono = resample_poly(mono, RATE // divisor, rate // divisor)
    size = _output_frames(audio)
    if not size or len(mono) < size:
        raise _invalid("wav-duration", item)
    _write_mono(path, mono[:size])
    return size


def _write_mono(path: Path, mono: np.ndarray) -> None:
    # PCM16, mono, no peak normalization or cropping of quiet material.
    path.parent.mkdir(parents=True, exist_ok=True)
    wavfile.write(path, RATE, np.rint(np.clip(mono * 32768.0, -32768, 32767)).astype("<i2"))


def export_issues(params: dict[str, Any]) -> list[CoreError]:
    """Report package and item errors using the exact bounds the worker will render."""
    target, items = params["target"], params["items"]
    if target not in TARGETS:
        return [_invalid("invalid-target")]
    if not items:
        return [_invalid("empty-export")]
    if any(char in params["name"] for char in "\r\n"):
        return [_invalid("invalid-name")]
    issues: list[CoreError] = []
    for item in items:
        if _output_frames(item["audio"]) <= 0:
            issues.append(_invalid("wav-duration", item))
        if target in ("gpt-sovits", "wav-text"):
            text = item["text"].strip()
            if not text or target == "gpt-sovits" and any(c in text for c in "|\n\r"):
                issues.append(_invalid("gpt-text" if target == "gpt-sovits" else "missing-text", item))
    return issues


def validate_export(params: dict[str, Any]) -> None:
    issues = export_issues(params)
    if issues:
        raise issues[0]


def _write_gpt(package: Path, rendered: list[dict[str, Any]]) -> None:
    rows: dict[str, list[str]] = defaultdict(list)
    for item in rendered:
        text = item["text"].strip()
        role = item["role"]
        local = Path(item["file"]).relative_to(role).as_posix()
        rows[role].append(f"{local}|{role}|ja|{text}")
    for role, lines in rows.items():
        _write_text(package / role / "annotation.list", "\n".join(lines) + "\n")


def _destination(target: str, name: str, role: str) -> Path:
    wav = f"{name}.wav"
    if target == "gpt-sovits":
        return Path(role) / "wavs" / wav
    if target == "so-vits-svc":
        return Path("dataset_raw") / role / wav
    return Path(wav)


def run_job(params: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    """Output stays private until the scheduler sees a successful, uncancelled worker."""
    validate_export(params)
    target = params["target"]
    items = params["items"]
    package = ctx.job_dir / "voicebank"
    package.mkdir()
    roles = _named_roles(items)
    rendered = []
    first_error = None
    for index, item in enumerate(items, start=1):
        ctx.progress("encoding", index - 1, len(items))
        role = roles[item["speaker"].strip()]
        relative = _destination(target, f"clip_{index:06d}", role)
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
    if target == "gpt-sovits":
        _write_gpt(package, rendered)
    elif target == "wav-text":
        for item in rendered:
            _write_text((package / item["file"]).with_suffix(".txt"), item["text"].strip() + "\n")
    for item in rendered:
        audio = item["audio"]
        try:
            probe.check_unchanged(audio["ref"]["path"], audio["snapshot"])
        except CoreError as exc:
            raise _invalid(exc.code, item) from exc
    _write_json(package / "manifest.json", {
        "schema": 1, "name": params["name"], "target": target, "sampleRate": RATE,
        "projectId": params["projectId"], "projectVersion": params["version"], "scope": params["scope"],
        "items": [
            {key: value for key, value in item.items() if key not in {"audio", "phones", "original", "checkText", "approvals", "analysisVersions", "issues", "spotCheck", "validation"}}
            | {"mapping": _rendered_mapping(item)}
            for item in rendered
        ],
    })
    ctx.progress("encoding", len(items), len(items))
    return {"stage": str(package), "target": target, "count": len(items)}


def _rendered_mapping(item: dict[str, Any]) -> list[list[float]]:
    mapping = Mapping.of(item["audio"]["mapping"])
    # Resampling rounds frame count. Reexpress the same source interval on the output WAV clock.
    duration = item["frames"] / RATE
    inner = Mapping(((0.0, 0.0), (duration, mapping.duration)))
    return mapping.compose(inner).to_list()


def run_utau(params: dict[str, Any], ctx: Ctx) -> dict[str, Any]:
    """Render the saved takes in collection order, including assembled takes."""
    from ..media.voice_mix import mix_parts

    package = ctx.job_dir / "voicebank"
    package.mkdir()
    cache = Path(params["cache"])
    rows, manifest = [], []
    for index, item in enumerate(params["takes"], 1):
        ctx.progress("encoding", index - 1, len(params["takes"]))
        parts = item["parts"]
        pcm, rate, _, offsets = mix_parts(parts, lambda part: _decode_audio(part, cache))
        file = f"take_{index:06d}.wav"
        _write_mono(package / file, pcm[:, 0])
        # The PCM is already trimmed. OTO times are milliseconds from frame zero.
        target = parts[-1]
        offset = offsets[-1] / rate
        onset = offset + (target["onset"] - target["start"])
        fixed = offset + (target["fixed"] - target["start"])
        duration = len(pcm) / rate
        if not 0 <= onset <= fixed < duration:
            raise CoreError("voice-library-invalid", reason="markers")
        rows.append(f'{file}={item["alias"]},0,{fixed*1000:.6f},{-duration*1000:.6f},{onset*1000:.6f},0')
        manifest.append({k: item[k] for k in ("key", "alias", "takeId", "revision")} | {"file": file})
    (package / "character.txt").write_text(f'name={params["name"]}\n', encoding="cp932", newline="\r\n")
    (package / "oto.ini").write_text("\n".join(rows) + "\n", encoding="cp932", newline="\r\n")
    _write_json(package / "manifest.json", dict(roleId=params["roleId"], name=params["name"], takes=manifest))
    ctx.progress("encoding", len(rows), len(rows))
    return {"count": len(rows), "target": "utau"}


def publish(job_dir: Path, destination: Path, result: dict[str, Any]) -> None:
    """The Core adopter runs only after the worker succeeds and cancellation has been checked."""
    stage = job_dir / "voicebank"
    if not (stage / "manifest.json").is_file():
        raise _invalid("missing-stage")
    ensure_output(destination.parent)
    if destination.exists():
        raise CoreError("export-exists", path=str(destination))
    try:
        os.rename(stage, destination)
    except OSError as exc:
        raise output_failure(destination.parent) from exc
    result.pop("stage", None)
    result["path"] = str(destination)
