# Japanese voice libraries and training corpora

## Role voice libraries

The Voice Libraries tab and `otto call voiceLibrary.*` use the same saved data. Use `otto commands --grep voiceLibrary` to find actions and `otto describe voiceLibrary.<action>` to check arguments. Select the character tag and material scope with the user before searching.

| Step | How to work |
|---|---|
| Open a role | Use `voiceLibrary.roles`, `voiceLibrary.create`, and `voiceLibrary.overview`. Update the default scope or archive status with `voiceLibrary.updateRole` at the role version. The scope uses the main sample library filters and can include explicit sample IDs. |
| Search | Call `voiceLibrary.search` with `--wait`. Pass just the role for a pronunciation presearch, use `mode: "transitions"` for a transition presearch, or pass `keys` for a local search. Use “k.a” for a CV and `i>k.a` for a VCV. Local search can override the default scope. The character is optional, and the scope supports multiple people. The task freezes the sample scope and analysis identity. |
| Read matches | Use `voiceLibrary.entry` for a cell's recordings and current job references. Page a specific job with `voiceLibrary.results`, using `offset` and `limit`. Read the page in `items` and the total matching count in `count`. By default, require at least 80 ms of usable target vowel and rank by duration. Use `minMidi`, `maxMidi`, `minMs`, `minConsonantMs`, `previous`, `next`, and `ranking: "stable"` as needed. Optional `targetMidi` affects ties in the primary criterion. |
| Listen and retain | Use `voiceLibrary.audition` with a take, a job candidate, a manual range or component references. For a raw clip, resolve the returned asset range with `playback.resolveAsset`. For an assembly, use the render key with `playback.resolveRender`. Adopt the candidate by its job and candidate IDs, or pass a manual range and its current sample or asset version. All clip and marker times use asset-local seconds. |
| Edit | Call `voiceLibrary.edit` with the current cell version, an explicit operation, and its operands. The result includes all takes, their revisions and exclusion records. Use `voiceLibrary.components` to discover same-role raw components. Assemble with the component's cell, take ID and revision, after listening to the join. |
| Undo | Use `voiceLibrary.undo` at the current cell version. Edits also appear in shared history and support session undo. Re-read the cell after a conflict or undo. |

Search again before choosing a retired subtitle candidate. Kept recordings and collected training clips retain their ranges. The original `sampleId` may no longer resolve. Check `stale` and avoid rebinding to a nearby candidate. Check source audio for changes. Kept takes survive new or retired alignments. Use start, onset and end in asset seconds. The legacy fixed marker no longer constrains the onset. Training clips still depend on their alignment, transcript and speakers.

`otto call voiceLibrary.search '{"roleId":"ROLE_ID","keys":["k.a","i>k.a"],"options":{"minMs":100}}' --wait` submits one job for two cells. Read each result with that job's ID. Read transition evidence in `transition` and `issues`. Use audition mode `seam` when there is an estimated consonant onset.

Older libraries list each unique or shared recording once under its original ID. Default exclusions remain active. Other color-specific exclusions remain in storage only.

Pass a `filter` to `voiceLibrary.results` to adjust `minMs`, `minConsonantMs`, `minTailMs`, `maxSpread` or `includeIssues` for the existing snapshot. The overview accepts `cellFilters` keyed by phone. Pass a candidate ID as `selected` to keep it available while filtering. Pass `previousFilter` to identify newly visible results. If the snapshot reports `needsRescan`, run `voiceLibrary.search` with `fromJobId` and `--wait` to refresh its original scope and options.

Use `voiceLibrary.retained` with `roleId`, `key`, optional `filter` and `targetMidi` for nearest pitch. Pass the cell version to `voiceLibrary.handoff` with `takes` containing `takeId`, `revision` and optional temporary beat shift `adjustMs`. Multiple takes are enabled on macOS only. `savedBeat` is relative to `original`. Both `beat` and `phones` include leading padding in `file`, in seconds. Unavailable annotations yield empty phones. The command returns a manifest path and REAPERMedia string without writing the clipboard.

Pass `roleId` to `search.pronunciation` to deduplicate occurrences in the role scope. Pick a sound or transition with a `key` in `search.pronunciationResults`. Read that cell and call `voiceLibrary.edit` with `op: "adopt"` and a `pronunciation` object containing `jobId`, `hitId` and `cut`. Save only a single singing target. Full sequences remain available for playback and export.

## Training corpora

Use `voicebanks.list`, `voicebanks.create` with kind `corpus`, and `voicebanks.get` for projects on the Tools page. Freeze samples with `voicebanks.collect`. Page through `voicebanks.reviewPage` with `view` set to `issues`, `spot-check` or `all`, and pass its project version on subsequent pages. Targets are `gpt-sovits`, `so-vits-svc` and `diffsinger`.

Listen at the asset-local bounds of the clip or its original context. Read F0 separately from phoneme alignment. Use `voicebanks.previewUpdate` to review proposed changes, then send the draft with its version and preview token to `voicebanks.update`. Use `voicebanks.realign --wait` and `voicebanks.realignResults` for an alignment suggestion. Compare and listen before applying it. Use `voicebanks.undo` or shared history to undo an edit.

Before export, use `voicebanks.exportPreview` to review included items and blockers. Run `voicebanks.export --wait` with the previewed version and target. Check each item with `voicebanks.exportResults`. Retries use the frozen selection and validate the source again. Use the package manifest to recover original-media and source coordinates.

Historical UTAU projects remain in `voicebanks.list`. Their existing CLI commands continue to read and export those projects.
