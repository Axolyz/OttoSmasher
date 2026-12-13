# Retiming lines

The aligner fits the whole line into the window it receives and does not look for where the line is. Numbers are in `otto guide primitives`. If a fansub's rough timing exists, start from it; fine-tuning it has worked better than the automatic tools tried so far.

Higher accuracy requires the text to match the speech in the selected window completely. Extra text that was not spoken can make alignment very inaccurate even when the time window is correct.

Subtitles in another language can help estimate the overall offset; loudness, transcription, alignment and voiceprints can also help locate speech and find suspicious cases. When changing a boundary, use the actual words and neighbouring dialogue to establish which line the sound belongs to; silence or energy changes alone do not determine the edit.

For imported lines inspect both endpoints in `subtitleQuality.scan`. Listen for padding, spill and neighbouring turns. A quiet onset can register as padding, so check it before editing.

Use `suggestedAt` selectively. Send the chosen lines with id, version, original token and proposed start and end in source seconds to `subtitleQuality.preview`. Compare the original and draft audio. Review neighbours, overlaps and manual phoneme impacts. Submit the identical drafts with the previewToken via `subtitleQuality.apply` only after review. Scan and preview again if the evidence expires.

For `shared`, listen for adjacent speech and background voices. The gap is under 40 ms with at least 20 ms of continuous sound on each side of the boundary. This cannot identify the speaker. With a nonnegative gap this is a strong flag. Listen to both lines together to check whether the end of one falls inside the next. Overlaps are ranked separately. Check for overlap with `segments.checkAdd`. For confirmed simultaneous speech pass `resolve: "keep"` to `segments.add` to retain the original lines. Supply speaker names in the optional `speakers` string array. Use `replace` or `cut` only when deletion or trimming is intended.

## Retime a line

1. Roughly locate the speech with a transcript with word times (such as audio-mcp's `audio_transcribe`) or loudness on/offsets, then check boundaries against the full sentence and neighbouring dialogue. Times from an exported file map back through its `mapping` (`otto guide export`).
2. Use the first and last phoneme times from `speech.align` to help refine the window; it stores nothing. Start with 0.1–0.2 s of margin on each side and use separated vocals, which are steadier than the original mix, then compare the final boundaries with the actual speech.
3. Use `edits.preview` to inspect `alignmentImpacts`, especially manual versions with caption differences in `review`. Caption edits leave adopted annotations in place. Pass each segment's `alignmentVersions` and segment version to `edits.apply`. Batch related changes for one undo. Leave external files untouched during library review.

## Signs the window is wrong

When `edges` is near 0, check for a clipped first or last sound or speech from a neighbouring line. The speech may also genuinely reach the window edge; judge it in context. An unusually long phoneme, such as a 0.8 s 「ン」, is another reason to check that the window matches the words.

## Check both ends

Check starts and ends, including adjacent speech with no silent gap. Use the sound to distinguish sequential turns from simultaneous overlap. At fine precision, review every suspicious case and sample other scenes; see `references/verification.md`.
