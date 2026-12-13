# Japanese voice libraries and training corpora

## Role voice libraries

The Voice Libraries tab and `otto call voiceLibrary.*` use the same saved data. Use `otto commands --grep voiceLibrary` to find actions and `otto describe voiceLibrary.<action>` to check arguments. Select the character tag and material scope with the user before searching.

| Step | How to work |
|---|---|
| Open a role | Use `voiceLibrary.roles`, `voiceLibrary.create`, and `voiceLibrary.overview`. Update the default scope or archive status with `voiceLibrary.updateRole` at the role version. The scope uses the main sample library filters and can include explicit sample IDs. |
| Search | Call `voiceLibrary.search` with `--wait`. Pass just the role for a pronunciation presearch, use `mode: "transitions"` for a transition presearch, or pass `keys` for a local search. Use “k.a” for a CV and `i>k.a` for a VCV. Local search can override the default scope. The character is optional, and the scope supports multiple people. The task freezes the sample scope and analysis identity. |
| Read matches | Use `voiceLibrary.entry` for a cell's recordings and current job references. Page a specific job with `voiceLibrary.results`, using its group ID, offset and limit. Defaults are 12-semitone groups, at least 80 ms of usable target vowel and duration-first ranking. Use `minMidi`, `maxMidi`, `minMs`, `minConsonantMs`, `previous`, `next`, `octaveSize`, and `ranking: "stable"` as needed. Optional `targetMidi` affects ties in the primary criterion. |
| Listen and retain | Use `voiceLibrary.audition` with a take, a job candidate, a manual range or component references. For a raw clip, resolve the returned asset range with `playback.resolveAsset`. For an assembly, use the render key with `playback.resolveRender`. Adopt the candidate by its job and candidate IDs, or pass a manual range and its current sample or asset version. All clip and marker times use asset-local seconds. |
| Edit | Call `voiceLibrary.edit` with the current cell version, an explicit operation, and its operands. The result includes all takes, their revisions, assigned ranges and exclusion records. Use `voiceLibrary.components` to discover same-role raw components. Assemble with the component's cell, take ID and revision, after listening to the join. Use `anchor` to assign MIDI or a universal primary, and `boundary` to set an upper region's first semitone. |
| Undo | Use `voiceLibrary.undo` at the current cell version. Edits also appear in shared history and support session undo. Re-read the cell after a conflict or undo. |

Search again before choosing a retired subtitle candidate. Kept recordings and collected training clips retain their ranges. The original `sampleId` may no longer resolve. Check `stale` and avoid rebinding to a nearby candidate. Check source audio for changes. Kept takes survive new or retired alignments. Use start, onset and end in asset seconds. The legacy fixed marker no longer constrains the onset. Training clips still depend on their alignment, transcript and speakers.

`otto call voiceLibrary.search '{"roleId":"ROLE_ID","keys":["k.a","i>k.a"],"options":{"minMs":100}}' --wait` submits one job for two cells. Read each result with that job's ID. Create or rename a color with the `colorEdit` field in `voiceLibrary.updateRole`. Search, read and edit a color using its `color` ID. Omit it to use the default. Use `share` with `targetColor` to reuse a recording across colors. Read transition evidence in `transition` and `issues`. Use audition mode `seam` when there is an estimated consonant onset.

Use `voiceLibrary.recommend` after a successful presearch. Pass `roleId`, with optional `color`, `mode` and `priorities` (phone key and MIDI note pairs). Review counts refer to distinct utterances. Use the returned `candidate` reference to audition a gap or pass its candidate ID as `focus` to `voiceLibrary.results`. For a missing take, use the gap bounds when setting up a local search. Pass `cuts` back to the recommendation call to compare review progress on the same bands, or pass `recalculate: true` to suggest new boundaries. Save an accepted set through `voiceLibrary.updateRole` with the current role version and `presearchBands` containing `color`, `mode` and `cuts`. Each cut is the first MIDI note of the higher browsing group. Playback regions follow the cell's anchors.

Pass a `filter` to `voiceLibrary.results` or `voiceLibrary.recommend` to adjust `minMs`, `minConsonantMs`, `minTailMs`, `maxSpread` or `includeIssues` for the existing snapshot. Recommendations and overview accept `cellFilters` keyed by phone. Pass a candidate ID as `selected` to keep it available while filtering. Pass `previousFilter` to identify newly visible results. If the snapshot reports `needsRescan` or `rescanJobId`, run `voiceLibrary.search` with `fromJobId` and `--wait` to refresh its original scope and options. A song priority can include `minMs` for its desired vowel duration, or previous vowel tail for VC, and `previousMidi` to help rank VCV transitions by interval.

## Training corpora

Use `voicebanks.list`, `voicebanks.create` with kind `corpus`, and `voicebanks.get` for projects on the Tools page. Freeze samples with `voicebanks.collect`. Page through `voicebanks.reviewPage` with `view` set to `issues`, `spot-check` or `all`, and pass its project version on subsequent pages. Targets are `gpt-sovits`, `so-vits-svc` and `diffsinger`.

Listen at the asset-local bounds of the clip or its original context. Read F0 separately from phoneme alignment. Use `voicebanks.previewUpdate` to review proposed changes, then send the draft with its version and preview token to `voicebanks.update`. Use `voicebanks.realign --wait` and `voicebanks.realignResults` for an alignment suggestion. Compare and listen before applying it. Use `voicebanks.undo` or shared history to undo an edit.

Before export, use `voicebanks.exportPreview` to review included items and blockers. Run `voicebanks.export --wait` with the previewed version and target. Check each item with `voicebanks.exportResults`. Retries use the frozen selection and validate the source again. Use the package manifest to recover original-media and source coordinates.

Historical UTAU projects remain in `voicebanks.list`. Their existing CLI commands continue to read and export those projects.
