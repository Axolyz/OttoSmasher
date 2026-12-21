# Japanese voice libraries and training corpora

## Voice Typecase

The Voice Typecase tab and `otto call voiceLibrary.*` use the same saved data. Use `otto commands --grep voiceLibrary` to find actions and `otto describe voiceLibrary.<action>` to check arguments. Select the character tag and material scope with the user before searching.

Follow `otto guide audio`. Resolve audition paths and ranges and actually feed audio to the model. Prefer native listening to the original, cut and transition. Use pitch and usable duration to narrow the search. Text-only sessions or those without audio input can shortlist and prepare A/B clips with pending checks.

| Step | How to work |
|---|---|
| Delete a library | After archiving, wait for its jobs to finish and confirm the library with the user. Call `voiceLibrary.deleteRole` with `id` and the current role `version`. This permanently removes its selections, saved takes and edit history. Source material, samples, other libraries and exports remain. |
| Open a role | Use `voiceLibrary.roles`, `voiceLibrary.create`, and `voiceLibrary.overview`. Update the default scope or archive status with `voiceLibrary.updateRole` at the role version. The scope uses the main sample library filters and can include explicit sample IDs. |
| Search | Call `voiceLibrary.search` with `--wait`. Pass just the role to initialize missing pronunciations, `mode: "transitions"` for missing transitions, or `keys` to search specific cells again. `batch: "initialize"` skips completed or pending cells. `batch: "refresh"` reuses each completed cell’s scope and skips pending cells. Use “k.a” for a CV and `i>k.a` for a VCV. Local search can override the default scope. The character is optional, and the scope supports multiple people. The task freezes the sample scope and analysis identity. |
| Read matches | Use `voiceLibrary.entry` for recordings, the result ID inside `current` and any `pending` job. `voiceLibrary.overview` lists zero-match cells in `searched`. Pass `roleId`, `key`, `jobId`, `offset` and `limit` to `voiceLibrary.results`. Read the page from `items` and the total matching count from `count`. Defaults require 80 ms of usable target vowel and favor duration. |
| Listen and retain | Use `voiceLibrary.audition` with a take, a job candidate, a manual range or component references. For a raw clip, resolve the returned asset range with `playback.resolveAsset`. For an assembly, use the render key with `playback.resolveRender`. Adopt the candidate by its job and candidate IDs, or pass a manual range and its current sample or asset version. All clip and marker times use asset-local seconds. |
| Export one WAV | Pass a cut-mode audition request as `recording` to `voiceLibrary.exportWav`, for example `{"recording":{"roleId":"ROLE","key":"k.a","takeId":"TAKE","revision":1}}`. Accepts a current candidate, manual selection, saved take, saved region or full assembly. Optional `marks` use asset seconds. Omit solo, seam and waveform options. The result includes a persistent original-speed 24-bit WAV path, key and reuse flag. No take is saved. |
| Edit | Call `voiceLibrary.edit` with the current cell version, an explicit operation, and its operands. The result includes all takes, their revisions and exclusion records. Use `voiceLibrary.components` to discover same-role raw components. Assemble with the component's cell, take ID and revision, after listening to the join. |
| Undo | Use `voiceLibrary.undo` at the current cell version. Edits also appear in shared history and support session undo. Re-read the cell after a conflict or undo. |

Search again before choosing a retired subtitle candidate. Kept recordings and collected training clips retain their ranges. The original `sampleId` may no longer resolve. Check `stale` and avoid rebinding to a nearby candidate. Check source audio for changes. Kept takes survive new or retired alignments. Use asset seconds with `start ≤ onset ≤ fixed < end`. The preutterance is `onset`. For new cuts the fixed region ends at `onset + min(0.025, (end - onset) / 2)` by default. Keep existing valid marks.

`otto call voiceLibrary.search '{"roleId":"ROLE_ID","keys":["k.a","i>k.a"],"options":{"minMs":100}}' --wait` submits one job for two cells. Read each result with that job's ID. Read transition evidence in `transition` and `issues`. Use audition mode `seam` when there is an estimated consonant onset.

Older libraries list each unique or shared recording once under its original ID. Default exclusions remain active. Other color-specific exclusions remain in storage only.

