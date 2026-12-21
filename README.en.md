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

OttoSmasher is a workstation for otoMAD material. It keeps lines, samples and sound effects from anime, videos, game voices and sample packs in one place, and handles cutting, vocal separation, flattening and beat-fitting. You can search the whole library by rhythm or pitch, then hand the results to a DAW or video editor. Coding agents such as Claude Code and Codex can connect through the CLI.

OttoSmasher doesn't generate music. It takes some of the busywork out of managing and processing samples. You (and your agent) decide how to arrange and produce the piece.

**The project is at an early stage, so expect bugs and rough edges. I mainly use macOS. Windows has had basic hands-on testing, but some bugs may remain.**

Download: [Releases](https://github.com/Axolyz/OttoSmasher/releases) (macOS on Apple silicon, Windows 10 / 11 x64). See [Installation](#installation) for the steps.

The user documentation is currently in Chinese only. The interface is available in English.

<table>
  <tr>
    <td width="50%"><img src="docs/images/library-detail.webp" alt="Library: sample list and detail area with waveform, phonemes, pitch curve, rhythm and beat-fit"></td>
    <td width="50%"><img src="docs/images/sources.webp" alt="Sources page: picture, script with speakers, and the episode timeline with lines, sound hints and range tags"></td>
  </tr>
</table>

## Recommended workflow

For speech material such as anime and voiced videos, we recommend:

0. (Optional) If your subtitles are not ready, [prepare them first](docs/user/how-to.md#预处理字幕) (guide in Chinese)
1. Organize the material into one folder per work, with a same-name subtitle file next to each video (see [folders and subtitle format](docs/user/reference.md), in Chinese)
2. Register the folder in OttoSmasher. Same-name subtitles are linked automatically; import them with one more click
3. Separate the vocals and set them as the default vocal track (requires PyMSS Studio and a manually downloaded model). Music and effects can throw off alignment and pitch measurements. Skip separation if you already have isolated vocals
4. Enable [subtitle candidates](docs/user/how-to.md#让字幕自动生成采样候选), check timing and run speech analysis as needed
5. (Optional) Search the library for samples
6. Drag original or beat-fitted WAVs into your DAW, or export WAV files and video clips

OttoSmasher also supports other ways of working:

1. Review a source and hand-pick the lines you like, without creating samples in bulk
2. Material without separated vocals or [subtitles](docs/user/how-to.md#处理没有字幕的视频), or in languages other than Japanese, can still be cut, separated, flattened and searched by pitch
3. Import game voice packs, sample packs and instrument one-shots, and filter them by pitch, transient or timbre

For a first run, follow the [tutorial](docs/user/tutorial.md) (in Chinese). The full documentation is in the [user guide](docs/user/README.md) (in Chinese).

Want help from an agent? See the [OttoSmasher harness](#using-llm-agents-with-the-ottosmasher-harness).

## Features

### Browse your sources

Import dialogue timings and optional speaker labels from subtitles, then jump around the original video from the script. Search by text or reading, including across episodes. After full-source separation, switch to the vocal track or another output, such as the backing track. Turn a line into a sample named after the dialogue.

To search Japanese lines in your own language, put a separate translated SRT or ASS with the same base name in `Translations/` beside the media. Right-click a source or work group and choose **Reference translations…** to import it. Display and search have separate switches under Settings → Subtitles.

Subtitle candidates follow timing edits in the library. Star one you like to keep its current range, even if you edit the subtitles later.

### Subtitle timing checks

Caught the end of someone else’s line in your sample? Check the script for possible cutoffs, gaps and overlaps. Compare edits by ear and apply them in batches. The original subtitle files stay untouched.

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

### Pronunciation search

Run Japanese speech analysis on material in your library, including subtitle candidates. In the library, open the ▾ menu next to the search button above the sample list and choose **Pronunciation**. Separate phonemes with spaces.

Need a long, pitch-stable “ah” for a lead? Search for `a`. Under **Per-phone conditions**, try a minimum of 300 ms and a maximum pitch spread of 50 cents, then choose **Longest steady run**. If any vowel will do, replace `a` with the wildcard `V` to search all five vowels at once.

Want a drawn-out 「し」? Search for `sh i` and set a minimum duration for `i`. For a whole phrase like 「だから」, try `d a k a r a`. Set conditions per phoneme and bring matches close to your preferred duration and pitch to the top.

### Voice Typecase

Pick a cell in the [pronunciation grid](docs/user/how-to.md#活字声库) to hear your saved takes. Choose **Find more** for additional recordings, or search all unsearched cells from the voice menu. Audition the matches, listen to the original lines and keep several takes of the same sound or transition. Drag a WAV straight from a row, a waveform selection or a mix. Drag a grid cell to reuse the take you last selected or saved there.

![Pronunciation grid, takes of ka and waveform editor](docs/images/voice-typecase-en.webp)

Each take has its own trim points, preutterance and fixed region. You can also splice takes and export a UTAU voicebank.

### Beat-fit

Run phoneme alignment, then set a BPM to line up the onsets of vowels or moraic nasals with the beat, then audition or export the result. It tries to preserve the original rhythm.

**Optional REAPER handoff:** Paste analyzed speech with editable stretch markers, with or without beat-fit.

### Rhythm search

Draw the rhythm you want on a grid and find lines that can be spoken to it. Specify consonants, vowels, pitch, loudness and more for each block.

| Draw blocks and set conditions | See where hits are and how well they match |
|---|---|
| <img src="docs/images/rhythm-search.webp" alt="Rhythm search: drawing blocks and setting conditions"> | <img src="docs/images/search-results.webp" alt="Search results and detail area"> |

### Pitch search

Find passages that match your notes in the sample library or across a whole track, with or without matching the octave. Especially handy for pitch-matched otoMAD.

### Reimport

If OttoSmasher doesn't do a particular kind of processing, do it elsewhere and put the resulting audio back in its original place. Keep using the original picture and range tags.

### Training clips

In the sample library, filter by character or tag, select samples and export WAVs, WAVs with transcripts, or datasets for GPT-SoVITS and so-vits-svc.

### Agent integration and harness

Ask Codex or Claude Code to find lines, run analysis or pick samples. The results appear in the app so you can listen and take over. You can undo supported edits individually or by session. By default, irreversible operations such as deleting sources need your approval.

- You can edit the built-in skills for cleaning subtitles, fixing timing and labeling speakers. If you need spectrograms, loudness measurements or timed transcripts, you can also connect audio-mcp.
- I included [`picking-instruments`](docs/user/agents.md#修改-skill-和约定) for fun. Give the agent a MIDI file and some source material, and it’ll pick samples and put together a preview. I got pretty hit-or-miss results with 6.2. By 6.3a the agent was picking samples much the same way on its own.
- I don't plan to ship a “generate a YTPMV” skill. If you want your agent to make the whole thing, go for it. To write that skill I'd have to decide what makes a good arrangement, which sounds to use and where the jokes go. I'd rather leave those choices to you and your agent. I don't want my taste baked into everyone's defaults, churning out the same AI slop.

## Using LLM agents with the OttoSmasher harness

The CLI gives agents access to almost everything you can do in the app, plus standalone audio tools. You can script those operations in batches and switch back to the desktop whenever you want.

### Getting started

Send this to your agent, followed by your task.

```
Please use the otto command line to operate OttoSmasher on my computer. Run otto status first. If the app isn't open, run otto open. Then read otto guide.
Task: ...
```

To [run audio computations without touching the library](docs/user/agents.md#只做音频计算) or learn more about setup, see [Using agents with OttoSmasher](docs/user/agents.md) (in Chinese).

### Example prompts

These prompts and results date back to 6.2a. Your mileage with 6.3 may vary.

#### Prompts that worked well for me

- Find some gloriously overdramatic lines from Akari. Short lines that actually mean something, please. Save them as samples and tag them.
- Find some long, steady screams from Yasuko around C4. The pitch detector often gets screams wrong, so check the spectrograms individually.
- Look at bar 14 in the MIDI and tune those screams roughly to the chord tones. Skip flattening so they keep their texture. Try Rubber Band or resampling the whole clip.
- Prepare these subtitles for this cut of the video. Here's the subtitle path and the target video. (The `preparing-subtitles` skill covers cleanup, timing and speaker labels.)
- Here's a MIDI file. Find a few samples for each part based on the instruments, and check the timbres on a spectrogram.
- Find some drums with a good low end. Try envelopes, pitching down or layering hits. I want sounds that actually happen in the scene, so check the picture if needed. (The effects stem from Bandit sometimes helped me narrow the search, but it also lost chunks of the frequency spectrum.)
- Organize these videos and subtitles, set the default vocal tracks and turn on subtitle candidates. Skip episodes where I've already made samples in bulk.
- Check this REAPER or HiFiShifter project, export the video for every sample it uses and give me a timing map for the video edit.

#### Two that sounded pretty awful back then

- Here's a MIDI file. Pick lines from my library and arrange a rap. (Even with rhythm search, the flow was a gamble.)
- Pick one sample per MIDI track and render the final mix. (Judging timbre from spectrograms alone was pretty unreliable.)

### Setup notes

I recommend macOS for agent integration. Windows works too, though some agent hosts need Full Access to run `otto` in their sandbox.

For audio work I recommend a model that can actually hear the clips. In my experience, models without audio input that also struggle to follow instructions, like the DeepSeek setup I tried, take a lot more back-and-forth. Measurements can still help narrow the search. Audio-mcp is optional.

## System requirements

| | |
|---|---|
| System | macOS 15 or later (Apple silicon); Windows 10 / 11 x64 (with DirectML GPU acceleration, or CPU without a discrete GPU) |
| Disk | About 1.2 GB for the app, including models; about 4 GB of workspace data at around 4000 samples, not counting the sources |
| Language | The interface is in Simplified Chinese and English; speech analysis supports Japanese only for now |
| Vocal separation | Requires a separate PyMSS Studio installation; see [setup and compatibility](#why-install-pymss-studio-separately) |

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

The first upgrade to a version with pronunciation result tabs clears previous search tabs and hits. Saved filters, samples and annotations are preserved.

Before updating, quit the app and copy the entire workspace. Keep external media separately. Automatic backups in `Data/Backups/` cover only the database. Existing samples and annotations carry over without a full analysis rerun. To roll back, open the pre-upgrade copy with the old version. The 0.2.2 to 0.3.0 migration was tested on a macOS workspace copy. Windows and packaged upgrades are unverified.

Agent users should update installed helper skills and remove calls to `otto guide playbook` and `otto setup playbook`. The app leaves existing `Agent/playbook.md` files in place.

### Does it copy or change my source files?

No. OttoSmasher only records where sources are, and it does not delete the original files on disk.

### Does it need an internet connection?

The app itself does not. Release builds include the models for built-in features; separation models are downloaded by PyMSS Studio. If you connect an agent that uses a cloud model, the lines and audio it reads may be uploaded. Whether to work that way is your decision.

### Why install PyMSS Studio separately?

Start with the [latest stable release of PyMSS Studio](https://github.com/pymss-project/pymss-studio/releases/latest). For compatibility issues, switch between Worker and CLI in Settings → PyMSS Studio (Studio v0.1.6 includes the CLI). In Worker mode you can also try [v0.1.1](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.1), which we have tested. See [vocal separation](docs/user/how-to.md#分离人声) for setup and model choices (in Chinese).

Studio's graphical interface makes it easier to download, switch, and manage models.

Vocal separation is compute-intensive and sometimes needs hardware acceleration. Bundling a CUDA-enabled PyTorch runtime would likely push the OttoSmasher release package over 2 GB. Keeping separation in Studio keeps OttoSmasher relatively lightweight, and you can skip installing that runtime if you don't need separation.

### Can I use it without separated vocals, without subtitles, or with material that is not in Japanese?

Yes. The basic features are not affected: registering and playback, cutting on the timeline, vocal separation, flattening a whole range, pitch search, tagging, and exporting WAV files and video clips.

But many advanced features depend on clean vocals and phoneme alignment, and the impact can be large:

| Situation | What is affected |
|---|---|
| No separated vocals | Speech analysis can run on the original mix, but with background music or effects the phoneme alignment error rate rises sharply. Beat-fit, rhythm search and REAPER stretch markers are built on the alignment, so they go wrong with it. Pitch measurement is also easily disturbed by accompaniment, which affects pitch search and automatic target pitch. Agent retiming, splitting multi-speaker subtitles and voiceprint grouping need clean vocals too. Material that is already dry, such as game voices, does not need separating. |
| No subtitles | You can add individual lines or annotate Japanese speech directly in a selection. For larger batches, see [working without subtitles](docs/user/how-to.md#处理没有字幕的视频) (in Chinese). |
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
