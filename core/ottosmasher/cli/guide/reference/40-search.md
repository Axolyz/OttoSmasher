# Search: rhythm (speech) and pitch

Both searches run over a **scope** (the same filter as `samples.ids`) and end in a **fixed result** that does not change when data
changes later.

In sample mode, `projectTag`, `createdBySession` and `orderedIds` restrict coverage, preparation, search and single-sound metric jobs. An empty ID list selects nothing. Omit these fields for whole source tracks. The live `metrics` filter applies only to browsing.

Rhythm search works on **samples**. For a season, reuse existing samples or enable subtitle candidates and run speech analysis as needed (see `otto guide samples`). To find where a line is in the **raw material** (which episode, what time), use `textLayer.search`:
it searches the text layer's segments and sound hints (normalised text substring or reading substring, the same rules as the samples' "line" filter); hits are positions on sources (source seconds), not samples, and nothing is stored.
`sourceIds` omitted = all sources; `notImported` = sources with an associated subtitle but an empty text layer (not searchable); `readingPending` = segments whose reading is not computed yet (still eligible for original text and enabled translation matches).

`subtitle.translation_search` and `subtitle.translation_display` default to on. A cue matches a line when they overlap by at least half the shorter duration. A translation hit has `match` set to `translation`, the original line position and empty `spans`. With display on, matching cues appear in `translations` in time order.

## Check and prepare coverage

Call `search.coverage` with the same scope you intend to search. Use `mode: "speech"` for rhythm, `"pitch"` for sample pitch and `"pitchSources"` for source tracks. Coverage reports `total` in scope, `ready`, `stale` (needs preparation), and `noAnalysis` (lacks usable speech analysis).

- In speech mode, `noAnalysis` includes samples without usable analysis and samples whose analysis could not produce an index of speech blocks. Use `speech.preview` on the relevant samples and `speech.submit` for analyses you can fill. Address the actual cause when a sample has no dialogue segment or overlapping phonemes, for example.
- In speech mode, `stale` means analysis exists but the index is missing or out of date. Let any background preparation finish, or call `search.prepare` with the same scope and `--wait`. This step builds the index. In pitch modes, `search.prepare` measures missing fundamental frequency (F0).

Check coverage again after preparation. A search only examines items ready at execution time. Report `searched` out of `total` from the result statistics and explain remaining gaps. A fixed result keeps its original coverage. Run the search again after filling gaps.

## Speech / rhythm search

```sh
otto call search.speech '{"query": {"blocks": [{"vowel": "a"}, {"vowel": "i"}]}, "scope": {"tags": {"expr": "topic:game"}}}' --wait
```
A query is a list of **blocks** (one block ≈ one syllable nucleus) with optional conditions: `vowel` (a/e/i/o/u), `consonants`,
`pitch` (0–11) and `octave`, `duration`, `trend` (up/down), `relPitch`, `loudnessMin`, `character`, ...
Use `strategy: "free"` for order only (default). For `strict` or `rank`, give every block an ordered, non-overlapping `note: [startBeat, endBeat]`.
Consecutive onsets determine a common density. A single block uses its drawn length. No extra onset may occur inside a note. Set `sustain: true` to require sound through its end.
`strict` requires proportional intervals. `rank` limits both maximum and mean relative interval errors before fitting (`maxDeviation: 0.3`, `meanDeviation: 0.15`). Both fit the exact requested onsets.
`speedRange` filters the hit window after fitting. Pass raw ranking coefficients for mean error (`rhythmWeight`, default 1, range 0–4), distance from original speed (`speedPreference`, default 0.4, range 0–1.6) and local stretch variation (`deformWeight`, default 0.5, range 0–2). Multiply the desktop multiplier by the corresponding default to get the coefficient. Zero disables that term. Run a new query after changes.
Pass top-level `bpm` to set the target or null to fit each hit close to original speed. Omission uses global BPM. Hit playback and export use the saved target. Outside a hit, whole-plan exports use the inferred density. Sample settings stay unchanged.
To rerun a fixed speech search, pass the saved query, scope and `bpm` (including null for original speed). Retired subtitle candidate hits expire.
In `rhythm.view`, `cells` gives relative durations in units. `restCells` counts rests separately, and `density` gives units per beat. Grid subdivisions only control snapping in the editor.

If relative durations, block splits, phrase boundaries or pause settings change, or an older result lacks the rhythm settings snapshot, `results.page` marks the row `stale` and `hits.resolve` returns `hit-stale`. Wait for the index to be ready and rerun the search before playback or handoff.
Bad queries fail with `speech-query-invalid` naming the field and block.

## Pitch search

