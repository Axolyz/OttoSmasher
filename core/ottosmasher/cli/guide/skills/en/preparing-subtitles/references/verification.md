# Checking and finishing

## Understand these captions

Read the original text and relevant style/track information, then compare a few passages with audio. Establish how this source marks names, turns, readings and sound cues. cleaning.md gives common examples to start from; add the forms particular to these captions.

When counts or candidate collection would help, write a temporary script from those observations. Set aside unfamiliar forms to examine in context and adjust the counting method as you learn. The app's parsing rules help check the finished output.

For library work read `subtitleQuality.scan` before and after edits. Verify the track and both endpoint counts, review the selected flags and sample unflagged lines. Use `subtitleQuality.listened` only for lines actually heard. Report coverage, in-scope listening and outstanding unheard flags separately. Identify missing tracks, failures and unchecked edges. See `otto guide prepare`.

Inspect affected neighbours, new overlaps and manual phoneme impacts in the timing preview. Scan the line and neighbours again after submission. If verification fails, report the committed editId to avoid moving lines twice. Listening evidence belongs to the original bounds. A preview cannot mark the new timing heard.

Lines fully within a single opening or ending range have `oped` set to OP or ED and default to unselected. Lines crossing a range boundary stay eligible. For a whole episode pass both `level: "all"` and `includeOped: true` to `subtitleQuality.scan`. This leaves coverage and total flags unchanged.

## Review at the chosen precision

Check starts, ends, sequential turns and overlaps, including neighbouring utterances with no silent gap. Choose screening methods and thresholds for the material. At fine precision, review every suspicious case found and sample other scenes.

Use `exports.wav` for complete sentences with enough context, keep the mapping, then view the curve and check content with audio-mcp. Expand context when sound ownership is unclear, adding alignment or voiceprints as useful. Known turns can be split while names are pending, keeping known identities on their own turns.

For long work, note input versions, actual coverage, decisions and unresolved cases in a form that makes it easy to resume. Leave a short outcome and useful evidence locations for reviewed cases.

## Write back and check results

For library review, commit versioned changes with `edits.apply`. Review `text` or `timing` differences and remeasure as needed. Inspect `speech.groups` and adopt verified results with `speech.switchHead`. For `linked`, check all captions in `segmentIds` before reporting missing speech. For `boundaryFit` set to `extended`, check added audio for missed speech. When separately preparing files before import, use `subtitles.parse` to check final speakers, problems and OP/ED pairs, then check overlap, coverage and name consistency.

Inspect per-item analysis results and refresh parts affected by revisions. Update related records when inputs or arrangements change. Finish by reporting the scope actually checked, saved results and cases still needing confirmation.