In `voiceLibrary.search`, `scope` defines the samples and `options` sets read-time defaults. In `voiceLibrary.results` and `voiceLibrary.overview`, `filter` replaces those defaults in full. Pass `{}` for the baseline. The overview accepts complete overrides per key in `cellFilters`. Use `minMs`, `minConsonantMs`, `minTailMs`, `minMidi`, `maxMidi`, `maxSpread`, `previous`, `next` and `includeIssues`. Set `ranking` to `duration`, `voiced` (longest steady run), `stable` (F0 spread) or `pitch` (requires `targetMidi`). Sorting precedes pagination. `voiceLibrary.results` counts recordings, with zero-based `offset` (default 0) and `limit` of 1–100 (default 5). Pass a candidate ID as `selected` to keep editing it while filtering. Use `previousFilter` to identify newly visible results. If an older snapshot reports `needsRescan`, run `voiceLibrary.search` with `fromJobId`, `keys` and `--wait` to refresh just those cells in their original scope. For vowels and N, `voicedRun` is the longest steady interval in asset seconds, estimated from voicing and energy changes. Unknowns sort last. Length in ms is `1000 × (voicedRun.end - voicedRun.start)` and offset in ms is `1000 × (voicedRun.start - onset)`. Null means unmeasured.

For `voiceLibrary.results`, `"filter":{"ranking":"target","targetMs":200,"targetMidi":62}` combines duration and pitch. Supply either goal or both. A positive `targetMs` implies `target` unless overridden. The same cost as `search.pronunciation` applies to the target phone. Extra steady vowel or N duration costs nothing. For consonants (VC uses `consonantMs`) both directions count. A 2× stretch costs six semitones. Duration fields ending in `Ms` use milliseconds, pitches are MIDI notes, spread is in cents. Targets affect order only.

Use `voiceLibrary.retained` with `roleId`, `key`, optional `filter` and `targetMidi` for nearest pitch. Pass the cell version to `voiceLibrary.handoff` with `takes` containing `takeId`, `revision` and optional temporary beat shift `adjustMs`. Multiple takes are enabled on macOS only. `savedBeat` and `savedFixed` are relative to `original`. The delivered `beat`, `fixed` and `phones` include leading padding in `file`, in seconds. Unavailable annotations yield empty phones. The command returns a manifest path and REAPERMedia string without writing the clipboard.

Pass `roleId` to `search.pronunciation` to deduplicate occurrences in the role scope. Pick a sound or transition with a `key` in `search.pronunciationResults`. Read that cell and call `voiceLibrary.edit` with `op: "adopt"` and a `pronunciation` object containing `jobId`, `hitId` and `cut`. Save only a single singing target. Full sequences remain available for playback and export.

Run `otto call voiceLibrary.exportUtau '{"id":"ROLE_ID","version":1}' --wait` with the current role version to export all saved takes. Optionally supply a CP932 bank `name`. Find the new folder at `result` → `path`. In collection order the first take uses the plain alias (`ka`, `i ka`). Alternatives get suffixes starting at 2 (`ka2`, `i ka2`). No pitch groups, 0 ms overlap. Check `./manifest.json` for alias, take ID and revision.

### Reusable regions and assembly timing

On a raw take, `voiceLibrary.edit` accepts `whole` (`unknown`, `yes`, `no`) and the full `regions` array for `add`, `adopt` and `revise`. Omit fields to preserve them. Send an empty array to clear regions. Give each region a stable unique `id` within the take, a `use` and asset-local `start` and `end` in seconds. A `lead` or `vowel` requires a `vowel` (a, i, u, e, o). A lead may precede trim-in and ends by onset. A `head` includes onset. Use `tail` for a release. Regions may overlap. Merge existing regions before writing. The sample times below illustrate the format.

```bash
otto call voiceLibrary.edit '{"roleId":"ROLE","key":"n.i","version":2,"op":"revise","takeId":"NI","whole":"no","regions":[{"id":"HEAD","use":"head","start":1,"end":1.234},{"id":"BODY","use":"vowel","vowel":"i","start":1.11,"end":1.35}]}'
```

Recutting keeps region positions. Check `stale` and use only IDs present in `regionMarks`. Filter `voiceLibrary.retained` within a cell or `voiceLibrary.components` across a role by `use`, `vowel` and `whole`. For `use`, you can also request `whole` or, for retained takes, `assembled`. Each matching take includes all its annotations. Measurements apply to the original cut. To hear a region, pass its cell, `takeId`, `revision` and `regionId` to `voiceLibrary.audition`. Whole-take assessments do not affect UTAU export.

