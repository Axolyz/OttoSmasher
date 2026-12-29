<p align="center">
  <img src="assets/brand/logo-1024.png" alt="OttoSmasher" width="160">
</p>

<h1 align="center">OttoSmasher</h1>

<p align="center">A local workstation for otoMAD material</p>

<p align="center"><a href="README.md">简体中文</a> | English | <a href="README.ja.md">日本語</a></p>

<p align="center">
  <a href="https://github.com/Axolyz/OttoSmasher/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Axolyz/OttoSmasher?include_prereleases&label=release"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

OttoSmasher is a workstation for otoMAD material. It brings dialogue, samples, and sound effects from anime, other videos, game voice lines, and sound effects packs into one library. You can cut clips, separate vocals, flatten pitch, and fit speech to a beat, all in one place. Search the entire library by rhythm, pitch, and more, then send the results to a DAW or video editor. OttoSmasher is built on an agent-native architecture. Coding agents such as Claude Code and Codex can use the CLI to access nearly all of OttoSmasher’s features and data. You share a library with your agent. Ask it to shortlist clips, then audition them and adjust the cuts yourself or let the agent continue.

Designed for otoMAD production, OttoSmasher gives you finer control over samples than traditional sample managers. It organizes material into three levels: sources, audio tracks, and samples. You can work with an entire anime series or a full-length video, organize samples flexibly, and keep each clip in its original context while using very little additional disk space.

How you make an otoMAD is up to you. I deliberately left the creative process open and built OttoSmasher around general-purpose tools for preparing and organizing material. It takes care of the repetitive work. You and your agent decide how to arrange and produce the piece.

**The project is at an early stage, so expect bugs and rough edges. I mainly use macOS. Windows has had basic hands-on testing, but some bugs may remain.**

