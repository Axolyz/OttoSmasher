# Listening and measurement

## Check the input available in this session

When sound matters, try a short real clip with context. Verify that the host delivers audio content to the current model. A path, local playback, a tool listing or a transcript cannot establish this. Exports and counts can proceed directly.

- **Multimodal with native audio input** — prefer direct listening. Hear the complete passage for speakers, weak onsets, trailing sounds and background voices. Compare cuts or loudness-matched A/B clips, using app measurements for precise timing. No MCP setup is required.
- **Text-only or no audio input here** — start with app checks and analysis. Waveforms, spectra and timed transcripts can help locate issues. Separate measurements, inferences and pending listening. Hand off clips with source, times and unresolved questions to a human or audio-capable model. If native listening was requested, disclose the gap and leave listening pending.

## Prepare and verify clips

Use `exports.range` or `exports.wav` in asset-local seconds. Keep the asset ID, actual bounds and `mapping`. Follow `otto guide export` to convert file times to source seconds. Keep identities and both time ranges when pooling clips. Artificial joins cannot establish speaker transitions.

- For captions, check the track and coverage in `subtitleQuality.scan` and hear whole lines with neighbours. ASR may miss exclamations and energy may come from background voices. Use `subtitleQuality.listened` only for current evidence actually heard. See `otto guide prepare`.
- For voice libraries follow `otto guide voicebanks` to resolve the range or render from `voiceLibrary.audition`. Feed the actual sound to the model. Compare the original, cut and target register. Distinguish measured duration and pitch from perceived timbre and seams. Compare individual parts, the selected seam and the full assembly. A loop starts at `loopStart` seconds on the mix timeline.

## Optional tools

Reuse available tools for additional measurement or transcription. `otto setup audio --for other` only prints audio-mcp connection instructions. Version 0.4.0 supports view/analyze/timeline/melody via CLI and transcription via MCP. First turbo transcription may download about 1.6 GB. Test only the operations needed on a short clip and report failures.

The first uvx invocation, including `--help`, may download dependencies; the first transcription may also download a model. Follow “First-time setup” in the overview before these downloads. Reuse an existing environment directly.

Check the CLI syntax with:

```sh
uvx --from 'audio-mcp[speech]==0.4.0' audio-mcp view --help
uvx --from 'audio-mcp[speech]==0.4.0' audio-mcp analyze --help
```

Reuse the host connection first. For CLI calls, keep its package version, extras, Python and cache configuration. `uvx` aliases `uv tool run` and reuses isolated cached environments. A missing executable on PATH or an empty `uv tool list` does not establish that a uvx cache is missing: try the existing launch command. Let uv manage the environment; refresh it when upgrading or troubleshooting.