For a ni attack and the i from mi, substitute actual role, donor IDs, revisions, region IDs and target cell version. Resolve the render key with `playback.resolveRender` and audition before saving.

```bash
otto call voiceLibrary.entry '{"roleId":"ROLE","key":"n.i"}'
otto call voiceLibrary.components '{"id":"ROLE","use":"vowel","vowel":"i"}'
otto call voiceLibrary.audition '{"roleId":"ROLE","key":"n.i","parts":[{"key":"n.i","takeId":"NI","revision":3,"regionId":"HEAD"},{"key":"m.i","takeId":"MI","revision":4,"regionId":"BODY","joinMs":34}],"timing":{"part":0,"takeId":"NI"},"waveform":true}'
otto call voiceLibrary.edit '{"roleId":"ROLE","key":"n.i","version":5,"op":"assemble","parts":[{"key":"n.i","takeId":"NI","revision":3,"regionId":"HEAD"},{"key":"m.i","takeId":"MI","revision":4,"regionId":"BODY","joinMs":34}],"timing":{"part":0,"takeId":"NI"}}'
```

Use 2–8 raw `parts` from the same role. Optional `marks` trim within a region, `gainDb` adjusts gain within ±24 dB and `joinMs` sets a 0–100 ms crossfade with the preceding part. Omit `regionId` for the full take. When revising or copying, add `"snapshot":{"takeId":"MIX","revision":1,"part":0}` to a part to reuse the frozen source in a saved assembly from the same cell. Include the original donor key, ID, revision, region ID when used, gain and overlap. Omit returned `raw` and `region` objects.

Part indices start at zero. Without `timing`, new assemblies use the final part. The attack template explicitly selects part 0. Adjust onset and fixed end independently with `beatMs` and `fixedMs` inside `timing`. Audition with `solo: 0` for the first part or `mode: "loop", seam: 2` for the second seam. In `render`, `duration` is the playback length in seconds. Read `beat`, `fixed` and `loopStart` in full mix seconds and `frames` as the full frame count. Request `waveform: true` for peaks and actual start frames. The UTAU manifest includes file seconds and part offsets in frames.

To change only the beat source of an old recipe, audition with the new `timing`, then submit with the current cell version. The outer `takeId` identifies the assembly, the inner one the raw anchor. Omit `parts` to preserve the snapshot. Undo the change or explicitly choose the last part to restore prior timing. Existing exports stay unchanged.

```bash
otto call voiceLibrary.audition '{"roleId":"ROLE","key":"n.i","takeId":"MIX","revision":1,"timing":{"part":0,"takeId":"NI"}}'
otto call voiceLibrary.edit '{"roleId":"ROLE","key":"n.i","version":6,"op":"revise","takeId":"MIX","timing":{"part":0,"takeId":"NI"}}'
```

## Training corpora

For a one-off export, call `voicebanks.selection` with sample `ids`. Pass the same `ids`, returned `snapshot`, `target` and `edits` (empty list or clip IDs with optional `text`, `speaker`, `excluded`) to `voicebanks.previewSelection`. Resolve blockers and repeat the same parameters with the preview `token` in `voicebanks.exportSelection --wait`. Reopen the selection if it changed. This saves no project and leaves subtitles unchanged.

For legacy workflows, find projects with `voicebanks.list` or create a `corpus` with `voicebanks.create`. Read the version with `voicebanks.get`. Freeze the source and range with `voicebanks.collect` using the project scope or explicit `sampleIds`. No alignment or per-clip approval is required.

Preview a `clip` or `clips` edit with `voicebanks.previewUpdate`, then pass the same draft, version and `previewToken` to `voicebanks.update`. Set `excluded`, `text` or `speaker` by clip id. Use `refresh` to reload the transcript from subtitles. Undo via `voicebanks.undo` or shared history.

Check included items and blockers with `voicebanks.exportPreview`. Audio-only targets are `wav` and `so-vits-svc`. The latter writes to `dataset_raw/`. For paired formats, fix missing or stale transcripts first. Use `wav-text` for matching UTF-8 text files or `gpt-sovits` for a Japanese annotation.list without pipes or line breaks in the transcript. Unnamed speakers are grouped under `unassigned`.

Run `voicebanks.export --wait` with the previewed project id, version, target and `token`. Read per-item results with `voicebanks.exportResults`. Retries use the frozen selection and recheck sources. The manifest records source coordinates. The `voicebanks.*` commands manage training corpora only. Use `voiceLibrary.*` for role recordings.
