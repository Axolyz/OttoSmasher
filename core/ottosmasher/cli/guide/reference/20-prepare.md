# Sources, subtitles and vocals

## Registering

`tracks.addExternal {"id", "path"}` attaches a local file with one audio stream and exactly the source’s decoded duration. To replace a source with an equivalent encode, use `sources.replaceMediaPreview {"id", "path"}`, verify the tracks match by order, then pass its `token` with the same `id` and `path` to `sources.replaceMedia`. Existing track IDs, timing and measurements are retained. Set `original_bpm` with a versioned source edit for fixed-tempo music.

The app recognises things by file layout: under a registered root folder, each first-level subfolder is a **work**; sources are referenced in place, never copied.

```sh
otto call roots.add '{"path": "/path/to/root"}' --wait     # adopt + scan
otto call sources.list                                     # all sources (work, episode, subtitle_path, counts, audio_streams)
otto call sources.rescan --wait                            # rescan after changing or adding files
```
A rescan registers new files and refreshes subtitle links of registered sources: a source with no link or a missing subtitle file gets the file found by the rules below, and a same-name `.ass` gives way to a new same-name `.srt`. It links but does not import. Sources whose `subtitle_path` was set or cleared with `edits.apply` or in the app keep that choice; the scan event reports the count in `subtitlesLinked`.
Files outside a root can be registered too: `sources.add {"paths": [...]}`. Once registered they can be separated, given lines and analysed; results stay in the library and can be undone.

The default file name rules accept only `Title [01v2]`, `Title - 04`, and `Title S01E11`. The first two allow a `[Publisher]` prefix. Tags after the episode are ignored. If no rule matches, the work is unset and the source label is the file name without the extension. Within a registered root, the first-level folder still sets the work.

## How the app finds and reads subtitles

- **Association**: a `.srt` with **exactly the same name** in the media's folder wins, then `.ass`; then same name plus a suffix (`<video name>.ja.srt`, Japanese suffixes first), then the same in a subtitle subfolder of that folder (`Subs`, `Sub`, `Subtitles`, `字幕` and the like, case-insensitive). Association only; importing is a separate step. UTF-8 is required.
- Subtitle streams **embedded** in video files are **not read**; image subtitles (PGS, VobSub) are pictures, not text.
- **ASS**: Dialogue lines of every style are read, without telling styles apart (the Chinese line of bilingual subtitles also becomes a line); `{…}` override tags and `<…>` are removed, `\N` is a line break, Comment lines are skipped.
- **How each line is read** (the rules are in the settings and can be changed; line by line, recording less rather than recording wrong):
  - A bracket at the **start** of a speech line is that line's speaker: `（京子）こんにちは`; `（虹夏、リョウ）せーの` = several people at once. Readings nested inside names are dropped by default: `（京子(きょうこ)たち）` → 「京子たち」.
  - Brackets in the middle of speech are never names; they are only removed from the text: `歳納(としのう)京子` → text 「歳納京子」.
  - A line that is only a bracket is a sound: `（足音）` (line breaks inside brackets do not count). **But when the next line is unlabelled speech, it is read as neither sound nor speaker** (it may be a name written on its own line).
    A cue with both a sound line and speech gives one of each: a sound hint and a segment.
  - An unlabelled speech line = speaker unknown; it **never inherits the previous line**. A cue records speakers only when **every speech line is labelled** (different names = several people);
    if one line is unlabelled nothing is recorded and the segment's `speakersWithheld` is true.
  - So a segment's `speakers` are the speakers that could be read **for certain**; empty = unknown, not "nobody". The full labels are in the segment's `raw` (the original text of that cue; kept through edits and splits, joined from the parts after a merge).
    To get speakers on every cue, first clean the subtitles into "one person per cue, every speech line labelled".
  - Lines starting `♪～` / ending `～♪` mark the OP / ED (`〜` is recognised too).
  - Music inside an episode (an insert song, a karaoke scene) uses the same marks, so a correct subtitle file can report OP/ED errors. Only pairs without errors import on their own; `opedErrors` and `problems` show the rest (skill `preparing-subtitles`).
  - A cue longer than 120 s cannot be a segment or sound hint: `subtitles.parse` lists it in `problems` and the preview marks it `invalid` / `too-long`. It is left out on import; split it into consecutive cues if you need it.
  - A line like `♪（ハミング）` becomes speech that is just "♪"; speech analysis fails with `frontend-failed` (`empty-text`).
- **Line text is the alignment text**: speech analysis aligns the audio to it, so it must be the words actually spoken (Japanese only for now); translations or notes inside make alignment wrong or fail.

To see how the app reads things:

| What | Command |
|---|---|
| One line | `subtitles.ruleTest {"text": "（京子）こんにちは"}` |
| Any subtitle file (no registering, no importing) | `subtitles.parse {"path", "duration"}` (topic `primitives`) |
| The associated subtitles of registered sources, before importing | `subtitles.preview {"sourceId"}` / `subtitles.previewMany {"sourceIds"}`: `segments`, `speakers` (names and counts), `hints` (sounds), `oped`, `problems`, `token` |

Importing: pass the preview's `token` to `subtitles.import` / `subtitles.importMany {"items": [{"sourceId", "token"}]}`; OP/ED markers in the subtitles are imported too.
**Re-importing** replaces only old objects that overlap a new cue in time; old segments that no new cue overlaps stay (by design); delete them with edits. A new cue that touches a **protected** old object (a segment that was edited or has manual phonemes, an edited or hand-added sound hint, a hand-marked OP/ED) is skipped (`status: skip`, `reason: protected` in the preview); with `replace: false` in `options` all old objects are kept, and `force` overrides per cue (`otto describe subtitles.preview`).
In incremental mode, a cue with unchanged time and text also keeps its previous speakers and original text. To adopt a revised subtitle file instead, pass `options: {"replaceAll": true}` in both preview and import and inspect `removed`. This mode preserves protected cues and updates eligible speakers and original text in place when the text and times are unchanged. If the preview reports unreadable blocks in `problems`, replacement is blocked. Fix those file lines and preview again.

Set an OP/ED kind explicitly through `options`: `{"opedConfirm": [{"index": 0, "kind": "OP"}]}`. The index is the zero-based pair index from preview `oped` / `pairs`, not a cue number; kind is OP or ED. Preview again and import using the same options, including for standalone OP/ED clips or to correct an inferred kind.

## Reference translations

Use a separate UTF-8 SRT or ASS. Each source holds one set. Import original dialogue separately. Translations support reading and search.

1. Call `translations.preview` with `{"sourceIds":["<id>"]}`. It looks in `Translations/` beside the media for a matching base name, preferring SRT. Override with `"paths":{"<id>":"/path/to/translation.ass"}`. The import remembers this choice. Use an empty string for automatic lookup. Check `error` and `path` for missing files, empty text or invalid timing. Skip rows without a `token`.
2. Review the count, first cue and current origin. Send `translations.import` an `items` array with each selected row’s `sourceId`, `path`, `manual`, `revision` (null on first import) and `token` unchanged. Each request commits atomically and replaces entire sets. Preview again if a file or revision changes.
3. To remove sets, call `translations.clear` with an `items` array of `sourceId` and current non-null `revision` pairs. Replacement and removal cannot be undone. Both leave original dialogue and external files intact.

## Checking one source for timing issues

Start with the scan only. The remaining examples are separate actions for choosing the mix, restoring the default track or recording actual listening. See `otto guide audio`.

```sh
otto call subtitleQuality.scan '{"sourceId":"SOURCE","level":"normal"}'
otto call subtitleQuality.configure '{"sourceId":"SOURCE","mixId":"STREAM_ASSET"}'
otto call subtitleQuality.configure '{"sourceId":"SOURCE","mixId":null}'
otto call subtitleQuality.listened '{"sourceId":"SOURCE","tokens":["TOKEN"],"listened":true}'
```

- The scan reads all live text segments including OP/ED. It follows default vocals. Only when requested, select a full-length original mix track from this source with `configure`. This choice persists for this source. Pass null to follow vocals again. Repeat the current setting to retry a failed measurement.
- `empty` means no lines, `waiting` needs a vocal track, `pending` needs more time, `partial` has unmeasured edges and `failed` supplies an error. Read again on `subtitleQuality.changed` or poll after a delay. Check for `ready` and compare both `timelineChecked` and `audioChecked` against `totalEndpoints` before reporting full coverage of these checks.
- `rows` includes every line. Filter by `selected` for the requested level. Use `strong` for strong evidence, `normal` for standard screening (default), `wide` for all flags and `all` for every line. Times are source seconds. Both `head` and `tail` give gapMs (negative for overlap), outsideSource, reason and measurement (null when unchecked). Check the actual `assetId` and use the mapping when exporting. Simultaneous speech can be legitimate.
- Report `selectedListened/selected` in scope, `flagged` for the whole source and `remaining` for unheard flagged lines. Send non-null tokens of lines actually heard to `subtitleQuality.listened`. Pass false to clear. A stale token rejects the batch. Refresh and review the changed evidence. Listening leaves flags visible. Use `edits.preview` and `edits.apply` for text changes and check the line and neighbours again. Leave external subtitles untouched.

