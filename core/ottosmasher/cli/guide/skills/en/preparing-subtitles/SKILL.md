---
name: preparing-subtitles
description: "Reviews captions in the OttoSmasher library or prepares subtitles for import. Use for a line or season, timing, missing speech, speaker turns and labels, or explicit file preparation."
---

# Caption review and preparation

Start with `otto guide prepare`. For imported material use library lines and leave external files untouched. For unimported material check whether import is in scope. Only do the requested parts. Preserve confirmed wording. Paths below are relative to this skill.

## Listening and scope

Follow `otto guide audio` and test a real clip. Prefer native listening to the whole line and neighbours, then the disputed cut. Text-only sessions or sessions without audio input can still run checks and prepare evidence and clips for review. Never claim listening from transcripts or measurements or retime on numbers alone.

Use the precision agreed via `otto guide workflow`. Quick targets obvious problems. Standard screens the whole scope, reviews high-risk cases and samples other scenes. Fine checks all suspect boundaries, turns and overlaps plus a sample of ordinary lines. Listen to every line when requested. Precision controls review effort. The app still checks the entire episode.

## Library review

1. Call `subtitleQuality.scan` per episode. Follow `references/verification.md` for track, coverage and selection. Reuse app checks and skip legacy local boundary screeners. Leave uncertain global offsets unresolved and continue elsewhere.
2. Pool adjacent turns, potential omissions and speaker conflicts for one listening pass. Compare original and proposed cuts per `references/retiming.md`. Use `subtitleQuality.preview` before `subtitleQuality.apply` and commit only authorized, heard and confirmed changes. Handle wording and additions separately.
3. Re-read affected lines and neighbours. Use `subtitleQuality.listened` only for current evidence actually heard. Hand off coverage, edits and unresolved cases by episode.

## Before import

Separate bilingual subtitles. For reference translations, check the separate SRT or ASS with `translations.preview` and use `translations.import` when requested. Confirm the scope before replacing entire sets. Keep spoken Japanese in the original lines.

For clear speech check `tracks.separatedVocals` first. Separate within scope and use `tracks.defaultFromSeparation` only when setting a default is requested. Back up any external file before changing it and preserve previous backups.

Check release offsets, clean text and split sequential turns before refining timing and using voiceprints as needed. Preserve simultaneous speech and distinguish unprocessed from unresolved speakers. For SRT output match the video basename, use UTF-8 and verify per `references/verification.md`. Import once if requested. Make later corrections in the library.

## Read as needed

| Task | Read |
|---|---|
| Clean messy or bilingual subtitles | `references/cleaning.md` |
| Fix the timing of segments or subtitles | `references/retiming.md` |
| Use subtitles from another release | `references/cleaning.md` ("Check timing against this release") |
| Label who says each line | `references/cleaning.md` (label audit), then `references/speakers.md` |
| Make subtitles for material with none | `references/no-subtitles.md` |
