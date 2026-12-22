# Export

Exports are written under the workspace (`Library/Exports` by default; `exports.wav` takes a `directory` to write elsewhere) with names built by the app's naming rule; the command returns the
paths. Copy files from there to where you need them; do not rename or delete inside the workspace. `content` / `track` of `exports.wav` are required (they are only words in the file name).
When an existing video export is reused, the call returns `path` directly (no job and no `video`).

| What | Command |
|---|---|
| Samples as WAV (original, or stretched to the global BPM per sample) | `exports.samples {"ids": [...], "versions": {"<id>": "stretched"}}` → list of paths |
| One sample stretched, with a manifest | `exports.stretched {"id"}` |
| Any asset range as WAV | `exports.wav` / `exports.range` |
| A sample as a **video clip** (its picture: synced video, image or loop) | `exports.video {"id", "version": "original"} --wait` → `video.path` |
| An asset range as a video clip | `exports.videoRange {...} --wait` |
| A search hit | `hits.export`, `hits.video` |
| REAPER track template | `reaper.template` (the clipboard hand-off exists only in the app) |

WAV exports (`exports.wav`, `exports.range`, `exports.stretched`, `hits.export`) return, besides `path` and `reused`, coordinates for external tools:
`range` (the asset range actually exported, after rounding to source samples), `sampleRate`, `frames`, `mapping` (file seconds → source seconds; for stretched versions the composed mapping including the stretch).
`content` / `track` of `exports.wav` are only words in the file name; `assetId` decides which sound is exported.
After a video export finishes, its path is also in the job result (`result.path` in `jobs.list`), so you can look it up by job later.

Video export fails with an error (no black video) when a sample has no picture; bind one first (topic `combine`).
The global BPM for stretched versions: `rhythm.bpm` (read). It is set by the user in the app.

For `nature: "music"`, a stretched export uses the source’s `original_bpm` and the target BPM for a uniform, pitch-preserving stretch. `exports.samples` and `exports.stretched` can take `targetBpm` explicitly; `music.render {"id", "targetBpm"}` renders the music audition. For a speech hit, `hits.export` with `wholePlan: true` and either `version: "original"` or `version: "stretched"` exports the complete sentence or phrase used to compute the selected scheme. The same `wholePlan` option works in a hit reference passed to `reaper.template`.

Drag-out WAVs use `Library/DragOut`. Set `dragOut: true` on `exports.samples`, `exports.wav`, `exports.range`, `hits.export`, `voiceLibrary.exportWav` or `exports.render` only for this purpose. Omit `directory` for drag-out. Ordinary exports keep their own paths. `exports.range` accepts an optional `content` name. `exports.render { "key": "...", "content": "..." }` copies the exact rendered audition. The desktop uses `playback.retainRender` to protect the most recent render key until replaced or released with null.

`storage.cleanDragOut` deletes registered drag-out WAVs independently of regular cleanup. Collect referenced media into all DAW projects and save them first. Check `storage.report` for the file count and size. The app cannot check external project references.