- Lines fully within a single opening or ending range have `oped` set to OP or ED and default to unselected. Lines crossing a range boundary stay eligible. For a whole episode pass both `level: "all"` and `includeOped: true` to `subtitleQuality.scan`. This leaves coverage and total flags unchanged.
- For `shared`, listen for adjacent speech and background voices. The gap is under 40 ms with at least 20 ms of continuous sound on each side of the boundary. This cannot identify the speaker. With a nonnegative gap this is a strong flag. Listen to both lines together to check whether the end of one falls inside the next. Overlaps are ranked separately. Check for overlap with `segments.checkAdd`. For confirmed simultaneous speech pass `resolve: "keep"` to `segments.add` to retain the original lines. Supply speaker names in the optional `speakers` string array. Use `replace` or `cut` only when deletion or trimming is intended.

### Fine-tune library timings

Read id, version, a non-null token and source-second bounds from `subtitleQuality.scan`. Each endpoint can supply a proposed source time in `suggestedAt`. Null means no suggestion. Check for weak consonants, breaths and background voices. Audition the original, the draft and nearby lines. Hear both sides of a shared boundary together and judge the two endpoints separately. Keep the original time for any untouched endpoint.

```sh
otto call subtitleQuality.preview '{"sourceId":"SOURCE","drafts":[{"id":"LINE","version":1,"token":"TOKEN","start":1.1,"end":2.5}]}'
otto call subtitleQuality.apply '{"sourceId":"SOURCE","drafts":[{"id":"LINE","version":1,"token":"TOKEN","start":1.1,"end":2.5}],"previewToken":"PREVIEW"}'
```

Preview leaves the library unchanged. Inspect phoneme impacts under `changes`, `newOverlaps` and rechecked lines and neighbours under `affected`. Submit the same drafts with previewToken. A conflict rejects the batch. Scan again before retrying. Save editId for batch undo with `edits.undoOne`. Recheck the edited lines and neighbours.

## The prep checklist

`sources.prep {"id"}` returns eight status items (each with `ok`). It is a status summary: no fixed order, and no item is mandatory (sources without subtitles are normal):

| item | related commands |
|---|---|
| `subtitle` (text layer) | subtitle preview and import (above); without subtitles `segments.checkAdd` → `segments.add {"sourceId", "start", "end", "text"}` (source seconds) |
| `oped` | `opedErrors` when pairs did not match on import; `oped.identify {"sourceId"}` returns `pairs` and `errors`, and writes the pairs that overlap nothing when there are no errors; `oped.add {"sourceId", "kind", "start", "end", "via": "confirm", "refs"}` |
| `separation` | see the next section |
| `defaultVocal` / `defaultSfx` | `tracks.setDefault {"sourceId", "role": "vocal" / "sfx", "assetId"}`; `tracks.originalAsVocal {"sourceIds"}` sets the original mix as vocal for many sources at once; `tracks.separatedVocals {"sourceIds"}` lists existing vocal stems and `tracks.defaultFromSeparation {"sourceIds", "model", "stem"}` makes one the default vocal track in one go |
| `subtitleCandidates` | The checklist uses the switch in `sources.get` (`subtitle_candidates`), even with zero lines. |
| `lineSamples` | Line-based sample count, kept for compatibility. See topic `samples`. |
| `speech` | `speech.preview {"entry": "source", "ids"}` → `speech.submit` with the same params → `speech.results {"jobId"}` |

In the `speech` item, segments that failed because their text has nothing to pronounce (e.g. just "♪") are counted as unreadable and do not block completion.

## Separation and vocal tracks

