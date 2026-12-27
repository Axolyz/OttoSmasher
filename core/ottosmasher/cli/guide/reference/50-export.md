# Export

Pass an absolute top-level directory for main library exports. The default is Library/Exports/date. Choose target.kind and use seconds from the start of the track. Each export writes separately. onConflict defaults to error and also accepts skip, number or replace. Use replace only for intentional overwrites. Check skipped before using a returned path. For per-sample results use `exports.batch` and inspect sampleId, status (written, skipped or failed), path and error.

| Purpose | Command |
|---|---|
| Beat-fit a sample | `audio.export {"target":{"kind":"sample","id":"s","version":"stretched","plan":"near_fast"}}` |
| Automatic naming, optional content | `audio.export {"target":{"kind":"range","assetId":"a","start":1,"end":2}}` |
| Explicit naming, optional directory | `audio.export {"target":{"kind":"named","assetId":"a","start":1,"end":2,"content":"clip","track":"mix"}}` |
| Audition using hit evidence | `audio.render {"target":{"kind":"hit","resultId":"r","rank":0,"index":0,"version":"stretched"},"sound":"voice"}` |
| Tempo stretch using original BPM | `audio.export {"target":{"kind":"music","id":"s","targetBpm":120}}` |
| Video | `video.export {"target":{"kind":"sample","id":"s","version":"original"}} --wait` |

`audio.export` returns path, reused, range, sampleRate, frames and mapping (file seconds to source seconds). Use hit with version original or stretched. Scope defaults to fragment. Set scope to plan to export the entire phrase or sentence of a rhythm match. Hit references in `reaper.template` keep wholePlan. Batch `exports.samples` takes ids and optional versions and returns a path array. Read the user-controlled global BPM with `rhythm.bpm`.

`video.export` accepts sample, hit or range. Bind a picture first. Stretched video supports synced or original picture (separate stretched WAV). Reuse returns path directly. A completed job provides video.path with --wait or a path in the job result.

Use dragOut true only for drag-out with `audio.export`, `exports.samples`, `voiceLibrary.exportWav` or `exports.render`. Omit directory. New WAVs go to Library/DragOut/Audio. Dragged videos go to Library/DragOut/Video. Use key and content with `exports.render` to copy an audition. The desktop uses `playback.retainRender` to protect the last render until replaced or released with null.

Use `storage.cleanDragOut` with media audio (default) or video. Collect media into DAW and video projects first and save them. Check `storage.report` for count and size. External references are not checked. Files go to Trash by default.

Use `storage.outputFolder {"area":"exports"}` or area reaper to create the directory on demand and return its path. Conflicting files are preserved.

Material lookup (Beta) checks up to 256 MiB of file content per request. Larger files that exceed the remaining budget use name matching. An exact time range alone does not verify the source. Check evidence separately.

`materials.lookup` accepts paths or text. It reads WAVs, folders, RPP and HSHP, including all takes, deduplicated by path. Inspect errors and each row’s input, evidence and candidates. Check online, ambiguity and conflict before presenting sampleId or sourceId with start/end in source seconds via `desktop.action`. Evidence digest matches the file against the local index. Evidence embedded verifies the WAV's OT1 metadata and payload, even after a rename and index cleanup. Check exportId, originalSampleId, originalAssetId, segmentId and sampleRange (source seconds) when available. Use the current sampleId for actions. Verify name, key and legacy matches. Never substitute a new track by timing alone.
Each row keeps all uses. Each candidate has segments grouped by source seconds start/end, with precision exact, export, sample or source. `localStart` and `localEnd` are in seconds from the start of the track. Use them only with the matching `assetId`. Each use retains project, track, item, take, position and duration in project seconds, fileStart/fileEnd in media seconds and reason on fallback.
For a playable segment pass kind=range, sampleId, assetId and localStart/localEnd as start/end to `audio.export` or `video.export`. For video use version=original, stretched (current plan), or project with targetDuration from one exact use in seconds. Use synced picture. Project mode changes speed uniformly.

`video.export` publishes by default. Delivery modes drag and group serve desktop gestures. A shared job has other consumers. For an `audio.export` range, pass sampleId from the same track to record its origin.