Download OttoSmasher from [Releases](https://github.com/Axolyz/OttoSmasher/releases) (macOS on Apple silicon, Windows 10 / 11 x64). See [Installation](#installation) for the steps.

The tutorial is available in [English](docs/user/en/tutorial.md), [Chinese](docs/user/tutorial.md), and [Japanese](docs/user/ja/tutorial.md). The full user guide is in Chinese, as are some of the screenshots below.

<table>
  <tr>
    <td width="50%"><img src="docs/images/library-detail.webp" alt="Library: sample list and detail area with waveform, phonemes, pitch curve, rhythm and beat-fit"></td>
    <td width="50%"><img src="docs/images/sources.webp" alt="Sources page: picture, script with speakers, and the episode timeline with lines, sound hints and range tags"></td>
  </tr>
</table>

## Getting started

If this is your first time using OttoSmasher, be sure to read the [tutorial](docs/user/en/tutorial.md). It walks you through the recommended workflow for anime and other videos with dialogue. See the [user guide](docs/user/README.md) for the full documentation.

## Features

### Drag what you hear

Drag any play button marked ⠿ with the left mouse button to get a WAV of exactly what you hear. The player at the bottom keeps your last successful preview, so you can drag out the version you heard even after moving on. You can manually clear the audio and video drag caches separately.

In Voice Typecase, a dot in the lower-right corner of a grid cell means you've selected a favorite. Drag the cell to get that recording.

![Dragging the sound you just previewed from a play button](docs/images/playback-drag.png)

You can drag out video clips, too. Left-drag a thumbnail in the sample list or the video preview in the details pane to get the clip at its original speed. For speech samples, right-drag to get video synced to the beat-fitted audio. If you let go early, you can drag the finished clip from the bottom bar.

### Browse your sources

Import subtitles to browse the script and jump straight to a line in the video. You can include speaker labels and search by text or pronunciation across episodes. Once you've separated the vocals for the entire episode, switch between the tracks the model produced, such as the vocals alone or the backing track.

![Using the script to navigate the source video](docs/images/source-navigation.png)

Samples appear at their corresponding times in a lane below the source timeline. Click one to jump to it. You can also select a range on any audio track to create a sample. OttoSmasher fills in the sample name with the dialogue by default.

### Organize samples with tags

Keep samples in one library and see the synchronized picture where available. No more digging through a pile of mystery files and intermediate exports.

- Samples can automatically inherit tags from the work, speakers and source ranges. You can also tag and star samples directly.
- Use project tags to show just the samples you need for the current project. One sample can belong to more than one project.
- Most samples just record a time range mapped to the original video and audio tracks. Cutting a sample creates no extra media file. When a step like vocal separation, pitch flattening, or re-import needs a new file, OttoSmasher saves only the audio or video it needs. No more filling your drive with tiny clips.
- When you [export a WAV from the main sample library](docs/user/how-to.md#导出和交接), the filename starts with a description of the content. The WAV itself records the source and how the timing maps back to it, so you can still trace the file back after renaming it. Each time you export, you choose a folder. If a file has the same name, you can skip it, add a number to keep both, or replace it.
- Filter temporary candidates, reverse lookup results, and [search results](docs/user/how-to.md#检索) independently by text and tags. Change the conditions in the search panel and the new search still covers the original scope. Once you've run any missing analyses, choose **Repeat original search** to open a new tab for comparison.
- Each batch of [samples your agent recommends](docs/user/how-to.md#让-agent-接手当前画面) gets its own tab, as does each set of [reverse sample search (Beta)](docs/user/how-to.md#反向搜索采样) results. You can switch back and forth to compare them. Tabs you leave open come back on restart.
- Reverse sample search traces WAV files and REAPER or HiFiShifter projects back to samples. For a project, click a match to restore the selection, drag out the clip, or export a video that lasts exactly as long as that particular use of the sample. Check the match evidence before reusing a cut.
- If a sample has video, you can export the corresponding clip directly.
- Want to clear out a whole episode but keep a few samples? [Make them independent](docs/user/how-to.md#省磁盘) by saving only the lossless audio slices and video clips you need. After moving the original file away, you can still audition and export those samples, but you can't jump back to the original scene. Range tags survive media release. To keep the audio they mark, make the corresponding samples independent. Media release stops if a clip fails validation or if you add samples or edit ones marked for deletion during the save. Keep the source file while you check the samples and clips.
- Already sampled an episode that's taking up too much space? Use FFmpeg or a similar tool to encode a lower-bitrate copy with the same timing, then choose **Replace source media…**. All your samples carry over.

![Organizing samples with tags in the library](docs/images/sample-library.png)

### Reference translations

To search Japanese lines in your own language, put a separate translated SRT or ASS with the same base name in `Translations/` beside the media. Right-click a source or work group and choose **Reference translations…** to import it. Display and search have separate switches under Settings → Subtitles. [Reference translations](docs/user/how-to.md#参考译文) are annotations. They stay out of the text layer, so they don't appear on the source timeline, trigger automatic cuts, or generate subtitle candidates. See [subtitles and translations](docs/user/en/tutorial.md#subtitles-and-reference-translations).

### Subtitle candidates

After importing subtitles and setting a default vocal track, open **Work and input settings…** and turn on **Show subtitle candidates in the library**. You can audition, search and drag out eligible lines. Candidates follow edits to the dialogue.

Click **Save as sample** or star a candidate to keep it. Turning the option off removes only unsaved candidates. Saved samples still use the original track. Before moving the source file, [make the samples independent](docs/user/how-to.md#省磁盘) to store audio slices.

![Enabling subtitle candidates for a source](docs/images/subtitle-samples.png)

### Process your material

Run a PyMSS model (for example, to separate vocals), cut a passage, flatten its pitch, or re-import audio. Process the result again to make your own chain. No need to open four hundred apps and kickbox your way through eight hundred exports just to make a sample.

- Most processing preserves the timing map back to the source, so the picture stays in sync with the processed sample. Jump from a sample to the source and back, or open the details pane to see the processing chain and visit related samples.
- Full-source PyMSS outputs behave like tracks on the source. Set the separated vocals as the default vocal track for new dialogue samples and analyze those samples on the clean audio. Separate once and use the result again and again. By default, separated tracks use MP3 at the highest variable-bitrate quality setting. That's a good fit for vocal tracks with long stretches of silence. You'll be hard-pressed to hear a difference from WAV, though MP3 is still lossy.
- Flatten just the vowels, or flatten the middle and leave both ends alone. You can also pick the target note by hand.
- Want to use an effect or another process OttoSmasher doesn't have? Do it in another app, then use **Re-import** to put the audio back in its original position. It comes in as a new local track, so you can keep the original video mapping and range tags.

![Following a sample through the processing chain](docs/images/sample-processing.png)

| Choose the range and target pitch for flattening | Track analysis, separation, and flattening jobs in the background |
|---|---|
| <img src="docs/images/flatten.webp" alt="Flatten bench: outer selection, processing range and target pitch"> | <img src="docs/images/tasks.webp" alt="Task drawer: list of background tasks"> |

### Speech analysis

View pitch and loudness curves in the player. For Japanese dialogue, OttoSmasher uses pydomino to align the text to the audio and timestamp each phoneme. Pronunciation search, rhythm search, beat-fitting, and agents can all use those timestamps.

![Phoneme timing and pitch after speech analysis](docs/images/speech-analysis.png)

### Pronunciation search

Run Japanese speech analysis on material in your library, including subtitle candidates. Open the search menu above the sample list and choose **Pronunciation**. Separate phonemes with spaces.

Need a long, steady 「あ」 (“ah”) for a lead? Search for `a`. Under **Per-phone conditions**, set **Min ms** to 300 and **Max pitch variation ¢** to 50. That's a minimum duration of 300 ms and a maximum pitch spread of 50 cents. Choose **Longest steady run**. If any vowel will do, replace `a` with the wildcard `V` to search all five vowels at once.

Want a drawn-out 「し」? Search for `sh i` and set a minimum duration for `i`. For a whole phrase like 「だから」, try `d a k a r a`. Set conditions per phoneme and bring matches close to your preferred [duration and pitch](docs/user/how-to.md#发音检索) to the top.

### Voice Typecase

Pick `ka` in the [pronunciation grid](docs/user/how-to.md#活字声库), filter the candidates by pitch and duration, and save the best takes as favorites. Each cell remembers the last favorite you selected. Drag the cell to get that exact recording. To fill in the gaps in one go, open the **Library menu** and choose **Search untouched cells**.

Click a cell to hear your favorites, or choose **Find more** for additional recordings. You can audition matches, listen to the original lines, keep several takes of the same sound or transition, and drag a WAV straight from a row, a waveform selection, or a mix.

![Pronunciation grid, takes of ka and waveform editor](docs/images/voice-typecase-en.webp)

<details>
<summary>See the full voice grid and candidate list</summary>

![Voice Typecase grid and candidate recordings](docs/images/voice-matrix.png)

</details>

### Beat-fit

Once you've run phoneme alignment, enter a BPM. OttoSmasher lines up the starts of vowels and the Japanese moraic nasal 「ん」 with the beat while keeping as much of the line's original rhythm as possible. Listen to the result, drag it straight out, or export it.

![Comparing the original timing with the beat-fit version](docs/images/beat-fit.png)

### Rhythm search

Draw the rhythm you want on a grid and OttoSmasher searches your library for lines that fit it. You can specify consonants, vowels, pitch, loudness, and more for each block.

Changing a sample’s relative durations, grouping, or pause settings invalidates its previous rhythm hits. Once the rhythm data is ready, click **Repeat original search** to get updated matches.

| Draw blocks and set conditions | See where hits are and how well they match |
|---|---|
| <img src="docs/images/rhythm-search.webp" alt="Rhythm search: drawing blocks and setting conditions"> | <img src="docs/images/search-results.webp" alt="Search results and detail area"> |

<details>
<summary>See the rhythm query and matches at full size</summary>

![Drawing the rhythm and setting conditions for each block](docs/images/rhythm-query.png)

![Comparing lines that match the rhythm](docs/images/rhythm-matches.png)

</details>

### Pitch search (beta)

Search your sample library or even an entire track for passages that match a pitch. You can ignore octave differences, too. Especially handy for making an otoMAD by cutting together sounds that already hit the notes you want, without pitch-shifting them.

Older pitch results without a measurement identity keep their ranking. Run the same search again to use those hits.

### Training clips

Filter the library by character and tags, check the samples you want, and [export training data](docs/user/how-to.md#训练语料). The four options are WAV, WAV with text, GPT-SoVITS, and so-vits-svc.

### Subtitle timing checks and continuous review

Caught the end of someone else's line in your sample? If your subtitles are only roughly timed, [Check timing](docs/user/how-to.md#精校与连续听审) automatically flags possible cutoffs, extra silence, and overlaps for you or your agent to review. Listen to the lines in sequence, compare edits by ear, and apply changes in batches. Edits are saved only in the library. The original subtitle files stay untouched.

### Agent integration and harness

OttoSmasher works well as both a sample library and a toolkit for making otoMAD with an LLM agent. The harness combines the CLI and skills to keep you in the loop. It exposes nearly all the app's features and data to the agent. In practice, your agent can read the data you see, perform the same operations you can, and script them in batches. It also has access to standalone audio tools.

Ask Codex or Claude Code to find lines, analyze audio, or process samples. The results appear in the app, so you can listen and take over at any point. You can undo supported changes [one at a time or by session](docs/user/agents.md#撤回-agent-的修改). Undo stops if it would overwrite a later edit. By default, your agent needs your approval before it performs a risky, irreversible operation such as deleting a source.

Open **Settings → Command line & agent**, or run `otto status` or `otto guide skills`, to sync the built-in skills in the current workspace's `Agent/skills/` folder. Updates preserve [files you've edited](docs/user/agents.md#修改-skill-和约定).

The only skills we ship are for preparing subtitles (including adjusting timings and labeling speakers) and finding opening and ending sequences. OttoSmasher focuses on managing source material, so we don’t plan to ship skills that tell agents how to make an otoMAD.

I'll keep opening up as much of OttoSmasher as I can. What you create with those tools, and how you do it, is up to you and your agent.

## Using LLM agents with the OttoSmasher harness

My first choice for working with agents is macOS. Windows works too, though many agent tools on Windows need Full Access to run `otto` because their sandboxes would otherwise block it.

I recommend a natively multimodal model that can actually hear the clips, such as 6.3a, one of the Gemini models, or MiniMax H3. The skills that come with OttoSmasher let even models without audio input do some audio analysis. But if you pick one that also struggles to follow instructions, like DeepSeek in my experience, be prepared to spend a while arguing with that big ol' whale.

> Audio measurements can help narrow down the search. Audio-mcp is optional.

### Opening message

Send this to your agent, followed by your task.

```
Please use the otto command line to operate OttoSmasher on my computer. First run otto status and otto guide. If the app isn't open, launch it with otto open.
Task: ...
```

To [run audio computations without touching the library](docs/user/agents.md#只做音频计算) or learn more about setup, see [Using agents with OttoSmasher](docs/user/agents.md) (in Chinese).

### Example prompts

These extra examples and results date back to 6.2a. Your mileage with 6.3 may vary.

#### Prompts that worked well for me

- Find some gloriously overdramatic lines from Akari. Short lines that actually mean something, please. Save them as samples and tag them.
- Find some long, steady screams from Yasuko around C4. The pitch detector often gets screams wrong, so check the spectrograms individually.
- Look at bar 14 in the MIDI and tune those screams roughly to the chord tones. Skip flattening so they keep their texture. Try Rubber Band or resampling the whole clip.
- Prepare these subtitles for this cut of the video. Here's the subtitle path and the target video. (The `preparing-subtitles` skill covers cleanup, timing and speaker labels.)
- Here's a MIDI file. Find a few samples for each part based on the instruments, and check the timbres on a spectrogram.
- Find some drums with a good low end. Try envelopes, pitching down or layering hits. I want sounds that actually happen in the scene, so check the picture if needed. (The effects stem from Bandit sometimes helped me narrow the search, but it also lost chunks of the frequency spectrum.)
- Organize these videos and subtitles, set the default vocal tracks and turn on subtitle candidates. Skip episodes where I've already made samples in bulk.
- Check this REAPER or HiFiShifter project, export the video for every sample it uses and give me a timing map for the video edit.

## System requirements

|                  |                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| System           | macOS 15 or later (Apple silicon) or Windows 10 / 11 x64 (with DirectML GPU acceleration, or CPU without a discrete GPU)                                                                                                                                                                                                                             |
| Disk             | About 1.2 GB for the app, including models. A full set of samples from 40 anime episodes takes about 1 GB of workspace storage, excluding the original media.                                                                                                                                                                                        |
| Language         | The interface supports Simplified Chinese, English, and Japanese (added in 0.4.4). Speech analysis currently supports Japanese only. See the [Chinese–Japanese glossary](docs/japanese-terminology.md).                                                                                                                                              |
| Vocal separation | Start with the [latest stable release of PyMSS Studio](https://github.com/pymss-project/pymss-studio/releases/latest). For compatibility issues, switch between Worker and CLI in Settings → PyMSS Studio (Studio v0.1.3 and later include the CLI). See [vocal separation](docs/user/how-to.md#分离人声) for setup and model choices (in Chinese). |

## Installation

### macOS

1. Download `OttoSmasher-<version>-macos-arm64.zip` from [Releases](https://github.com/Axolyz/OttoSmasher/releases). Unzip it and drag `OttoSmasher.app` into Applications.
2. Before opening it for the first time, run this in Terminal.
   ```
   xattr -dr com.apple.quarantine /Applications/OttoSmasher.app
   ```
   The app is not notarized by Apple, so macOS blocks it unless you run this command. Run it again after each new download. You can also go to System Settings → Privacy & Security after it is blocked and click Open Anyway.

### Windows

Download `OttoSmasher-<version>-windows-x64.zip` from [Releases](https://github.com/Axolyz/OttoSmasher/releases). Unzip it to any folder and run `OttoSmasher.exe`. The package is not signed, so when SmartScreen blocks it, click More info → Run anyway.

## FAQ

### Where is my data stored?

OttoSmasher stores its data in your workspace. On first launch, you can confirm or change its location on the welcome screen. The default is `OttoSmasher Workspace` in your system's Documents folder. You can also register the parent folder for your sources on the welcome screen.

Keep your original media and unrelated files outside the workspace so they don't interfere with database upgrades or cleanup. Generated tracks and exports go under `Library/`, and the database lives in `Data/`. Click the workspace name in the top bar to [switch, create, or copy workspaces](docs/user/how-to.md#管理工作区). Imported external files stay where they are. A workspace copy still points to the same external files.

### Will updating lose my data?

Your samples, annotations, and saved filters carry over. **The first time you upgrade to a version with pronunciation search results in tabs, your old search tabs and hits are cleared.** Run those searches again if you need the results.

When a new version needs to upgrade the database, it first makes an automatic backup in `Data/Backups/`. That backup covers only the database. I recommend quitting the app and copying the entire workspace before updating. Back up external media separately. You can keep using existing samples and annotations without rerunning all the analyses. To roll back, open the pre-upgrade copy with the old version.

If data really is missing after an upgrade, I'd suggest asking an AI agent to help you restore the automatic backup.

### Does it copy or change my source files?

No. OttoSmasher only records where sources are, and it does not delete the original files on disk.

If you remove a source record but leave the file in a source folder, OttoSmasher registers it again at the next startup or rescan. Deleted samples and annotations won’t be restored.

### Does it need an internet connection?

The app itself does not. Release builds include the models for built-in features. PyMSS Studio downloads the separation models. If you connect an agent that uses a cloud model, the lines and audio it reads may be uploaded. Whether to work that way is your decision.

### Why install PyMSS Studio separately?

Studio's graphical interface makes it easier to download, switch, and manage models.

Vocal separation is compute-intensive and sometimes needs hardware acceleration. Bundling a CUDA-enabled PyTorch runtime would push the OttoSmasher release package over 2 GB. Keeping separation in Studio keeps OttoSmasher relatively lightweight, and you can skip installing that runtime if you don't need separation.

### Can I use it without separated vocals, without subtitles, or with material that is not in Japanese?

Yes. You can still register and play sources, cut clips on the timeline, separate vocals, flatten the pitch of a whole selection, search by pitch, organize samples with tags, and export WAVs and video clips.

Many advanced features depend on clean vocals and phoneme alignment, though, so the difference can be substantial.

| Situation | What is affected |
|---|---|
| No separated vocals | Speech analysis can run on the original mix, but with background music or effects the phoneme alignment error rate rises sharply. Beat-fit, rhythm search and REAPER stretch markers are built on the alignment, so they go wrong with it. Pitch measurement is also easily disturbed by accompaniment, which affects pitch search and automatic target pitch. Agent retiming, splitting multi-speaker subtitles and voiceprint grouping need clean vocals too. Material that is already dry, such as game voices, does not need separating. |
| No subtitles | For a few lines of Japanese speech, you can select each passage and type in the dialogue yourself. This gives you basic subtitle editing right in the app. For larger batches, see [working without subtitles](docs/user/how-to.md#处理没有字幕的视频) (in Chinese). See [subtitles and translations](docs/user/en/tutorial.md#subtitles-and-reference-translations). |
| Not in Japanese | Subtitles can be imported, searched by text and shown as subtitle candidates. Speech analysis currently supports Japanese only, so pronunciation search, beat-fit, rhythm search, REAPER stretch markers and flattening only the vowels are not available. Agents cannot use the app's alignment and reading analysis either. |

## Known issues

- Some restricted agent sandboxes on Windows, such as DeepSeek Harness, block local named-pipe connections with an `Access denied` error. For LLM agents other than Codex, the current recommendation is to enable **Full Access** in the host.
- If you use audio-mcp, the first transcription downloads a model (about 1.6 GB for turbo) and needs a suitable network connection. Transcribing long recordings on the CPU can be slow. Extracting short clips first helps.
- On Windows, release Alt before dropping into File Explorer.
- When you drag a WAV into a DAW on macOS, the receiving app may read `が` as `か` followed by a combining dakuten if it uses the system’s file path conversion. The WAV filename exported by OttoSmasher keeps the composed form. What you see depends on the receiving app.
- The AI-generated instructions read like they were written in some ancient dragon tongue. I recommend asking an AI to help decipher them. I've rewritten the README and the tutorial myself, but I haven't got it in me to tackle the rest just yet.
- See the [roadmap](docs/ROADMAP.md) for the remaining issues.

## Feedback

Please [open an issue](https://github.com/Axolyz/OttoSmasher/issues) for problems and suggestions, with your system version, steps to reproduce, and the relevant logs from `Data/Logs/` in your workspace.

## Acknowledgements

This project uses [pydomino](https://github.com/DwangoMediaVillage/pydomino), [pyopenjtalk-plus](https://github.com/tsukumijima/pyopenjtalk-plus), [tsqyomi](https://huggingface.co/tsukumijima/tsqyomi-models), [FCPE](https://github.com/CNChTu/FCPE), [HiFiShifter](https://github.com/ARounder-183/HiFiShifter), PC-NSF-HiFiGAN from [OpenVPI](https://github.com/openvpi), [Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch), [PyAV](https://pyav.org/), [OpenH264](https://github.com/cisco/openh264), [mpv](https://mpv.io/), [FFmpeg](https://ffmpeg.org/), [ONNX Runtime](https://onnxruntime.ai/), [Electron](https://www.electronjs.org/), [React Aria](https://react-spectrum.adobe.com/react-aria/) and [PyMSS Studio](https://github.com/pymss-project/pymss-studio). The full list and their licenses are in [THIRD_PARTY.md](docs/THIRD_PARTY.md).

## License

OttoSmasher's own source code, scripts, and tests are available under the [MIT License](LICENSE). You can use them commercially, modify them, and redistribute them as long as you keep the copyright and permission notices. The software comes without warranty. Previously released GPL versions keep their original licenses.

- Third-party components, model weights, branding and external materials retain their own rights. See [third-party notices](docs/THIRD_PARTY.md) and the package’s `licenses/` directory.
- The bundled PC-NSF-HiFiGAN weights are CC BY-NC-SA 4.0. [OpenVPI](https://openvpi.github.io/vocoders/) permits commercial works made with the vocoder and specifies separate conditions for distributing or automatically downloading the model.

## Development

This section is for developers. Everyone else can skip it. These documents are in Chinese.

- [Running from source, testing, and packaging](docs/README.md#跨功能维护)
- [Development rules for people and AI agents](AGENTS.md)
- [System architecture](docs/architecture/overview.md)
- [Development handbook](docs/README.md)
- [Roadmap](docs/ROADMAP.md)

## Friends

- [HiFiShifter](https://github.com/ARounder-183/HiFiShifter) (Consider this my friendly nudge about stretch markers! I'll add support as soon as they land.)
- [OTTO-sample-manager](https://github.com/ywb2164/OTTO-sample-manager), an earlier sample manager that inspired parts of this project