Sample library search includes active subtitle candidates in scope, even before they are saved. Whole-track search covers only tracks with complete pitch measurements.

Old pitch hits without a measurement identity remain listed. Repeat the query before using them.

```sh
otto call search.pitchCheck '{"text": "0.3 C4\n0.3 E4"}'       # validate / convert the text form (one "seconds note" per line)
otto call search.pitch '{"blocks": [{"seconds": 0.3, "low": "C4"}, {"seconds": 0.3, "low": "E4"}], "mode": "samples"}' --wait
```
`mode: "samples"` searches saved samples; `"sources"` searches analysed source tracks. `params` sets cents tolerance (50),
coverage (0.8), `ignoreOctave`, `elastic` duration range, and more. Results are complete (not truncated) and approximate.

## Read results

`--wait` prints the final status with `resultId`. Then:
```sh
otto call results.page '{"id": "<resultId>", "offset": 0, "limit": 100}'
```
For sample results, pass `filters` such as `{"id":"<resultId>","filters":{"starred":true}}`. Current sample metadata filters the fixed members before paging. `total` counts matching samples and `result.stats` keeps the original stats. Use each row’s original `rank` for hits, even when ranks have gaps. Omit `filters` for the full result. Whole-track results do not accept sample filters.

Each row has `sampleId` (or `assetId` in source mode), `state` (ok / deleted / changed / stale) and `hits[]` with ranges.
A hit can be rendered or exported: `audio.export`, `video.export`, `audio.render` (with its evidence's stretch scheme), and saved as
a sample with `samples.create` (`via: "hit"`). Close a result you no longer need: `results.close`.

A speech hit’s original or stretched WAV handoff can use `scope: "plan"` to include the complete sentence or phrase used by the chosen scheme.

## Pronunciation search

Uppercase `V` matches one vowel (`a i u e o`), and `C` matches one consonant. Both exclude the moraic nasal, geminate closure and pauses. Lowercase `v` still matches `v`. Use `- V` for a vowel with no preceding consonant. Each wildcard takes one annotated phone and one condition slot. Mix them with literal phones as in `V k V`. Hits and cuts keep the actual phones.

`otto call search.pronunciation '{"phones":"V","conditions":[{"minMs":300,"maxSpread":50}],"rank":"voiced"}' --wait` finds vowels with at least 300 ms of effective duration and at most 50 cents of pitch spread, longest steady runs first.

`otto call search.pronunciation '{"phones":"d a k a r a","conditions":[{},{},{},{},{},{"minMs":200}]}' --wait` matches within one active group. Narrow by `filters` in `scope`, `sampleIds` in `scope` or `character` such as `character:One`. The zero-consonant marker `-` does not consume a condition. Use `minMs`, `maxMs` (milliseconds) and `maxSpread` (cents) as hard bounds. Choose one `rank` for the sequence. `duration` (default) favors effective length, `stable` favors smaller F0 spread and `pitch` uses only distance to supplied `targetMidi` notes. `voiced` favors longer steady runs on vowels and N, using duration for consonant-only sequences.

`{"phones":"k a","rank":"target","conditions":[{},{"targetMs":200,"targetMidi":62}]}` targets only the vowel. `target` sums the specified goals across phones. Use a positive `targetMs`, `targetMidi` (0–127), or both. Supplying `targetMs` selects `target` unless overridden. A 2× stretch costs six semitones on a logarithmic scale. Vowels and N use the steady run and incur no cost for surplus time. Consonants use measured length and count compression too. Missing requested measurements sort last. Targets never filter or recut audio.

For a fixed library tab, set `saveResult: true` without `roleId`. Pass the completed job’s `result.resultId` to `results.page`. Each hit includes phones and cuts in `pronunciation`. Use `hits.resolve` to validate the full match. By default no tab is added.

Page `search.pronunciationResults` by `jobId`, zero-based `offset` (default 0) and `limit` (1–100, default 20). `count` counts rows, one per sample ordered by best hit, or one per distinct occurrence with `roleId`. Inspect each row's `hits`, `sounds`, `issues` and `cuts`. Validate a cut with `search.pronunciationClip` using `jobId`, `hitId` and zero-based `cut`. Pass the returned `assetId`, `start` and `end` to `audio.export` in seconds from the start of the track.

For a vowel or N in `sounds`, `voicedRun` uses the same track timing as the phone. Length in ms is `1000 × (voicedRun.end - voicedRun.start)`, onset offset in ms is `1000 × (voicedRun.start - sound.start)`. Null means unmeasured. Consonants omit the field. `effectiveMs` is a separate duration. `midi` is a note number and `spread` is in cents.
