---
name: preparing-subtitles
description: "Prepares anime subtitles for speech work: cleans the text, fixes timing, splits two-person cues, labels speakers by voiceprint, or makes timed subtitles when there are none. Use for messy, bilingual or closed-caption subtitles, mistimed subtitles, speaker labeling, or before phoneme alignment."
---

# Preparing subtitles

Goal: one UTF-8 `.srt` per video with the same name, where each cue holds one person's spoken words with accurate timing. These methods come from the author's own exploration on a few anime series. Treat the numbers as a reference.

## Recommended order

Do these in one pass and produce one final subtitle file, because later steps depend on earlier ones:

1. Separate the vocals.
2. Check the timing against this release and fix any overall offset, because alignment needs windows that are close. Read `references/retiming.md`.
3. Clean the text down to spoken words, because it becomes the alignment text. Read `references/cleaning.md`.
4. Audit the speaker labels. Read `references/cleaning.md`.
5. Split two-person cues, because voiceprints need one person per range. Read `references/cleaning.md`.
6. Compute voiceprints on the split lines and label speakers. Read `references/speakers.md`.
7. Write one final subtitle file, check it, and import it once.

## If you only need part of it

| Task | Read |
|---|---|
| Clean messy or bilingual subtitles | `references/cleaning.md` |
| Fix timing, or use subtitles from another release | `references/retiming.md` |
| Label who says each line | `references/cleaning.md` (label audit), then `references/speakers.md` |
| Make subtitles for material with none | `references/no-subtitles.md` |

## Before you start

- Use separated vocals where you can, because splitting and alignment need a clear voice.
- Check audio input with a short real clip. Prefer native listening to whole lines with neighbours. Text-only sessions or those without audio input can screen by waveform, transcript and alignment and flag pending listening. Optional audio-mcp measurements do not establish listening.
- You need a forced aligner for the language. The numbers here were measured with pydomino on Japanese.
- Keep a backup of every subtitle file you change.

## Use transcripts to check, not to replace

Whisper misses high-pitched exclamations and crowd chanting, and a prompt with character names can produce text nobody said. When a transcript disagrees with the subtitle, use the waveform and the original subtitle to decide.

## Precision and completion

Follow the user's scope and precision. If the task is small and clear, go ahead. Ask about quick, standard or fine review only when an unresolved choice would materially change scope, time, cost or the amount of text rewritten. Fine includes full-scope screening, review of every suspicious boundary/turn and samples of other scenes; every-line review can be added. Choose methods for the material and keep notes on decisions and remaining cases.
