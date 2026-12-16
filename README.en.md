<p align="center">
  <img src="assets/brand/logo-1024.png" alt="OttoSmasher" width="160">
</p>

<h1 align="center">OttoSmasher</h1>

<p align="center">A local workstation for otoMAD material</p>

<p align="center"><a href="README.md">简体中文</a> | English</p>

<p align="center">
  <a href="https://github.com/Axolyz/OttoSmasher/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Axolyz/OttoSmasher?include_prereleases&label=release"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue"></a>
</p>

**OttoSmasher is a sample workstation for otoMAD and sample-based singing.** Organize anime dialogue, game voices and sound effects in one library. Find sounds by character, words, pronunciation, rhythm or pitch. Listen in context and send the parts you choose to a DAW or video editor.

Need a character to sing “ka” on D4? Search a season of dialogue for `k a`, ask for a 200 ms vowel near D4 and compare the first few recordings. Keep two deliveries, trim them and switch between them against the melody in HiFiShifter.

[Quick start](#recommended-workflow) · [Pronunciation search](#pronunciation-search) · [Voice Typecase](#voice-typecase-and-sample-based-singing) · [Agent setup](#using-llm-agents) · [User guide in Chinese](docs/user/README.md)

**Version note**　This page covers [**0.3.0**](https://github.com/Axolyz/OttoSmasher/releases/tag/v0.3.0). Read the [upgrade notes](#will-updating-lose-my-data) before updating from 0.2.2.

The app runs on Apple silicon Macs and Windows 10 / 11 x64. Development testing focused on macOS. The new features have yet to be verified on Windows hardware. See [Installation](#installation). The UI and CLI guides are available in English and Chinese. The longer tutorials are in Chinese.

<table>
  <tr>
    <td width="50%"><img src="docs/images/library-detail.webp" alt="Library: sample list and detail area with waveform, phonemes, pitch curve, rhythm and beat-fit"></td>
    <td width="50%"><img src="docs/images/sources.webp" alt="Sources page: picture, script with speakers, and the episode timeline with lines, sound hints and range tags"></td>
  </tr>
</table>

## Recommended workflow

For a season of Japanese dialogue, start with searchable clips and save individual takes as you go.

1. **Register the sources and import the subtitles.** Put each video next to a subtitle file with the same base name. Register the folder, check the associations and import the lines. Correct any large timing offsets before import.
2. **Choose the default vocal track.** For a mix with music, separate vocals with PyMSS Studio first. For dry speech, mark the original mix as vocals and use it as the default.
3. **Enable subtitle candidates.** Right-click an episode or a series group. Open **Work and input settings**, turn on **Include subtitle clips in the sample library** and save. The library now follows the imported lines. You can skip bulk sample creation. Version 0.2.2 has the per-source switch. Version 0.3.0 adds the group switch.
4. **Check timing and analyze speech.** Audition a few flagged boundaries. Run speech analysis on the episodes you want to search by Japanese pronunciation or rhythm. You can search the script by text immediately.
5. **Take a sound into your project.** Drag a WAV out directly, save a clip to keep its current range or collect several deliveries in [Voice Typecase](#voice-typecase-and-sample-based-singing).

You can also select ranges manually [without subtitles](docs/user/how-to.md#处理没有字幕的视频) or filter game audio, sound effects and instrument samples by pitch, transients or timbre.

## Features

### Sources and subtitle candidates

Search the script by text or reading across episodes. Switch between the mix and isolated vocals to check context. Subtitle candidates are off by default. Enabling them captures the current default vocal track and padding for each source. Candidates reference ranges in the audio and follow edits to the imported script. Lines intersecting a marked opening or ending are skipped.

Choose **Save as sample**, add a star or apply a local tag to keep the current range. Saved samples survive timing edits and disabling candidates. If you already created a season of samples in bulk, try one episode first. Existing samples stay in place and can appear alongside new candidates.

<details>
<summary>Show the setting for a whole season</summary>

<img src="docs/images/subtitle-candidates-en.webp" width="558" alt="Batch work and input settings with subtitle clips enabled">

</details>

### Subtitle timing checks

Open **Check timing** in the script to find possible cutoffs, gaps and overlaps. Press A or D to hear a boundary and H to mark the line heard and move on. In **Fine-tune**, compare the original with a draft and review changes before applying one or several. Edits stay in the library. External subtitle files remain unchanged.

| Filter by evidence | Compare and adjust a draft |
|---|---|
| ![Timing coverage and flagged lines](docs/images/subtitle-inspection-en.webp) | ![Fine-tuning one line](docs/images/subtitle-review-en.webp) |

Here all 756 edges have been measured, with 87 lines to audition in the current view. Complete coverage of existing lines can still miss uncaptioned speech.

### Process your material

Run a PyMSS model (for example, to separate vocals), cut a passage, flatten its pitch, or reimport audio. Process the result again to make your own chain. No need to open four hundred apps and kickbox your way through eight hundred exports just to make a sample.

- Samples that retain their source timing stay in sync with the picture. Jump between the sample and its source, see the processing chain, and open related samples.
- Drag samples into a DAW or export original or beat-fitted WAVs. Samples with picture can also be exported as matching video clips.
- Full-source PyMSS outputs behave like tracks on the source. Set the separated vocals as the default vocal track for new dialogue samples and analyze those samples on the clean audio. Separate once and use the result again and again.
- Cutting and creating samples only records ranges, rather than copying the source files for each sample. Separation, flattening and reimport create new audio files. Your disk doesn't have to drown in a pile of clips.
- Want to clear out a whole episode but keep a few samples? [Make them independent](docs/user/how-to.md#省磁盘) by saving only the lossless audio slices and video clips you need. After moving the original out of the library, you can still audition and export those samples, but you can't jump back to the original scene.
- Flatten just the vowels, or flatten the middle and leave both ends alone. You can also pick the target note by hand.

| Flatten: choose the range and target pitch | Task drawer: analysis, separation and flattening queue in the background |
|---|---|
| <img src="docs/images/flatten.webp" alt="Flatten bench: outer selection, processing range and target pitch"> | <img src="docs/images/tasks.webp" alt="Task drawer: list of background tasks"> |

### Organize samples with tags

Keep samples in one library and see the synchronized picture where available. No more digging through a pile of mystery files and intermediate exports.

- Samples can inherit tags from the work, speakers and source ranges. Add your own local tags and stars as you like.
- Filter by the current project to focus on the material it needs. One sample can belong to more than one project.

### Speech analysis

Align Japanese dialogue at the phoneme level. See where each consonant and vowel lands, along with pitch and relative loudness. These markings support pronunciation search, rhythm search and beat-fitting. Boundary corrections apply to the original mix and vocals separated from it.

Phonemes stay on the source timeline when you split or merge captions. For an uncaptioned utterance, select its audio and enter Japanese text to align it directly. Users and agents can inspect the history, switch versions and deactivate a group.

### Pronunciation search

Enter `sh i` for し or `d a k a r a` for a sequence. Set conditions independently for each phone. The sample library groups hits by sample. Voice Typecase lists individual occurrences within a character’s scope.

A **minimum** removes short sounds. A **target** changes audition order. Below, only the vowel in `k a` has a target length of 200 ms and a target MIDI note of 62. Target match favors less stretching and pitch shifting. Longer steady vowels carry no extra cost. Listen for a second syllable hidden inside an apparently long vowel.

![Target duration and pitch for the vowel of ka](docs/images/pronunciation-en.webp)

### Voice Typecase and sample-based singing

Keep multiple takes of a sound or transition for each character. Use the arrow keys to switch recordings, Space to play the selection and Shift + Space to hear the original line. Adjust trim in, preutterance, fixed region end and trim out. Press S to keep a candidate. Saved takes keep their own markers across alignment changes.

![Character grid, ka candidates and waveform markers](docs/images/voice-typecase-en.webp)

The development build also lets you mark an attack, vowel, lead and release on one recording. Keep the attack while comparing vowels, loop a seam and choose which part sets the beat.

Select retained takes from one cell and copy them into [HiFiShifter](https://github.com/ARounder-183/HiFiShifter). Align the preutterance point to the beat. On macOS you can send several takes at once and press T to switch between them after pasting. Other platforms offer one take at a time. UTAU export includes all retained takes, with aliases such as `ka`, `ka2` and `ka3`.

![Two takes ready to copy to HiFiShifter with independent beat offsets](docs/images/hifishifter-handoff-en.webp)

Try the [three-note walkthrough](docs/user/singing.md) in Chinese. You can choose, trim and arrange sounds by hand before drawing pitch curves in HiFiShifter.

### Beat-fit

Set a BPM to line up the onsets of vowels or moraic nasals with the beat, then audition or export the result. It tries to preserve the original rhythm.

**Optional REAPER handoff:** Paste analyzed speech with editable stretch markers, with or without beat-fit.

### Rhythm search

Need a long, pitch-stable “ah” for a lead? Draw one block and set its first vowel, minimum original duration and maximum pitch spread.

Draw the rhythm you want on a grid and find lines that can be spoken to it. Specify consonants, vowels, pitch, loudness and more for each block.

| Draw blocks and set conditions | See where hits are and how well they match |
|---|---|
| <img src="docs/images/rhythm-search.webp" alt="Rhythm search: drawing blocks and setting conditions"> | <img src="docs/images/search-results.webp" alt="Search results and detail area"> |

### Pitch search

Find passages that match your notes in the sample library or across a whole track, with or without matching the octave. Especially handy for pitch-matched otoMAD.

### Reimport

If OttoSmasher doesn't do a particular kind of processing, do it elsewhere and put the resulting audio back in its original place. Keep using the original picture and range tags.

### Training clips

In Tools, select recordings by character, tags or sample scope. Audition clips, exclude unsuitable takes and check transcripts in the export preview. Export WAV, WAV with text, GPT-SoVITS or so-vits-svc datasets. Phoneme alignment is optional.

## Using LLM agents

You can work entirely in the desktop app. Codex, Claude Code and other agents can use `otto` to call the same search, analysis and editing operations. Inspect results in the UI and undo supported edits individually or by session. When several workspaces are open, use `--workspace` to specify one.

Editable skills cover caption review and pre-import cleanup. Agents with native audio input can listen directly. Other sessions can screen measurements and hand off clips for listening. Audio-mcp is optional. You choose how to direct an agent, select takes and arrange the song.

Send this to your agent, followed by your task:

```
Please operate OttoSmasher on my computer with its command line otto: first run otto status and otto guide; if the app is not open, run otto open.
Task: Find three contrasting takes of k a in this character’s Japanese dialogue. Aim for a 200 ms vowel near D4. Reuse existing samples and subtitle candidates. Give me the source times and previews, and tell me which takes you heard. Leave my saved takes unchanged.
```

To [run audio computations without touching the library](docs/user/agents.md#只做音频计算) or learn more about setup, see [Using agents with OttoSmasher](docs/user/agents.md) (in Chinese).

## System requirements

| | |
|---|---|
| System | macOS 15 or later (Apple silicon); Windows 10 / 11 x64 (with DirectML GPU acceleration, or CPU without a discrete GPU) |
| Disk | About 1.2 GB for the app, including models; about 4 GB of workspace data at around 4000 samples, not counting the sources |
| Language | The interface is in Simplified Chinese and English; speech analysis supports Japanese only for now |
| Vocal separation | Requires a separate PyMSS Studio installation; see [verified versions](#why-install-pymss-studio-separately) |

## Installation

### macOS

1. Download `OttoSmasher-<version>-macos-arm64.zip` from [Releases](https://github.com/Axolyz/OttoSmasher/releases) and check the SHA-256 in the release notes:
   ```
   shasum -a 256 OttoSmasher-*.zip
   ```
2. Unzip it and drag `OttoSmasher.app` into Applications.
3. Before opening it for the first time, run this in Terminal:
   ```
   xattr -dr com.apple.quarantine /Applications/OttoSmasher.app
   ```
   The app is not notarized by Apple, so macOS blocks it unless you run this command. Run it again after each new download. You can also go to System Settings → Privacy & Security after it is blocked and click Open Anyway.

### Windows

1. Download `OttoSmasher-<version>-windows-x64.zip` from [Releases](https://github.com/Axolyz/OttoSmasher/releases) and check the SHA-256 with `Get-FileHash OttoSmasher-*.zip`.
2. Unzip it to any folder and run `OttoSmasher.exe`. The package is not signed, so when SmartScreen blocks it, click More info → Run anyway.

## FAQ

### Where is my data stored?

The default workspace is `OttoSmasher Workspace` under Documents. Click its name in the top bar to open, create or copy a workspace. Generated tracks and exports live under `Library/`. A workspace copy still references the same external source files.

### Will updating lose my data?

Before upgrading from **0.2.2**, quit the app and copy the entire workspace. Keep external media separately. Automatic backups in `Data/Backups/` cover only the database. Existing samples and annotations carry over without a full analysis rerun. To roll back, open the pre-upgrade copy with the old version. The migration was tested on a macOS workspace copy. Windows and packaged upgrades are unverified.

Agent users should update installed helper skills and remove calls to `otto guide playbook` and `otto setup playbook`. The app leaves existing `Agent/playbook.md` files in place.

### Does it copy or change my source files?

No. OttoSmasher only records where sources are, and it does not delete the original files on disk.

### Does it need an internet connection?

The app itself does not. Release builds include the models for built-in features; separation models are downloaded by PyMSS Studio. If you connect an agent that uses a cloud model, the lines and audio it reads may be uploaded. Whether to work that way is your decision.

### Why install PyMSS Studio separately?

**Verified PyMSS Studio versions: [v0.1.0](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.0) and [v0.1.1](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.1). Other versions are not guaranteed to work.** See [vocal separation](docs/user/how-to.md#分离人声) for setup and model choices (in Chinese).

Studio's graphical interface makes it easier to download, switch, and manage models. You can choose a model for your material and an inference runtime for your hardware without waiting for an OttoSmasher update.

Vocal separation is compute-intensive and sometimes needs hardware acceleration. Bundling a CUDA-enabled PyTorch runtime would likely push the OttoSmasher release package over 2 GB. Keeping separation in Studio keeps OttoSmasher relatively lightweight, and you can skip installing that runtime if you don't need separation.

### Can I use it without separated vocals, without subtitles, or with material that is not in Japanese?

Yes. The basic features are not affected: registering and playback, cutting on the timeline, vocal separation, flattening a whole range, pitch search, tagging, and exporting WAV files and video clips.

But many advanced features depend on clean vocals and phoneme alignment, and the impact can be large:

| Situation | What is affected |
|---|---|
| No separated vocals | Speech analysis can run on the original mix, but with background music or effects the phoneme alignment error rate rises sharply and the results are largely unusable. Beat-fit, rhythm search and REAPER stretch markers are built on the alignment, so they go wrong with it. Pitch measurement is also easily disturbed by accompaniment, which affects pitch search and automatic target pitch. Agent retiming, splitting multi-speaker subtitles and voiceprint grouping need clean vocals too. Material that is already dry, such as game voices, does not need separating. |
| No subtitles | You can annotate individual Japanese utterances directly in a selection. Subtitle candidates, script search and filtering by caption speaker require dialogue entries. You can enter lines manually or use a separate speech recognition tool and import the resulting SRT. See [working without subtitles](docs/user/how-to.md#处理没有字幕的视频) (in Chinese). |
| Not in Japanese | Subtitles can be imported, searched by text and shown as subtitle candidates. Speech analysis currently supports Japanese only, so pronunciation search, beat-fit, rhythm search, REAPER stretch markers and flattening only the vowels are not available. Agents cannot use the app's alignment and reading analysis either. |

## Known issues

- Some restricted agent sandboxes on Windows, such as DeepSeek Harness, block local named-pipe connections with Access denied. For LLM agents other than Codex, the current recommendation is to enable **Full Access** in the host.
- The first audio-mcp transcription downloads a model (turbo is about 1.6 GB) and needs a suitable network connection. Long CPU transcription can be slow; extracting short clips first helps.
- On Windows, release Alt before dropping into File Explorer.
- When you drag a WAV into a DAW on macOS, the receiving app may read `が` as `か` followed by a combining dakuten if it uses the system’s file path conversion. The WAV filename exported by OttoSmasher keeps the composed form. What you see depends on the receiving app.
- See the [roadmap](docs/ROADMAP.md) for the remaining issues.

## Feedback

Please [open an issue](https://github.com/Axolyz/OttoSmasher/issues) for problems and suggestions, with your system version, steps to reproduce, and the relevant logs from `Data/Logs/` in your workspace.

## Acknowledgements

This project uses [pydomino](https://github.com/DwangoMediaVillage/pydomino), [pyopenjtalk-plus](https://github.com/tsukumijima/pyopenjtalk-plus), [tsqyomi](https://huggingface.co/tsukumijima/tsqyomi-models), [FCPE](https://github.com/CNChTu/FCPE), [HiFiShifter](https://github.com/ARounder-183/HiFiShifter), PC-NSF-HiFiGAN from [OpenVPI](https://github.com/openvpi), [Rubber Band](https://breakfastquay.com/rubberband/), [mpv](https://mpv.io/), [FFmpeg](https://ffmpeg.org/), [ONNX Runtime](https://onnxruntime.ai/), [Electron](https://www.electronjs.org/), [React Aria](https://react-spectrum.adobe.com/react-aria/) and [PyMSS Studio](https://github.com/pymss-project/pymss-studio). The full list and their licenses are in [THIRD_PARTY.md](docs/THIRD_PARTY.md).

## License

OttoSmasher is released under [GPL-3.0-or-later](LICENSE). You may use, modify and redistribute it freely; redistribution must also be under the GPL with source code. This program comes with no warranty.

- Bundled third-party components have their own licenses; the files are in `licenses/` in the release package.
- Model weights are separate components. The alignment, reading prediction and pitch models are MIT. The flatten vocoder PC-NSF-HiFiGAN is CC BY-NC-SA 4.0, for non-commercial use only; delete `Contents/Resources/models/flatten/` before commercial redistribution.

## Development

This section is for developers; regular users can skip it. These documents are in Chinese.

- Running from source, testing, packaging: [DEVELOPMENT.md](docs/DEVELOPMENT.md)
- Development rules, for people and AI agents: [AGENTS.md](AGENTS.md)
- System structure: [ARCHITECTURE.md](docs/ARCHITECTURE.md)
- Current decisions: [DECISIONS.md](docs/DECISIONS.md)
- Plans: [ROADMAP.md](docs/ROADMAP.md)

## Friends

- [HiFiShifter](https://github.com/ARounder-183/HiFiShifter) (a friendly nudge here for its stretch marker feature; we will support it as soon as it lands)
- [HachiShifter](https://github.com/openhachimi/HachiShifter) (an editor for human VOCALOID projects)
