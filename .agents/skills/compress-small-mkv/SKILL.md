---
name: compress-small-mkv
description: 用 FFmpeg 将完整 MKV 压成小体积 MKV，包括 SVT-AV1 视频、Opus 音轨、已有流的复制、体积预估和成品验收。适用于单集和批量压制动画或其他片源。
---

# 小体积 MKV 压制

先用 `ffprobe -v error -show_format -show_streams -show_chapters -of json INPUT` 查实际视频、音轨、字幕、附件、帧率、色彩和时长。按用途选择压缩方式，输出另一个 MKV。为批量压制分别记录每个输入、输出、参数和实测节省空间。输入已经很小或重压后体积反增时，报告这类结果再决定取舍。

## 视频

- 普通 1080p SDR 逐行 4:2:0 动画使用 `libsvtav1`、`yuv420p10le`、`preset 5`、`CRF 30` 和 `tune=0`。画面常要放大、裁切或特别在意暗部渐变时，从 CRF 26–28 起步。CRF 决定质量取舍，体积以实测为准。
- 保持原分辨率和帧时间。约 5 秒的关键帧间隔是取材的起点，例如 23.976 或 24 fps 用 120 帧，25 fps 用 125 帧。普通动画先关合成颗粒，按片源决定是否使用画面预处理。HDR、隔行、多主视频轨和特殊色度格式需根据探测结果单独配置。
- 兼容性优先时可用 `libx265 -preset medium -crf 21`，按实际体积和观感调整，省略 SVT-AV1 专用参数。只有音频需要压缩时，直接复制视频。

## 音频

- 双声道 FLAC / PCM 默认用 `libopus`、160 kbps VBR、`application=audio`、20 ms。更侧重音乐、音效或希望接近 ktnbytes 时选 192 kbps，观看优先可试 128 kbps。24 分钟约为 27、33、22 MiB。保留声道布局，按轨指定编码。
- 已有 AAC、Opus 或 MP3 默认直拷，避免再次有损编码。多声道轨先直拷，只有明确要求压缩时才按原声道布局配置。需要保留原音质时直拷 FLAC 或 PCM。

## 单集示例

适用于第一个视频轨为主画面、23.976 fps 的普通 SDR MKV，且第一个音轨是双声道 FLAC / PCM。多音轨时，对每个需要压缩的音轨按探测结果添加对应序号的参数。无音轨或第一条音轨适合直拷时，省略示例中的音频编码参数。

```bash
ffmpeg -n -copyts -i "input.mkv" \
  -map 0 -map_metadata 0 -map_chapters 0 \
  -c copy -c:v:0 libsvtav1 -pix_fmt:v:0 yuv420p10le \
  -preset 5 -crf 30 -svtav1-params "tune=0:film-grain=0" \
  -g:v:0 120 -fps_mode:v:0 passthrough -enc_time_base:v:0 demux \
  -c:a:0 libopus -b:a:0 160k -vbr:a:0 on \
  -application:a:0 audio -frame_duration:a:0 20 \
  -avoid_negative_ts disabled "output.av1.mkv"
```

## 成品验收

核对输出流的数量、顺序、语言、默认轨标记、章节和附件。用 `ffprobe` 查原片和成品的音频起止、视频帧数和逐帧显示时间。有异常时检查帧时间、容器时间基和 Opus 起始延迟。需要验证直拷等价性时，比较解码后的 PCM 哈希、样本数、声道和时间轴。在暗部、细线和动作场景检查新画面的表现，试听对白、音乐和音效。
