# Japanese voicebanks and training corpora

The Tools page and `otto call voicebanks.*` work on the same saved projects. Use `otto commands --grep voicebanks` to find available actions and `otto describe voicebanks.<action>` for the parameters. Decide the scope, export target and who should review before making choices that depend on listening.

| Step | How to work |
|---|---|
| Create or resume | Use `voicebanks.list`, `voicebanks.create` and `voicebanks.get`. The kinds are `utau` and `corpus`. Keep the project and entry IDs. Use `voicebanks.archive` to archive or reopen a project. |
| Fill an UTAU bank | Set the sample scope, pronunciation, aliases and registers with `voicebanks.update`. Use `voicebanks.presets` for Japanese CV and `voicebanks.search --wait` to populate candidates. A search leaves earlier approvals intact. |
| Collect training phrases | Freeze the samples with `voicebanks.collect`. Page through `voicebanks.reviewPage` with `view` set to `issues`, `spot-check`, or `all`. Pass its project version on subsequent pages. Target values are `gpt-sovits`, `so-vits-svc` and `diffsinger`. |
| Listen | Use `playback.resolveAsset` or export a WAV with `exports.range` at the entry's asset-local bounds. For context, use the candidate's `contextRange` or the `start` and `end` in a training clip's `original` record. Read the F0 measurement separately from the phoneme alignment. |
| Review | Use `voicebanks.previewUpdate` for the proposed edit. Send the same draft to `voicebanks.update` with its version and `previewToken`. Include the specific slot or clip IDs and decisions. Re-read after a conflict. Review a spot-check or flagged entry on its own evidence. |
| Re-align a clip | Run `voicebanks.realign --wait` and read `voicebanks.realignResults`. Listen and compare before adopting the proposal in the project. |
| Undo | Use `voicebanks.undo` for the latest project change. Project edits also appear in `edits.history` and can be undone by the recorded agent session. Check the project afterwards before continuing. |
| Export | Use `voicebanks.exportPreview` to review coverage, pending entries and errors. Run `voicebanks.export --wait` with the previewed version and target. Read each entry's result with `voicebanks.exportResults`. A job retry reuses its original selection and revalidates the source audio. |

`otto call voicebanks.create '{"name":"Japanese CV probe","kind":"utau"}'` creates an empty project. Keep evolving selections in the project and open the same project in the desktop workbench to review in context.

UTAU defaults to `{"minVowelMs":80,"priority":"duration","preferTargetPitch":false}` for `searchOptions`. Save these preferences with `voicebanks.update`. The minimum counts the vowel remaining after trimming and can be set as low as 45 ms. Use `"priority":"stability"` to prioritize steadier F0. Turn on `preferTargetPitch` to prefer the closer recording pitch when the primary criterion is tied.

At export, check coverage, rejected or pending entries, and format errors. Pass the exact previewed version and record the returned package path and item results. Read the package manifest when passing material to another tool. The exported WAV has its own clock; use the manifest for original media and source times.
