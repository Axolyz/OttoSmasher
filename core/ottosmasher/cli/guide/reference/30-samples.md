# Samples: creating, speech analysis, tags, finding

Reuse existing samples first. For season-wide search, enable subtitle candidates for the requested sources so they follow the imported script. Read `version` and `subtitle_candidates` with `sources.get`. Each source starts with candidates off. Import the lines and set a default vocal track. Pass `{"subtitle_candidates":true}` as the fields of a versioned `source` edit via `edits.apply`. Enabling records the current track and padding. Skip bulk sample creation. Submit speech analysis separately when needed.

Rows with `subtitle_candidate` set in `samples.list` can be searched and auditioned immediately. Rerun a query if a line change invalidates a hit. Starring or tagging a candidate saves it in place. To keep it without tags, use a versioned `sample` edit with `{"candidate_state":0}`. Disabling the source setting removes unsaved candidates and keeps saved ranges.

## Read the lines

```sh
otto call textLayer.list '{"sourceId": "<id>"}'
```
`segments[]` has `id`, `text`, `speakers`, `start`/`end` (source seconds), `oped` (inside OP/ED), `analysis`, `usedBy`
(how many samples already read it). Decide yourself which lines you want (for example "the line talks about games").
Use `samples.list {"text": "..."}` to search names, notes, original lines, readings and enabled translations. When display is on, matching rows in `samples.get`, `samples.list`, `samples.rows` and segments in `textLayer.list` include `translations`. Samples use lines overlapping their judge interval and deduplicate by cue identity. Even on a tiny cut, translations describe the original line.

## Create samples from chosen segments

Use this for fixed ranges when no suitable sample or candidate already exists.

```sh
otto call samples.plan '{"from": {"kind": "segments", "sourceId": "<id>", "ids": ["<segId>", ...], "track": "default"}}'
```
The plan has `token`, `missingDefault` (a default track the source still needs — set it first), and `items[]` with `key`,
`name` (= the line), `nature`, `status`. Only `status: "pending"` items can be created (`oped`, `no-name`, `out-of-track` cannot).

```sh
otto call samples.createPlanned '{"from": <same from>, "token": "<token>", "keys": ["<key>", ...], "nature": "speech"}'
```
Returns `ids` of the new samples. Use `overrides` to set names or tags for individual samples, for example `{"<key>": {"name": "...", "localTags": ["project:demo"]}}`. The tags are saved in the same transaction as the sample.
Other sources of samples: `kind: "whole"` (whole sources, `sourceIds`), `"hints"` (sfx hints), `"selection"`
(`assetId`, `start`, `end` in seconds from the start of the track), or one range directly with `samples.create {"assetId", "start", "end"}`.

## Analyse speech

```sh
otto call speech.preview '{"entry": "samples", "ids": ["<sampleId>", ...]}'   # run / fresh / blocked with reasons
otto call speech.submit  '{"entry": "samples", "ids": [...]}' --wait
otto call speech.results '{"jobId": "<job>"}'
```
Fresh analyses are skipped unless `rerunFresh: true`. For `segments` in `speech.preview` and `speech.submit`, `readerAssetId` chooses the measurement track as for a sample. Explicit `assetId` takes precedence. `speech.sample` reads adopted speech in the judge interval. Review `unmatchedSegments` separately. A null `boundaryFit` can still have usable phones. Inspect `review` and check added audio for `extended`.

Create, inspect, deactivate and restore an independent group. Use the returned `unitId`, `runId` and latest `version` in each write.

```sh
otto call speech.annotate '{"assetId":"<track>","start":1.1,"end":1.6,"text":"えっ"}' --wait
otto call speech.groups '{"assetId":"<track>","start":1.1,"end":1.6}'
otto call speech.archive '{"unitId":"<group>","version":1}'
otto call speech.switchHead '{"unitId":"<group>","runId":"<run>","version":2,"checkConflict":true}'
```

`speech.annotate` uses track-local seconds and Japanese text. Success activates a new group without creating a caption. `speech.groups` finds speech spans or original targets overlapping the selection and returns source seconds. Successful reanalysis after a caption edit updates the active model version. Only active manual edits are protected. Switching back to a model restores automatic updates. For `speech.saveManual` supply the reader `assetId` and its local times. Deactivate duplicates to resolve conflicts. Reload on version conflict.

`originSegmentId` identifies the original caption. `segmentIds` lists current links. `segmentId` is non-null only for a single link. After a split or merge, `review=linked` indicates inherited annotations. Remeasurement of a caption already using another group adds a candidate. `active` indicates adoption. Read the current group version before switching or deactivating it.

In `speech.preview`, `candidates` counts skipped unused matches within `fresh`. For newly registered successes, `speech.results` returns `runId` and `candidateReason` (null if activated at completion). Skipped candidates report `existing`. For current state see `active`, `headRunId` and `archived` in `speech.groups`. An inactive group retains its head, which may lie outside the query range. With `checkConflict:true`, `speech.switchHead` returns `speech-group-overlap` and source seconds without writing if speech overlaps another group. To proceed deliberately, pass false (the compatibility default).

After analysis the app prepares search indexes in the background (event `search.coverage`).

## Tag

```sh
otto call samples.batchEdit '{"ids": [...], "fields": {"addTags": ["topic:game"]}}'   # preview, nothing written
otto call edits.apply '{"batch": <batch from the preview>}'
```
`fields` can also set `name`, `nature`, `starred`, `rating`, `removeTags`. Effective tags of samples: `tags.ofSamples {"ids"}`.
Rename or remove a tag everywhere: `tags.globalPlan` → `edits.apply`.

## Find samples

`samples.ids` (all matching ids) and `samples.list` (pages, `limit`/`offset`, `sort`) take the same filter:
`natures`, `starred`, `text`, `sourceId`, `expr` (main expression), `tags: {"facets": [{"facet": "other", "values": ["topic:game"]}], "expr": "..."}`.
Example: `otto call samples.ids '{"tags": {"expr": "topic:game AND character:*"}}'`.
Use `tags.facets` for tag values and counts. Pass `resultId` for a fixed sample result or `orderedIds` for a group of samples. Omit both for library totals.
Use `projectTag: "project:dil"` to match that exact tag added directly to the sample.

## Add products to a project

Read the current project and exact `projectTag` from `otto call workflow.context`. New samples stay outside any project by default, regardless of the desktop auto-add toggle. If the user asks to add them to the current project, pass `useCurrentProject: true` to `samples.create` or `samples.createPlanned`. For a plan, it applies to all selected keys. The app reads the project at creation time. If no project is selected, the call returns `current-project-unset` before creating samples.

For a task spanning multiple calls, capture the exact tag at the start to keep the same project throughout. Pass `localTags` to `samples.create` or `overrides[key].localTags` for chosen items in `samples.createPlanned`. For existing samples, use `addTags` in `samples.batchEdit` and apply the returned batch.


## Cached acoustic metrics

`samples.metrics {"ids": [...]}` reads existing metrics with ready/stale/missing state for each sample. Use `metrics.prepare` to compute missing measures. Fields with no measured value remain null. For a pitch curve, read measure.f0 over the sample's range on its track; the list's glyphs show its speech shape.

`spectrum.get` returns data bytes with the scale, nyquist and row-center frequencies in Hz, useful for interpreting log/mel rows. List sorting accepts created / name / source / duration / rating / used. createdBySession filters samples by their creation session and also works with samples.ids. Use IDs to identify tracks or samples with repeated names.

For `samples.list`, pass `direction` as `asc` or `desc`. `used` sorts by last use. Missing values always come last. Publishing counts as use. Preparing a drag alone does not.
