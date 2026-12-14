# Checking and adjusting boundaries

## Library timing

- Read head and tail evidence, gaps and `suggestedAt` from `subtitleQuality.scan`. Suggestions use source seconds. Null means none. Hear the original, context and proposed cut. Weak consonants can look like padding. Quiet breaths or background crying can look like clipped endings. Identify the sound before changing anything. Keeping the current cut is valid.
- `shared` means a gap below 40 ms with at least 20 ms of continuous sound on either side. Treat non-overlapping handoffs as high risk. Hear both lines together and judge each endpoint. Preserve real simultaneous speech. Before adding lines call `segments.checkAdd` and use `segments.add` with `resolve: "keep"` for confirmed simultaneous speech to avoid deleting or trimming neighbours.
- Follow `otto guide prepare`. Send sourceId and drafts to `subtitleQuality.preview`. Each draft needs id, version, a non-null token and proposed start and end in source seconds. Preserve the untouched endpoint and skip unchanged rows. Inspect manual impacts in changes, newOverlaps and neighbours in affected.
- Within authorization send identical drafts, sourceId and the returned previewToken to `subtitleQuality.apply`. On stale evidence rescan, listen and preview again. Keep editId and recheck per `references/verification.md`. For separate wording edits use `edits.preview`, return the segment version and `alignmentVersions` to `edits.apply` and refresh evidence.

## Locating speech and using alignment

Convert exported file times to source seconds with `mapping` per `otto guide export`. For broad offsets check distinct lines in several places for release mismatch and offset changes. Before import, word times or energy transitions can help locate speech. Avoid blanket shifts across already refined intervals.

`speech.align` helps refine speech already located. Supply complete spoken text. Try 0.1–0.2 s of padding on each side using separated vocals. The aligner fits text into the supplied window, so verify by listening.

## Signs the window is wrong

When `edges` is near 0, check for a clipped first or last sound or speech from a neighbouring line. The speech may also genuinely reach the window edge; judge it in context. An unusually long phoneme, such as a 0.8 s 「ン」, is another reason to check that the window matches the words.

## Check both ends

Check starts and ends, including adjacent speech with no silent gap. Use the sound to distinguish sequential turns from simultaneous overlap. At fine precision, review every suspicious case and sample other scenes; see `references/verification.md`.
