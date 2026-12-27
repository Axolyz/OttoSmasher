# Getting started with OttoSmasher

[简体中文](../tutorial.md) | English | [日本語](../ja/tutorial.md) · [English README](../../../README.en.md)

Here's a workflow we recommend. You'll add a subtitled anime episode, separate the vocals, and pick a line from the samples OttoSmasher creates from the subtitles. Then you'll set the tempo in BPM, hear how the line fits the beat, and drag it into your DAW or file manager.

**Just want to try clipping and exporting audio?** A single audio file is enough. You don't need subtitles, PyMSS Studio, or an agent. Drag an audio or video file onto **Sources**, open it, and [make a sample from a selection on the timeline](../how-to.md#边看边建采样) (in Chinese). Then go straight to [step 8](#8-drag-the-sample-into-your-daw) to export the original audio as a WAV.

> **Quick tip** — Select the part you want on the timeline, click **Clip**, check the **Name** and **Sample type** fields, then click **Save as new sample**. Press Ctrl+1 / ⌘1 to open the Library.

Keyboard shortcuts are listed in Windows / macOS order.

## What you'll need

- A video file containing one episode of an anime.
- Japanese subtitles in a UTF-8 SRT file. Put it next to the video and give it the same name, apart from the extension.
- Optionally, Chinese subtitles to use as a reference translation. Use a UTF-8 SRT file with the same name as the Japanese one, inside a `Translations/` folder next to the video.
- The [latest stable release of PyMSS Studio](https://github.com/pymss-project/pymss-studio/releases/latest). If you run into compatibility issues, try switching from Worker to CLI in OttoSmasher's settings.
  1. Install PyMSS Studio, then set up the inference environment inside Studio.
  2. Manually download the HyperACE v2 vocal model. Look for **`bs_roformer_voc_hyperacev2`**. It's easy to confuse it with `bs_roformer_inst_hyperacev2`, which is for instrumentals. OttoSmasher only lists models already installed on your computer. In CLI mode, Studio may download missing files during processing.

For this walkthrough, the Japanese subtitles have already been cleaned up and timed to this copy of the video. If you've just downloaded or transcribed yours, see [Preparing subtitles](../how-to.md#预处理字幕) (in Chinese) first, especially before adding a whole batch to your library.

**No subtitles at all?** You can still use OttoSmasher. If you'd rather generate subtitles first, follow steps 1 and 2 to put the video in place and register it, then see [Working with videos without subtitles](../how-to.md#处理没有字幕的视频) (in Chinese).

## Subtitles and reference translations

A reference translation is an annotation. You can read it alongside the dialogue or search by the translated text. It stays off the source timeline and can't be used to cut samples automatically or generate subtitle samples. Those workflows use the text layer, which you populate with **Import subtitles…**.

1. **You have Japanese subtitles and don't need a translation.** Import just the Japanese subtitles. You get a cleaner interface and keep all the features.
2. **You have Japanese and Chinese subtitles and want to see the translation.** Import the Japanese file with **Import subtitles…** and the Chinese file with **Reference translations…**.
3. **You only have Chinese subtitles and want to use more features.** Import them directly into the text layer with **Import subtitles…**. Skip **Reference translations…**. See [what works with different kinds of material](../../../README.en.md#can-i-use-it-without-separated-vocals-without-subtitles-or-with-material-that-is-not-in-japanese).
4. **Both languages are in one file.** Split it into two clean SRT files, one containing only the Japanese lines and one containing only the Chinese lines. Then follow the advice above.

### Finding and syncing Japanese subtitles

To try one episode, download the [YuruYuri sample subtitles](../../../subtitle-sample/YuruYuri_refined_subtitles_51.zip) and use **VCB-Studio’s release of YuruYuri**. The archive contains 39 manually timed Japanese SRT files with speaker labels. Video is separate. Extract the file for your season and episode and match its name to the video as shown in step 1.

**Find subtitles.** Check the video for a Japanese text track you can export as SRT. Otherwise, search [Jimaku](https://jimaku.cc/) by romanized or Japanese title (e.g. `YuruYuri` or `ゆるゆり`). Match the season, episode and release, such as Blu-ray.

**Rough sync for browsing.** If releases differ, shift the subtitles in Aegisub or Subtitle Edit. Adjust sections separately if an ad break or opening changes the offset. You can also give the soundtrack and subtitles to a language model that accepts audio directly and ask it to sync the lines to the dialogue and export an SRT.

**Precise timing for sampling.** First complete steps 1–5 to import the subtitles, separate the vocals and set the default vocal track. Then choose either method.

- **By hand.** Open **Check timing** in the transcript, select a line and click **Fine-tune**. Compare the original and edited clips. Keep quiet beginnings and endings without catching the next line. Select all lines for a [full listening pass](../how-to.md#精校与连续听审) (in Chinese).
- **With the built-in skill.** In **Settings → Command line & agent**, click **Copy opening message for agent**. Paste it into an agent that can run commands and listen to audio, such as Codex. Append this request, substituting your series and episode, and send both together.

  > Use the built-in `preparing-subtitles` skill for a detailed timing review of YuruYuri season 1, episode 1 in my library. Confirm you can hear a short clip first. Listen to flagged starts, endings and speaker transitions. Preview and apply fixes you’re confident about. List uncertain cases for me to review. Only edit timing in the library. Keep the text and external SRT unchanged.

## 1. Organize your files

Create a parent folder outside your workspace, with a subfolder for this series. Put the video and the matching Japanese subtitles in the series folder. If you have a Chinese translation, create a `Translations/` subfolder there and put the matching Chinese SRT file inside.

```text
otomad素材/
└── ゆるゆり/
    ├── Yuru Yuri [01].mkv
    ├── Yuru Yuri [01].srt          ← Japanese subtitles
    └── Translations/
        └── Yuru Yuri [01].srt      ← Chinese reference translation (optional)
```

## 2. Register your sources

If you're still on the welcome screen, choose `otomad素材` under **Source folder (optional)** and click **Create Workspace**. Once the scan finishes, press Ctrl+2 / ⌘2 to open **Sources**, expand **ゆるゆり**, and open the episode. Continue to step 3.

If you're already in the main window, follow these steps.

1. Open OttoSmasher and press Ctrl+, / ⌘, to open **Settings**.
2. Under **Sources**, click **Add source folder…**, choose the parent folder `otomad素材` you created in step 1, and wait for the scan to finish.
3. Press Esc to close Settings, then Ctrl+2 / ⌘2 to open **Sources**. Expand **ゆるゆり** on the left and open the episode.

OttoSmasher scans registered source folders at startup to pick up new sources and link new files to them. To bring in just the files you have on hand without registering a folder, see [Importing files directly](../how-to.md#直接导入). For naming rules, see [Folders and filenames](../reference.md#文件夹和文件名). Both guides are in Chinese.

## 3. Import subtitles

1. Click **⋯** next to the title and choose **Import subtitles…**.
2. Check the preview.
3. Click **Import**. The button shows the number of items.

You'll see each line of dialogue in the **Script** panel on the right. Click a line to jump to that point in the video.

## 4. Separate the vocals

1. Click **⋯** and choose **Separate full track…**.
2. Select `bs_roformer_voc_hyperacev2` from the model list and click **Queue separation**.
3. Wait for the job to finish. Press Ctrl+J / ⌘J to open the **Jobs** drawer and check its progress.

If the model isn't listed, check in PyMSS Studio that the download has finished. Then go back to **Settings → PyMSS Studio** in OttoSmasher and click **Detect again**.

## 5. Set the default vocal track

1. Click **⋯** and choose **Vocal / SFX and default tracks…**.
2. In the **Default vocal track** dropdown, choose the track with `vocals` in its name.
3. Click **Close**.

If you have a clean voice recording with no background sound, you can mark the **Original mix** as **Vocal** and set it as the default vocal track. If there's music or other sound behind the voice, separate the vocals first. Analyzing the mix directly often gives you incorrect phoneme boundaries and pitch readings, which can make the beat-fit result unusable.

## 6. Listen to subtitle candidates in the Library

1. Open **⋯ → Work and input settings…** for this episode. Turn on **Show subtitle candidates in the library**, check the vocal track, and click **Save**.
2. Press Ctrl+1 / ⌘1 to open the **Library**. Select a sample marked **Subtitle candidate**. Press Space to listen and Space again to stop.
3. To keep the current boundaries, click **Save as sample** or give the sample a star. If you want it to follow future subtitle edits, leave it as a candidate and continue to the next step.

To enable this for a whole season at once or switch to a different vocal track, see [Subtitle candidates](../how-to.md#让字幕自动生成采样候选) (in Chinese).

## 7. Analyze the speech and fit it to the beat

1. Click the sample to select it, then right-click it and choose **Speech analysis…**. Click **Queue analysis** to confirm.
2. Wait for the job to finish.
3. Click **BPM** in the top bar, enter `180`, and press Enter.
4. Click the sample. Press Space to hear the original and B to hear the beat-fit version.

The waveform in the details pane now shows the phonemes. The **Rhythm and beat-fit** panel shows each block of sound.

## 8. Drag the sample into your DAW

In the Library, hold Alt / ⌥ and drag the sample row into your DAW for a WAV of the original audio. Hold Alt+Shift / ⌥⇧ while dragging for a beat-fit WAV. You can also open **⋯ → Handoff** in the details pane, export a WAV, and then import it into your DAW.

If you use REAPER, you can [copy or drag the sample with editable stretch markers](../how-to.md#导出和交接) (in Chinese) and fine-tune the timing in your project.

> **Another way to drag** — Drag the sample's play button into your DAW or file manager. Use the left mouse button for the original WAV or the right mouse button for the beat-fit WAV.

## Other ways to work

This is just a suggested workflow. None of the eight steps is mandatory. Here are a few other ways to use OttoSmasher.

1. Watch the source video with the reference translation visible and pick out lines you like by hand.
2. Use the basic features with unseparated audio, [videos without subtitles](../how-to.md#处理没有字幕的视频) (in Chinese), or material in languages other than Japanese.
3. Skip video altogether and import game voice packs, sound effects, or even single notes sampled from instruments.
4. Want an agent to help prepare your material? See [Using LLM agents with the OttoSmasher harness](../../../README.en.md#using-llm-agents-with-the-ottosmasher-harness).

If you're curious about how sources, tracks, and samples fit together, see [Concepts](../concepts.md) (in Chinese).
