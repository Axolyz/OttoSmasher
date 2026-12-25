"""HiFiShifter handoff, DECISIONS §6. File times include left padding."""

import json
import shutil
import sys

import numpy as np

from ..store.workspace import ensure_output
from ..domain import reaper
from ..media import wavfile
from . import assets
from .clock import new_id
from .errors import CoreError


def _read(library, take):
    raw = take["raw"]
    if raw:
        library.validate_retained(raw, media=True)
        pcm, rate, media = library.rhythm.read_audio(raw["assetId"], raw["start"], raw["end"])
        assets.check_media(media)
        parts = [(raw, 0)]
    else:
        pcm, rate, _, offsets = library._mix(take["parts"])
        parts = [(p["raw"], offset / rate) for p, offset in zip(take["parts"], offsets, strict=True)]
    phones = []
    for source, offset in parts:
        start, end = source["start"], source["end"]
        if source.get("runId"):
            for segment in library.speech.for_asset(source["assetId"], start, end):
                if segment["runId"] != source["runId"]:
                    continue
                for phone in segment["phones"]:
                    a, b = max(start, phone["start"]), min(end, phone["end"])
                    if a < b:
                        phones.append(dict(label=phone["label"], start=offset + (a-start), end=offset + (b-start)))
    # The final component carries the target sound in an assembly.
    target, offset = parts[-1]
    beat = offset + (target["onset"] - target["start"])
    fixed = offset + (target["fixed"] - target["start"])
    return pcm, rate, beat, min(fixed, len(pcm) / rate), phones


def export(library, role, key, chosen):
    if not chosen or (len(chosen) > 1 and sys.platform != "darwin"):
        raise CoreError("voice-library-invalid", reason="recording")
    sounds = []
    for take, delta in chosen:
        pcm, rate, saved, fixed, phones = _read(library, take)
        beat = saved + delta / 1000
        if not 0 <= beat < len(pcm) / rate:
            raise CoreError("voice-library-invalid", reason="markers")
        sounds.append((take, pcm, rate, saved, beat, fixed, phones))
    lead = max(s[4] for s in sounds)
    tail = max(len(s[1]) / s[2] - s[4] for s in sounds)
    path = library.ws.library / "Exports" / "HiFiShifter" / new_id()
    ensure_output(path.parent)
    path.mkdir()
    clips, items = [], []
    try:
        for i, (take, pcm, rate, saved, beat, fixed, phones) in enumerate(sounds, 1):
            left = round((lead - beat) * rate)
            length = max(left + len(pcm), round((lead + tail) * rate))
            original = path / f"{i:02d}.wav"
            wavfile.save_wav24(original, pcm, rate)
            file = original
            if left or length != len(pcm):
                file = path / f"{i:02d}-aligned.wav"
                wavfile.save_wav24(file, np.pad(pcm, ((left, length-left-len(pcm)), (0, 0))), rate)
            for phone in phones:
                for field in ("start", "end"):
                    phone[field] = min(length / rate, phone[field] + left / rate)
            clips.append(dict(takeId=take["id"], revision=take["revision"], file=str(file), original=str(original),
                              rate=rate, frames=length, padFrames=left, savedBeat=saved, beat=lead,
                              savedFixed=fixed, fixed=fixed + left / rate, phones=phones))
            items.append(reaper.Item(0, lead, lead+tail, 0.5, f"{key} {i}", [], str(file)))
        text = reaper.take_clipboard(items)
        manifest = path / "takes.json"
        manifest.write_text(json.dumps(dict(roleId=role, key=key, clips=clips), indent=2), encoding="utf-8")
        return dict(clipboard=text, files=[clip["file"] for clip in clips], count=len(items), manifest=str(manifest), clips=clips)
    except Exception:
        shutil.rmtree(path, ignore_errors=True)
        raise
