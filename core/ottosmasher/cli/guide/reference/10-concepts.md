# Concepts

## Objects

| Object | What it is | Read it with |
|---|---|---|
| **Source** (原素材) | One registered video or audio file, never copied. Belongs to a **work** (first-level folder) and has an **episode / identifier**. | `sources.list`, `sources.get`, `sources.prep` |
| **Audio track** (`assetId`) | Audio that belongs to a source: the original mix (`origin: stream`), external audio, separated stems (`separation`), flattened or reimported versions. For **track use** (`role`), mark a track as `vocal`, `sfx`, both or neither. Each source can have at most one **default vocal track** and one **default sfx track**. | `assets.listForSource`, `assets.tracks` |
| **Text layer** | Per source: **segments** (what was said: `text`, `speakers`, `start`/`end`), **sfx hints**, **range tags**, **OP/ED** ranges. Comes from subtitles or is typed by hand. | `textLayer.list` |
| **Phonemes** | Groups of annotations on the source clock, created from captions or audio selections. | `speech.forAsset`, `speech.sample`, `speech.groups` |
| **Sample** | A usable piece cut from a source: a range on one track (use subtitle candidates for a season, then save selected clips or make manual cuts, see `otto guide samples`), with name, **sample type** (`nature` can be `speech`, `pitched`, `unpitched`, `music` or `unclassified`), tags, star, rating. Samples read active groups overlapping their judge interval. | `samples.list`, `samples.get`, `samples.ids` |
| **Fixed result** | The saved outcome of a rhythm or pitch search. | `results.list`, `results.page` |
| **Job** | Any long or model-based work (scan, separation, analysis, export of video). | `jobs.list`, event `job.updated` |

A file may have several audio streams (the main mix, a commentary, a dub in another language…). Each is registered as an `origin: stream` track, but a source has only one **analysis track**
(`default_audio_stream` in `sources.get` = the `ordinal` of an audio stream in `streams`; `audio_streams` in `sources.list` is how many there are):
subtitle import, setting the original mix as vocal, creating samples from lines and playback all use it. On registration the app picks the stream whose language tag matches the source language in the settings, else the first one —
with no tags, or a commentary tagged with the same language, it picks wrong; to change it see topic `combine`. Changing it does not switch the default vocal track.
Streams share a source clock and text layer. Each audio stream has separate phonemes. Register separate sources for independent text layers.

## Time

Every time value says which clock it uses: **source seconds** (segments, OP/ED, `source_start`/`source_end` of a sample),
**seconds from the start of the track** (sample `start`/`end`, separation ranges), **file seconds** (inside a media file). The app converts between
them; you normally pass back the values it gave you for the same object.
`assets.get` returns `mapping` as a series of points `[[track seconds, source seconds], …]`. For a stem separated from seconds 100–110 of the source, `[[0, 100], [10, 110]]` maps second 2 on the track to second 102 in the source.
WAV export results carry the `mapping` of the file itself (file seconds → source seconds); convert times from external tools back to the source with it (topic `export`).

## Tags

Tags are strings, usually `namespace:value`. Facets: `work:` (from the work folder), `type:`, person (`character:` /
`participants:`, from segment speakers), `pitch:`, and **other** (anything else, e.g. `topic:game`). A sample's **effective tags**
= tags added directly to the sample + tags inherited from its source and from range tags it lies in.
Tag expressions: `NOT` > `AND` > `OR`, parentheses, double quotes, `ns:*` for a whole namespace. Check one with `tags.checkExpr`.

## Changing data

* Most writes go through the **edit channel**: they are atomic and undoable, and objects carry a `version`.
  Commands such as `samples.batchEdit`, `tags.globalPlan`, `works.settingsBatch` return a **preview** with a `batch`;
  you inspect it and pass the batch unchanged to `edits.apply`. If something changed meanwhile, `edits.apply` refuses (re-plan).
* Some commands write directly but are still undoable (`tracks.setDefault`, `visuals.bind`, `subtitles.importMany`, ...).
* A few cannot be undone; they need the user's confirmation (overview, "Commands that cannot be undone").
* Two-step flows with a **token**: `samples.plan` → `samples.createPlanned`, `subtitles.preview(Many)` → `subtitles.import(Many)`.
  Pass the token back; if the data changed you get a `*-stale` error: plan again.

## Jobs and events

Job commands return a job summary (`id`, `status` = queued / running / succeeded / failed / cancelled / interrupted, `progress`,
`error`, `result`). Use `--wait`, or `otto wait job <id>`, or watch `otto events --name job.updated`.
Searches return `{"searchId"}` and end with event `search.finished`; `--wait` handles that too.
Batch jobs keep per-item results (`speech.results`, `flatten.results`); a job where no item succeeded is `failed` (`job-all-items-failed`; per-item reasons are still in the results),
and one success is enough for `succeeded` — so `succeeded` does not mean every item worked; check per-item failures in the results (per-item results, `warnings` or `f0Errors` in `result`, etc.).
List all events with `otto commands --events`.
