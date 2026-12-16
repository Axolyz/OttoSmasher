<p align="center">
  <img src="assets/brand/logo-1024.png" alt="OttoSmasher" width="160">
</p>

<h1 align="center">OttoSmasher</h1>

<p align="center">本地运行的音 MAD 素材工作站</p>

<p align="center">简体中文 | <a href="README.en.md">English</a></p>

<p align="center">
  <a href="https://github.com/Axolyz/OttoSmasher/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Axolyz/OttoSmasher?include_prereleases&label=release"></a>
  <a href="LICENSE"><img alt="License: GPL-3.0-or-later" src="https://img.shields.io/badge/license-GPL--3.0--or--later-blue"></a>
</p>

**OttoSmasher 是为音 MAD 和人力演唱准备的素材工作台。** 把番剧、游戏语音和音效包放进同一个库，按角色、台词、发音、节奏或音高找声音。点回原片听前后文，把选好的片段交给 DAW 或视频软件。

想用某个角色的声音唱一个 D4 的「か」？可以在整季对白里搜 `k a`，优先听元音能撑满 200 ms、原音接近 D4 的录音。留两个不同语气的版本，切好起音，放进 HiFiShifter 对着旋律换着听。

[第一次使用](docs/user/tutorial.md) · [整季字幕候选](docs/user/how-to.md#让字幕自动生成采样候选) · [从对白拼出一句歌](docs/user/singing.md) · [用户说明](docs/user/README.md) · [Agent 接入](#配合-llm-agent-使用)

**版本提示**　本页介绍 [**0.3.0**](https://github.com/Axolyz/OttoSmasher/releases/tag/v0.3.0)。从 0.2.2 升级前请看[备份与兼容说明](docs/user/README.md#从-022-升级)。

支持 Apple 芯片 Mac 和 Windows 10 / 11 x64。开发版主要在 macOS 验证，本轮 Windows 实机未验证。见[安装](#安装)。

<table>
  <tr>
    <td width="50%"><img src="docs/images/library-detail.webp" alt="采样库：采样列表与详情区（波形、音素、音高曲线、节奏与卡拍）"></td>
    <td width="50%"><img src="docs/images/sources.webp" alt="原素材页：画面、带说话人的台本、整集时间线（台词段、音效提示、区段标签）"></td>
  </tr>
</table>

## 工作流推荐

以一季带日语字幕的番剧为例。先让对白能搜、能听，需要留用的时候再固定某一条。

1. **登记原片，导入字幕。** 把视频和[同名字幕](docs/user/reference.md#文件夹和文件名)放在一起。登记文件夹后检查关联，再导入台本。不同片源存在大段错位时，先[预处理字幕](docs/user/how-to.md#预处理字幕)。
2. **设好人声轨。** 有背景音乐时，用 PyMSS Studio 整片分离，选分离人声为默认人声轨。游戏干声可以直接指定原混音。
3. **开启[字幕候选](docs/user/how-to.md#让字幕自动生成采样候选)。** 右键一集打开「作品与输入设置…」，或右键作品组打开「批量设置作品与输入…」。开启「把字幕创建的采样段加入采样库」并保存。台词自动出现在采样库里，无需再全选创建。0.2.2 已支持单集开启，0.3.0 新增整组开关。
4. **检查并分析。** 先听几处字幕边界。需要按日语发音或节奏找素材时，从原素材页运行「语音分析…」。只找一句台词时可以直接搜文本。
5. **取音。** 一次性使用可以直接拖出 WAV。想保留当前范围就打星或保存为采样。要反复比较同一角色的发音，可以[做一份活字声库](#活字声库与人力制作)。

没有字幕也能[框选和截取](docs/user/how-to.md#处理没有字幕的视频)。[音效包和乐器单音](docs/user/how-to.md#导入音效包和乐器单音)可以直接按音高、瞬态或音色筛选。

## 功能介绍

### 原素材与字幕候选

在台本里按文字或读音跨集找台词，切换原混音和分离人声核对上下文。开启字幕候选后，未保存的片段会随库内台词更新，和已标记 OP / ED 相交的台词会跳过。候选只记录音轨上的范围。

**想留下某个版本时**，点「保存为采样」、打星或加本地标签。之后改轴或关闭候选都不会移动这条采样。已有旧版批量采样的库，建议先试开一集，避免同一句出现两份。

<details>
<summary>查看一次为整季开启字幕候选的设置</summary>

<img src="docs/images/subtitle-candidates.webp" width="558" alt="批量设置作品与输入中开启字幕采样">

</details>

### 字幕质检与连续听审

从「原素材 → 台本 → 字幕质检」查看疑似截音、留白和重叠。用 A / D 听句首句尾，H 标记已听并继续。在「精校」中对听原句与草稿，预览后逐句或批量应用。修改只写回库内台词，外部字幕文件不动。[听审快捷键与判断示例](docs/user/how-to.md#精校与连续听审)

| 先筛选疑点 | 再对听和微调 |
|---|---|
| ![字幕质检显示检测覆盖、疑点和已听数量](docs/images/subtitle-inspection.webp) | ![精校面板显示句首尾时间和草稿操作](docs/images/subtitle-review.webp) |

图里 756 个端点都已检测，当前筛选里有 87 句待听。覆盖完整只说明已有台词都检查到了，未配字幕的声音仍需另行查漏。

### 素材加工

PyMSS 模型处理（如人声分离）、截取片段、音高拉平、回导四种加工方式，可以在处理之后的采样上再次处理，自由组合成加工链。你再也不用为了处理采样开四百个软件导出八百个文件打军体拳了。

- 保留原片时间映射的采样可以同步原画面，在采样和原片间双向导航，也可以从详情区查看加工链、打开相关采样。
- 采样可以直接拖进 DAW，也能导出原声或卡拍后的 WAV；有画面的采样还能导出对应的视频片段。
- 整片 PyMSS 处理的结果可以像原片自带的音轨一样使用。把分离出的人声设为默认人声轨，之后从台词建采样就可以用它做语音分析。一次分离，反复用，一劳永逸。
- 截取和建采样只记录声音和画面对应的区间，不会为每个采样另存一份原文件。分离、拉平和回导会存新的音频。你再也不用被一堆截下来的采样把磁盘挤爆了。
- 整集不想留了，但有几条采样舍不得删？用[「独立化」](docs/user/how-to.md#省磁盘)只存需要的无损音频和画面切片。移走原片后，这些采样还能照常试听和导出，只是不能回去看前后文了。
- 拉平可以只拉元音、也可以保留首尾只拉中间，目标音高还能手动指定音名。

| 拉平：选择范围和目标音高 | 任务抽屉：分析、分离、拉平都在后台排队 |
|---|---|
| <img src="docs/images/flatten.webp" alt="拉平台：外选区、处理范围与目标音高"> | <img src="docs/images/tasks.webp" alt="任务抽屉：后台任务列表"> |

### 标签化的采样管理

所有采样在结构化采样库集中有序管理，有同步画面的可以直接看原画面。你再也不用对着一堆莫名其妙的采样文件和中间产物焦头烂额了。

- 采样可以自动继承作品、说话人和原片区段上的标签，也能自己加本地标签、打星标。
- 提供项目标签功能，可以只看当前工程需要的采样；同一条采样也可以加入多个项目。

### 语音分析

日语台词支持音素级对齐，能看到每个辅音、元音落在哪里，也能查看音高和相对响度。这些标记可以用于发音检索、节奏检索和卡拍。边界有偏差可以手动修，原混音和从它分离的人声共用修正结果。

音素标注能独立保存在原素材时间线上。拆分或合并台词后，原标注仍可使用。也可以直接选中漏记的一声「えっ」，在「音素版本」里填写日语文本进行对齐。人和 Agent 都能查看历史、切换或停用版本。

### 发音检索

输入 `sh i` 找「し」，输入 `d a k a r a` 找连读。可逐音指定条件。采样库按采样分组，展开后选择具体发音。活字声库在角色范围内直接列出发音，便于逐个比较。

**最短时长**会筛掉太短的音。**目标时长**只改变试听顺序。下图只给 `a` 填 200 ms 和 MIDI 62，优先找少拉伸、少移调的 `ka`。稳定段够长就不因过长扣分，听的时候仍要确认有没有混进别的字。[排序和取音范围](docs/user/how-to.md#发音检索)

![逐音搜索 k a，比较有效时长、稳定段和音高](docs/images/pronunciation.webp)

### 活字声库与人力制作

按角色积累单音和过渡，一个格子可以放多条原声或拼合。选中录音行后，↑ / ↓ 切换，空格听选区，Shift + 空格听原句。拖动波形上的切入、先行发音、固定区末端和切出，按 S 保留。以后重做音素分析，收藏仍有自己的切点。

![活字声库的发音矩阵、ka 备选与波形上的四个标记](docs/images/voice-typecase.webp)

开发版还可在同一条原声上标出字头、元音、前导和收尾。[固定字头换元音](docs/user/how-to.md#用一个字的字头接另一个字的元音)，听过接缝后保存拼合，指定哪一段落拍。

在「已保留」里勾选录音，复制到 [HiFiShifter](https://github.com/ARounder-183/HiFiShifter)，按先行发音对拍。macOS 支持把同一格的多个备选一起交过去，粘贴后按 T 换着听。其他平台一次选一条。也可以将整库[导出成 UTAU 音源](docs/user/how-to.md#导出-utau-音源)，同一发音的备选依次叫 `ka`、`ka2`、`ka3`。

![勾选两个 ka 交给 HiFiShifter，可分别微调本次落拍](docs/images/hifishifter-handoff.webp)

**跟着做一遍**　[从对白拼出一句歌](docs/user/singing.md)。用三个音练习选音、切字、摆拍和画音高线。无需预先做完整声库，也无需接入 Agent。

### 智能卡拍

填个 BPM，就能把台词里元音或拨音的起音对到拍点上试听或导出。算法会尽量保住素材原有的节奏。卡拍后的 WAV 可以直接拖进 DAW；如果用 REAPER，还能复制带可编辑拉伸标记的采样。

### 节奏检索

只想找一个拖得够长、音高又稳的「あ」做 Lead？可以只画一个音块，指定首元音、原声时值下限和音高波动上限。

在格子上把所需的语音节奏画出来，让软件去库里找哪句话念起来能对上。每个音块还能进一步指定辅音、元音、音高和响度等。

| 画音块并设置条件 | 查看命中的位置与匹配度 |
|---|---|
| <img src="docs/images/rhythm-search.webp" alt="节奏检索：画音块并设置条件"> | <img src="docs/images/search-results.webp" alt="检索结果与详情区"> |

### 音高检索

去采样库甚至整条音轨里按音高搜索命中的片段，还可以忽略八度，原音系特攻。

### 回导

软件内部不支持的声音处理，在外部做完可以把声音回导到原位置，原来的画面和区段标签还能接着用。

### 训练语料导出

在「工具」里按人物、标签或采样范围[挑选训练片段](docs/user/how-to.md#训练语料)。试听、排除不合适的录音，核对转写后预览导出。可导出 WAV、WAV 配文字、GPT-SoVITS 或 so-vits-svc 数据。导出不要求先做音素对齐。

## 配合 LLM Agent 使用

日常操作可以在界面独立完成。也可以让 Codex、Claude Code 等通过 `otto` 调用同一套检索、分析和编辑命令，在界面接着试听和修改。支持撤销的修改可逐条或按会话撤回。

字幕整理有可编辑的 Skill。能直接接收音频的 Agent 可以听原声，其他会话可以先做测量筛选、列出待听片段，按需使用 audio-mcp。选音偏好、唱法和编排由你决定。[接入方式与工作区选择](docs/user/agents.md)

### 开场白

把下面的话发给 agent，后面接上 prompt 即可：

```
请用命令行 otto 操作我电脑上的 OttoSmasher：先运行 otto status 和 otto guide，应用没开就运行 otto open。
任务：……
```

了解更多接入方式，见[让 agent 操作 OttoSmasher](docs/user/agents.md)。

### 任务示例

第一次可以从一个能立即试听的任务开始。

> 在綾乃的日语对白里找 `k a`，元音目标 200 ms、D4。优先用现有采样和字幕候选。给我三个不同语气的备选，附原句位置和试听片段。先不要改收藏，注明哪些实际听过。

同样的目标也可以直接在[发音检索](#发音检索)里填写。

一些已验证过效果较好的使用例：

- 找一些あかり说的中二台词建立采样并打上标签，最好是有实际意义的短句
- 找一些やす子的 C4 左右的稳定长嘶吼音，要注意对嘶吼音我们的默认音高检测常常是失效的，你要看频谱逐个判断
- 对照一下 midi 文件，在 14 小节把上面的嘶吼音音高大致对到这个小节的和弦音上，注意不要使用自带的拉平，那样会损失嘶吼的质感，你可以使用 rubber band 或者直接重采样整体升降调
- 用 `preparing-subtitles` 整理【字幕路径】，对照【目标片源】校轴、标注说话人。把拿不准的地方单独列出来。
- 这是 midi 文件，结合 midi 的乐器特点给各个轨道找一些采样候选，你要用频谱分析音色 (调用内置的 picking-instruments skill, 单次效果略抽卡但是多抽几次就行了)
- 给我找若干个鼓采样候选，尽量找低频下潜足的，必要时可以采用一些轻度处理手段，例如音量包络，降调或者一堆打击音叠一起，你要尽量找真实采样(也就是非画外音非 bgm 的，动画里发出的真实声音)，必要时可以用对应的画面辅助核对 (ps. 其实理论上 pymss 里 bandit 三轨分离的 effect 轨道就是用来干这个的, 但是那玩意效果有点垃圾, 分出来的还会缺频, 不过可以当个减少筛选范围的辅助信息)
- 登记这些片源，检查字幕关联、导入台词，设好默认人声轨后开启字幕候选。已批量建过的集先跳过。
- 看一眼  Reaper/Hifishifter 工程文件，导出用到的全部采样对应的视频文件，并给出一个时间映射表，方便后续的视频制作

直接要求 Agent 按整首 MIDI 从采样库编排说唱，实测效果很不稳定。可以先指定一小段旋律，比较几组不同的选音，再决定怎么继续。

### 接入环境

先确认 `otto status` 指向目标工作区。多个工作区并行时，为每条命令指定 `--workspace`。宿主需要能运行本机命令并连接应用。生成试听文件和实际听过音频是两件事，可以让 Agent 分开汇报。

## 系统要求

| 系统   | macOS 15 或更新（Apple 芯片）；Windows 10 / 11 x64（支持 DirectML 显卡加速，没有独显时使用 CPU）                                                                                                                                                                                    |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 磁盘   | 应用约 1.2 GB（含模型）；40 集动画建立全量采样的情况下各类数据和文件占用约 4GB (不含原素材)                                                                                                                                                                                                      |
| 语言   | 界面支持简体中文和英文；语音分析目前只支持日语                                                                                                                                                                                                                                     |
| 人声分离 | 需要另装 PyMSS Studio，**已验证可用的 PyMSS Studio 版本：[v0.1.0](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.0) 和 [v0.1.1](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.1)。其他版本不保证可用。** 安装和模型选择见[分离人声](docs/user/how-to.md#分离人声)。 |

## 安装

### macOS

1. 从[发布页](https://github.com/Axolyz/OttoSmasher/releases)下载 `OttoSmasher-<版本>-macos-arm64.zip`，并核对发布说明中的 SHA-256：
   ```
   shasum -a 256 OttoSmasher-*.zip
   ```
2. 解压后把 `OttoSmasher.app` 拖入“应用程序”。
3. 第一次打开前，在终端运行：
   ```
   xattr -dr com.apple.quarantine /Applications/OttoSmasher.app
   ```
   应用没有经过 Apple 公证，不运行这条命令会被 macOS 拦下。每次下载新版本后都需要重新运行。也可以在被拦下后，到“系统设置 → 隐私与安全性”点击“仍要打开”。

### Windows

1. 从[发布页](https://github.com/Axolyz/OttoSmasher/releases)下载 `OttoSmasher-<版本>-windows-x64.zip`，用 `Get-FileHash OttoSmasher-*.zip` 核对 SHA-256。
2. 解压到任意文件夹，运行 `OttoSmasher.exe`。安装包没有签名，SmartScreen 拦下时点击“更多信息 → 仍要运行”。

## 常见问题

### 数据存放在哪里？

数据库在工作区的 `Data/`，生成的音轨和导出在 `Library/`。首次启动默认使用“Documents”下的 `OttoSmasher Workspace`。点击顶栏的工作区名称可[切换、新建或复制工作区](docs/user/how-to.md#管理工作区)。普通导入的外部素材仍在原位置。

### 更新会丢失数据吗？

应用升级数据库前会自动备份到 `Data/Backups/`。自动备份只含数据库。建议先退出应用并复制整个工作区，外部媒体单独保管。回退旧版请用升级前的副本。[从 0.2.2 升级](docs/user/README.md#从-022-升级)

### 会复制或修改我的原素材吗？

不会。OttoSmasher 只记录原素材的位置，也不会删除磁盘上的原始文件。

### 需要联网吗？

应用本身不需要。发布版自带内置功能所需的模型；人声分离的模型由 PyMSS Studio 下载。不过如果让使用云端模型的 agent 接入本应用，它读到的台词和音频可能会被上传，是否这样使用由你决定。

### 为什么要另外安装 PyMSS Studio？

Studio 自带图形界面，下载、切换和管理模型更方便。你可以按素材选模型、按硬件选推理环境，不用等 OttoSmasher 发新版。

人声分离计算量大，有时需要硬件加速。如果把支持 CUDA 的 PyTorch 运行环境一起打包，会让 OttoSmasher 的发布包超过 2 GB。把分离交给 Studio，可以让 OttoSmasher 保持相对轻量；而且如果不做分离就不用安装这套环境。

### 不分离人声、没有字幕或者素材不是日语，能用吗？

能用，基础功能都不受影响：登记和播放、在时间线上截取、人声分离、整段拉平、音高检索、标签整理，以及导出 WAV 和视频片段。

但很多高级功能依赖干净的人声和音素对齐，受到的影响可能很大：

| 情况     | 受影响的功能                                                                                                                                                               |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 没有分离人声 | 语音分析可以直接跑在原混音上，但有背景音乐或音效时，音素对齐的错误率会大幅上升，结果基本不能用。卡拍、节奏检索和 REAPER 的拉伸标记都建立在对齐结果上，会跟着出错。音高测量也容易被伴奏干扰，进而影响音高检索和自动定音。agent 的对轴、拆分多人字幕和声纹分组同样需要干净的人声。原本就是干声的素材（如游戏语音）不用分离。 |
| 没有字幕   | 少量日语发声可以在选区里直接标注。生成字幕候选、搜索台词和按台词说话人筛选仍需要台词段。可以手动输入台词，或自行用语音识别工具转写并导入 SRT。见[处理没有字幕的视频](docs/user/how-to.md#处理没有字幕的视频)。 |
| 不是日语   | 字幕可以导入，也可以按文字搜索和开启字幕候选。语音分析目前只支持日语，所以依赖该分析的发音检索、卡拍、节奏检索、REAPER 的拉伸标记和只拉平元音同样用不了。agent 也用不了应用的对齐和读音分析能力。                                                                         |

## 已知问题

- Windows 下部分 agent（如 DeepSeek Harness）的受限沙箱会拦住本地命名管道连接，提示 Access denied。使用 Codex 以外的 LLM agent 时，目前建议在宿主中开启 **Full Access**。
- audio-mcp 首次转写需要下载模型（turbo 约 1.6 GB），需有合适的网络环境。CPU 转写长音频较慢，可以先提取短片段再分析。
- Windows 下 Alt 拖到资源管理器需先松开 Alt 再放。
- 在 macOS 上把 WAV 拖进 DAW 时，接收软件通过系统接口读取路径后，可能会把 `が` 读成 `か` 加一个组合浊点。OttoSmasher 导出的 WAV 文件名保留合成写法，实际表现取决于接收软件。
- 更具体的未结事项见[路线图](docs/ROADMAP.md)。

## 问题反馈

问题和建议请[提交 issue](https://github.com/Axolyz/OttoSmasher/issues)，并附上系统版本、复现步骤和工作区 `Data/Logs/` 下的相关日志。

## 致谢

本项目使用了 [pydomino](https://github.com/DwangoMediaVillage/pydomino)、[pyopenjtalk-plus](https://github.com/tsukumijima/pyopenjtalk-plus)、[tsqyomi](https://huggingface.co/tsukumijima/tsqyomi-models)、[FCPE](https://github.com/CNChTu/FCPE)、[HiFiShifter](https://github.com/ARounder-183/HiFiShifter)、[OpenVPI](https://github.com/openvpi) 的 PC-NSF-HiFiGAN、[Rubber Band](https://breakfastquay.com/rubberband/)、[mpv](https://mpv.io/)、[FFmpeg](https://ffmpeg.org/)、[ONNX Runtime](https://onnxruntime.ai/)、[Electron](https://www.electronjs.org/)、[React Aria](https://react-spectrum.adobe.com/react-aria/) 和 [PyMSS Studio](https://github.com/pymss-project/pymss-studio)。完整清单和各自的许可见 [THIRD_PARTY.md](docs/THIRD_PARTY.md)。

## 许可

OttoSmasher 基于 [GPL-3.0-or-later](LICENSE) 发布，可以自由使用、修改和再分发；再分发时需要同样以 GPL 发布并提供源码。本程序不提供任何担保。

- 随包的第三方组件各有许可，相关文件在发布包的 `licenses/` 中。
- 模型权重是单独的组件。对齐、读音预测、音高模型为 MIT；拉平声码器 PC-NSF-HiFiGAN 是 CC BY-NC-SA 4.0，只能用于非商业用途，商业再分发前请删除 `Contents/Resources/models/flatten/`。

## 参与开发

该部分内容为开发者提供，普通用户可以跳过。

- 从源码运行、测试、打包：[DEVELOPMENT.md](docs/DEVELOPMENT.md)
- 开发约定（人和 AI 代理通用）：[AGENTS.md](AGENTS.md)
- 系统结构：[ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 现行决定：[DECISIONS.md](docs/DECISIONS.md)
- 计划：[ROADMAP.md](docs/ROADMAP.md)

## 友情链接

- [HiFiShifter](https://github.com/ARounder-183/HiFiShifter)（我要在这里催更一下拉伸标记功能，将在更新后第一时间适配）
- [HachiShifter](https://github.com/openhachimi/HachiShifter)（人力 VOCALOID 编辑器）

