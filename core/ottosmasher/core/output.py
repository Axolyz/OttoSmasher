"""Resolve desktop and CLI audio/video requests and retain audition provenance."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..api import types as T
from ..domain.mapping import Mapping
from . import assets as assets_mod, provenance
from .errors import CoreError
from .exports import ExportService, original_mapping, export_range, track_label, processing_label, bpm_text
from .handoff import HandoffService
from .samples import SampleService
from .storage import StorageService
from .video_export import VideoExportService


@dataclass(frozen=True)
class RenderOrigin:
    asset_id: str
    sample_id: str | None
    mapping: list[list[float]]
    context: dict[str, Any]
    result: dict[str, Any]
    music: bool


class OutputService:
    def __init__(self, samples: SampleService, handoff: HandoffService, video_export: VideoExportService,
                 drag_exports: ExportService, storage: StorageService) -> None:
        self.conn = handoff.conn
        self.ws = handoff.ws
        self.samples = samples
        self.handoff = handoff
        self.hits = handoff.hits
        self.rhythm = handoff.rhythm
        self.exports = handoff.exports
        self.drag_exports = drag_exports
        self.video_export = video_export
        self.storage = storage
        self.render_origins: dict[str, RenderOrigin] = {}

    def clear_origins(self, p):
        self.conn.execute("DELETE FROM export_origin")

    def delivered(self, p):
        provenance.used(self.conn, (sid for path in p["paths"] for dest in (self.exports, self.drag_exports)
                                    for sid in dest.deliveries.get(path, ())))

    def destination(self, p):
        from copy import copy
        drag = p.get("dragOut") or p.get("delivery") == "drag"
        if drag:
            if "directory" in p or "onConflict" in p:
                raise CoreError("bad-request", method="export", reason="drag owns its destination")
            return self.drag_exports
        dest = copy(self.exports)
        dest.directory = p.get("directory")
        if dest.directory is not None and not Path(dest.directory).is_absolute():
            raise CoreError("bad-request", method="export", reason="absolute directory required")
        dest.conflict = p.get("onConflict", "error")
        return dest

    def export_batch(self, p):
        if p.get("dragOut"):
            raise CoreError("bad-request", method="exports.batch", reason="formal exports only")
        results = []
        for sid in dict.fromkeys(p["ids"]):
            try:
                version = (p.get("versions") or {}).get(sid, "original")
                dest = self.destination(p)
                words = p.get("words", {})
                result = (self.handoff.export_original(sid, words, dest) if version == "original" else
                          self.handoff.export_stretched(sid, words, p.get("plan") or "near_fast", bool(p.get("mora")),
                                                       bool(p.get("longVowel")), target_bpm=p.get("targetBpm"), exports=dest))
                results.append(dict(sampleId=sid, status="skipped" if result.get("skipped") else "written",
                                    path=result["path"], error=None))
            except CoreError as exc:
                results.append(dict(sampleId=sid, status="failed", path=None, error=exc.to_wire()))
        return results

    def render_audio(self, p: T.AudioRenderParams):
        target, sound = p["target"], p.get("sound", "voice")
        if isinstance(target, T.MusicSound):
            if sound != "voice":
                raise CoreError("bad-request", method="audio.render", reason="music requires voice")
            result = self.handoff.render_music(target.id, target.targetBpm if target.targetBpm is not None else self.rhythm.bpm())
            row = self.samples.get(target.id)
            aid, sid = row["asset_id"], target.id
            start, end = row["start"], row["end"]
            inner = Mapping.of([(0, start), (result["duration"], end)])
        else:
            if isinstance(target, T.HitSound):
                rendered = self.hits.render(target.resultId, target.rank, target.index, target.version, sound)
            else:
                rendered = self.rhythm.render(target.id, target.version, sound, target.plan, target.mora, target.longVowel)
            result = rendered.result
            aid, sid = rendered.asset_id, rendered.sample_id
            start, end = rendered.window
            inner = rendered.plan.inner() if rendered.plan is not None else None
        asset = assets_mod.get(self.conn, aid)
        points = (Mapping.of(asset["mapping"]).compose(inner).to_list() if inner
                  else original_mapping(self.conn, self.ws, asset, start, end))
        origin = RenderOrigin(aid, sid, points, provenance.context(self.conn, sid, aid), dict(result), isinstance(target, T.MusicSound))
        self.render_origins.pop(result["key"], None)
        self.render_origins[result["key"]] = origin
        if len(self.render_origins) > 2048:
            retained = self.storage.retained_render
            oldest = next(k for k in self.render_origins if not retained or k != retained.stem)
            self.render_origins.pop(oldest)
        return result

    def export_render(self, p):
        dest = self.destination(p)
        from ..media.wavfile import load_wav24
        path = Path(self.rhythm.resolve_render(p["key"])["path"])
        origin = self.render_origins.get(p["key"])
        if p.get("voiceLibrary"):
            return dest.export_render(p["key"], path, p["content"])
        if not origin:
            raise CoreError("bad-request", method="exports.render", reason="render origin expired; request audio.render again")
        aid, sid = origin.asset_id, origin.sample_id
        result = origin.result
        asset = assets_mod.get(self.conn, aid)
        words = p.get("words", {})
        processing = [processing_label(asset, words)]
        if result.get("bpm") and result.get("speed"):
            tag = "tempo" if origin.music else "stretch"
            processing.append(f"{words.get(tag, tag)}-{bpm_text(result['bpm'])}BPM_{bpm_text(result['speed'])}x")
        sound = result.get("sound", "voice")
        if sound != "voice":
            processing.append(words.get(sound, sound))
        pcm, rate = load_wav24(path)
        out = dest.deliver_audio(asset, sid, pcm, rate, origin.mapping, content=p["content"],
                                 processing="_".join(filter(None, processing)), track=track_label(asset, words),
                                 snapshot=provenance.context(self.conn, sid, aid) or origin.context)
        return {k: out[k] for k in ("path", "key", "reused", "skipped") if k in out}

    def export_audio(self, p: T.AudioExportParams):
        target, words, dest = p["target"], p.get("words", {}), self.destination(p)
        if p.get("voiceLibrary") and isinstance(target, T.RangeWav):
            asset = assets_mod.get(self.conn, target.assetId)
            return dest.export_wav(target.assetId, target.start, target.end, content=target.content or "audio",
                                   track=track_label(asset, words), legacy=True)
        if isinstance(target, T.NamedWav):
            return dest.export_wav(target.assetId, target.start, target.end, content=target.content, track=target.track,
                                   processing=target.processing, directory=target.directory)
        if isinstance(target, T.RangeWav):
            return export_range(dest, self.samples.suggest, target.assetId, target.start, target.end, words, target.content, target.sampleId)
        if isinstance(target, T.HitWav):
            return self.hits.export(target.resultId, target.rank, target.index, target.version, words,
                                    whole_plan=target.scope == "plan", exports=dest)
        if isinstance(target, T.MusicSound):
            return self.handoff.export_tempo(target.id, words, target.targetBpm, dest)
        if target.version == "original":
            return self.handoff.export_original(target.id, words, dest)
        return self.handoff.export_stretched(target.id, words, target.plan, target.mora, target.longVowel, exports=dest)

    def export_video(self, p: T.VideoExportParams):
        from copy import copy
        video = copy(self.video_export)
        video.destination = self.destination(p)
        target, words = p["target"], p.get("words", {})
        picture, audio = p.get("picture", "synced"), p.get("audio", True)
        if isinstance(target, T.SampleSound):
            return video.sample(target.id, version=target.version, picture=picture, audio=audio, words=words,
                                            plan=target.plan, mora=target.mora, long_vowel=target.longVowel, delivery=p.get("delivery", "export"))
        if isinstance(target, T.RangeVideo) and target.sampleId:
            return video.segment(target, words, picture, audio, p.get("delivery", "export"))
        if p.get("delivery", "export") != "export":
            raise CoreError("video-export-invalid", reason="delivery-needs-sample")
        if isinstance(target, T.RangeVideo):
            if target.version != "original" or target.targetDuration is not None:
                raise CoreError("video-export-invalid", reason="range-needs-sample")
            name = self.samples.suggest(target.assetId, target.start, target.end, local_marker=words.get("local", ""))["name"]
            return video.range(target.assetId, target.start, target.end, name + words.get("fragment", ""), audio=audio, words=words)
        ref = target.resultId, target.rank, target.index
        if target.version == "stretched":
            h, stretched = self.hits.stretched_video(*ref, words)
        else:
            h, stretched = self.hits.resolve(*ref), None
        name = (h["name"] or self.samples.suggest(h["assetId"], h["start"], h["end"])["name"]) + words.get("fragment", "")
        return video.range(h["assetId"], h["start"], h["end"], name, audio=audio, words=words, sample_id=h["sampleId"],
                                       version=target.version, picture=picture, stretched=stretched)
