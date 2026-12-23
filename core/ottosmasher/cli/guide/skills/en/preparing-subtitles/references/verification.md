# Verification and handoff

## Check library coverage first

Follow `otto guide prepare`. Call `subtitleQuality.scan` per episode and record sourceId and the actual assetId checked. Repeat after changes. Report three separate counts.

- **Detection coverage**. Compare timelineChecked and audioChecked with totalEndpoints. Only ready with both complete establishes endpoint coverage. Empty means no lines. For waiting await default vocals, for pending await measurement. For partial report unmeasured endpoints and for failed record the error. Recheck as needed. Use `subtitleQuality.configure` for the mix only by explicit choice.
- **Listening in scope**. The rows array contains every line. Filter by each row's selected flag and report selectedListened / selected. Levels strong, normal and wide progressively include weaker suspicions. Lines entirely within one OP/ED range are excluded by default, crossing lines stay eligible. To hear every line use level all with includeOped true.
- **Whole episode**. Report flagged and its unheard subset remaining. Listening leaves flags intact. Follow `references/retiming.md` to keep or correct lines. Record unresolved questions separately even when heard.

## Listening and omissions

Take full sentences with neighbours via `audio.export` (use onConflict=number for repeated exports without overwriting) and keep mapping. Pool adjacent windows with IDs and both source and listening-file times. Follow `otto guide audio`. Send only non-null tokens of lines actually heard to `subtitleQuality.listened`. If evidence changes, refresh and listen again before marking a new token.

Endpoint checks cannot detect every omission. When requested, also check vocal activity in gaps and concurrent voices within existing lines. Hear context to distinguish missed speech from trailing sounds, breaths or background voices. Keep confirmed short exclamations and note time ranges and questions for unclear sounds. Hearing every line does not cover every gap.

## After edits and before import

Recheck edited lines and neighbours. If verification fails, retain editId to avoid duplicate writes. Recompute as needed for text or timing review flags. Successful reanalysis updates the active model version. Check candidateReason in `speech.results` and current adoption in `speech.groups`. When switching, use `speech.switchHead` with checkConflict:true to check for overlapping speech across groups. For linked groups check all segmentIds. For extended boundaryFit inspect the newly included sound.

For file preparation inspect original writing, styles and sound for names, turns, readings and effects. Use `subtitles.parse` to check format, speakers, problems and OP/ED pairs. Verify overlap, coverage and consistent names. Report actual outputs, coverage and open issues.