- Before separating, look for what exists: `tracks.separatedVocals {"sourceIds"}` lists finished vocal stems, including sources that have a stem but no default vocal track yet.
- Time cost, measured with HyperACE v2 on Apple silicon (other machines and models differ): each job takes about 8 s to start, then about 0.35 s per second of audio, so a 24-minute episode takes about 9 minutes. With one job per line, a few dozen lines take about as long as the whole episode; 10 parts of 6 s took 31 s with `ranges` against about 100 s as separate jobs. The same line separated alone, joined with others or inside the surrounding minute differs by about −9 dB, so use a longer range or the whole episode for demanding lines.
- `studio.status`: whether PyMSS Studio is installed and which models it has (if `ok` is false, check the returned error before suggesting installation). `studio.status {"refresh": true}` explicitly refreshes the installed catalog without downloading weights; nested file changes invalidate the cache. The `mode` field in `env` shows the selected `studio.mode` (default `worker`, alternative `cli`). The Studio CLI may fetch missing files during inference. If an update breaks one mode, switch in Settings → PyMSS Studio, wait for the new list and retry. A submitted job keeps its mode. Retry uses the current settings. Preserve returned stem names; stem names are matched without regard to case when assigning track uses.
- `separation.submit {"assetId", "model"}` separates the whole track; add `start` / `end` (seconds from the start of the track) to separate one part; `ranges: [[start, end], ...]` separates several parts in one job by joining them into one input (Studio works in blocks of about 22 s, so a short part alone still costs a whole block). Results: `separation.results {"jobId"}`, one new track per stem with its time mapping.
- For partial separation, pass `localTags` to tag the new stem samples or `useCurrentProject: true` to use the desktop project at submission. Whole-track separation creates no samples.
  Stems from a partial separation cover only that part; the vocal stem is marked as Vocal according to the stem settings; **every stem of a partial separation also gets a sample automatically** (whole-track separation does not) — those samples cannot be undone and deleting them needs the user's confirmation, so a many-range separation creates many samples. Every request really separates again and makes new tracks; existing results are never reused. Check `assets.tracks` before re-running, and remove extras with `assets.delete` (tracks with samples on them cannot be deleted). Separating a whole episode takes ten to several tens of minutes (how to wait: overview, "Long jobs").
- The default vocal / sfx track must cover the whole source, so a partial stem cannot be the default. But wherever a track can be named, you can pass it:
  `speech.preview` / `speech.submit` with `"assetId"` analyse on that track (only segments inside its range), and `samples.create`, `audio.export` and the primitives take an `assetId` too.
- Phoneme groups use source time. Analyze each audio stream and re-import separately. Each version belongs to its `measuredOn` track. Check `activeGroups` and `manualVersions` in `assets.deletePreview` or `assets.unused`. `assets.delete` also removes versions measured on the deleted tracks. Versions on other tracks remain available for explicit adoption. Removing tracks or sources, including after making samples independent, moves library files to system Trash by default. External originals remain in place. Use `permanent:true` only on explicit request.
- Check `sources.deletePreview` before `sources.delete`. Counts describe the source before removal. With `mediaState: "available"` and independent samples, the record, text layer and independent samples remain. Track-specific range tags retain their track and timing. To preserve the audio, make the corresponding samples independent. With `mediaState: "released"`, deletion removes the remaining record and independent samples too.
- If `rootId` is non-null and the record will be removed, warn the user that files left in a source folder will be registered again at the next startup or rescan. Deleted samples and annotations will not be restored.
- When `samples.independ` includes both the sample `ids` to keep and the source ID in `deleteSource`, it waits for existing automatic preparation on that source. For `source-has-active-jobs`, inspect the conflicting jobs and confirm again after they finish. Slice registration and media release commit together. If tracks or samples to be deleted change (`sample-plan-stale`), run `sources.deletePreview` again and confirm what to keep. If `independ-invalid` reports `slice-invalid`, keep the source media. You can retry a new clip. Restore missing, shortened or changed independent clips before releasing media.
- Use `subtitleQuality.preview` and `subtitleQuality.apply` for timing review. Preview ordinary edits such as text changes with `edits.preview`. Inspect `runId`, `manual` and `review` in `alignmentImpacts`. Caption edits preserve active groups. In `edits.apply`, copy each change's `alignmentVersions` back onto its operation alongside the segment `version`. Reload and reassess on conflict. Leave external subtitles untouched.
- For files with multiple streams, use `assets.tracks` to select the track containing the intended speech.

## Jobs and the queue

Separation, speech analysis and pitch measurement (including the primitives `speech.align` and `f0.track`) use the "model" channel; scans, `text.analyze` etc. use the "light" channel. How many run at once is set by
`jobs.concurrency_model` (default 1) / `jobs.concurrency_light` (default 2) (read with `settings.list`, change with `edits.apply`, entity `setting`).
While queued, jobs submitted by you or the user go before the app's automatic preparation jobs, otherwise first come first served; `jobs.promote` moves a queued job to the front of its channel
(the most recently promoted first); running jobs are never interrupted. A successful separation deletes its intermediate files; a failed one keeps them.

## A successful analysis is not proof of a good alignment

Alignment only looks inside "the segment's time ± the tolerance in the settings (`analysis.tolerance_before` / `analysis.tolerance_after`, 0 s each by default; current values in `settings.list`)", and it always fits the whole line into that window —
when a segment's boundaries are off, phonemes get stretched onto neighbouring sounds and the job still succeeds. When boundaries are off from the actual speech by more than a few tenths of a second, the result is unreliable (numbers in topic `primitives`).
