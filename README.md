<p align="center">
  <img src="assets/brand/logo-1024.png" alt="OttoSmasher" width="160">
</p>

<h1 align="center">OttoSmasher</h1>

<p align="center">本地运行的音 MAD 素材工作站</p>

<p align="center">简体中文 | <a href="README.en.md">English</a> | <a href="README.ja.md">日本語</a></p>

<p align="center">
  <a href="https://github.com/Axolyz/OttoSmasher/releases"><img alt="Release" src="https://img.shields.io/github/v/release/Axolyz/OttoSmasher?include_prereleases&label=release"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
</p>

OttoSmasher 是一个音 MAD 素材工作站。它可以从各种番剧、视频、游戏语音和音效包中统一管理台词、采样和音效，一站式完成截取、人声分离、拉平和卡拍（卡节奏），并支持用节奏、音高等各种方式检索整个素材库，最后把结果对接给 DAW 或视频软件。Claude Code、Codex 等 coding agent 可以通过 CLI 接入。

OttoSmasher 尊重创作者的意图，有意不规定创作方法与创作流程，只提供服务于上游素材处理与管理的通用能力。它负责让素材处理和素材管理少一些重复劳动，编排与制作仍然由你（和你的 AGENT）决定。

**当前项目仍处于早期版本，可能存在 BUG 或不稳定的问题。开发者主要在 macOS 上使用；Windows 仍可能有少量 bug。**

下载：[发布页](https://github.com/Axolyz/OttoSmasher/releases)（macOS Apple 芯片、Windows 10 / 11 x64）。安装步骤见[安装](#安装)。

<table>
  <tr>
    <td width="50%"><img src="docs/images/library-detail.webp" alt="采样库：采样列表与详情区（波形、音素、音高曲线、节奏与卡拍）"></td>
    <td width="50%"><img src="docs/images/sources.webp" alt="原素材页：画面、带说话人的台本、整集时间线（台词段、音效提示、区段标签）"></td>
  </tr>
</table>

## 开始使用 OttoSmasher

初次使用请务必阅读[入门教程](docs/user/tutorial.md)，教程中包含了对动画、人声视频这类语音素材的推荐工作流。完整说明见[用户说明](docs/user/README.md)。

## 功能介绍

### 播放即拖出

带有 ⠿ 标识的且带有播放功能的按钮都支持将其播放内容作为 WAV 文件直接左键拖出，所听即所得。底部播放条保留最近一次成功试听，拖出当时的声音版本。音频和视频拖出缓存可以分别手动清理。角色声库的声音矩阵如果格子的右下角带点（意味着存在已选定的收藏项），也可以直接拖出。

![播放即拖出](docs/images/playback-drag.png)

视频也可以直接拖出。用左键拖动采样列表里的缩略图或详情区的画面，就能拿到原速视频。语音和未分类采样还可以用右键拖出和卡拍后的声音同步的视频，列表用默认卡拍方案，详情区用当前方案。视频默认带声音。如果提前松手，等视频生成后从底栏再拖一次就行。

### 原片阅览

导入字幕后即可借助字幕在原片上快速阅览、搜索和导航。对全片进行人声分离之后，可以切换到人声轨或去人声轨等模型输出的音轨进行阅览。

![原片阅览](docs/images/source-navigation.png)

对应时间的采样会出现在原片播放轴下方的车道内，点击即可跳转到对应采样。
可直接从任何音轨选区建采样，采样名默认用台词预填。


### 标签化的采样管理库

所有采样在结构化采样库集中有序管理。你再也不用对着一堆名字莫名其妙的音频文件和中间产物焦头烂额了。
- 采样可以自动继承作品、说话人和原片区段上的标签，也能自己加本地标签、打星标。
- 提供项目标签功能，可以只看当前工程需要的采样；同一条采样也可以加入多个项目。
- 绝大部分采样本质上只会记录一个时间区间，然后从原片的视频轨和音轨做时间映射，不会创造新的文件，只会在必要时（如后面提到的分离、拉平和回导）另存可行的最小音频或者视频。你再也不用被一堆截下来的采样把磁盘挤爆了。
- 主采样库 [WAV 交接](docs/user/how-to.md#导出和交接)把内容放在文件名开头，文件内保留来源和时间映射。改名后仍可用原 WAV 反查。正式导出每次选目录，遇到同名文件可以跳过、编号或替换。
- 临时候选、反查和[检索结果](docs/user/how-to.md#检索)可以各自按文字和标签筛选。打开检索面板换条件查找，仍会搜索原来的范围。补完分析后，点「按原条件重搜」可以另开一页对照。
- [Agent 推荐的候选](docs/user/how-to.md#让-agent-接手当前画面)和[反向搜索采样（Beta）](docs/user/how-to.md#反向搜索采样)的结果每组各开一个标签页，方便来回对照。重启后会恢复未关闭的页签。反查 REAPER 和 HiFiShifter 工程时可点命中恢复选区、拖出片段或按一次引用的时长导出视频。
- 有画面的采样可以直接导出对应的视频片段。
- 整集不想留了，但有几条采样舍不得删？用[「独立化」](docs/user/how-to.md#省磁盘)只存需要的音频和画面切片。移走原片后，这些采样还能照常试听和导出，只是不能回去看前后文了。
- 整集的文件太大了，硬盘空间吃紧，但上面已经有采样了？使用 ffmpeg 等工具编码为低码率版本后再「替换原素材文件」，即可完美迁移全部采样。

![采样管理库](docs/images/sample-library.png)

### 参考译文字幕

有单独的翻译字幕时，把同名 SRT 或 ASS 放进原素材旁的 `Translations/` 文件夹，在原素材上右键导入[参考译文](docs/user/how-to.md#参考译文)。翻译字幕仅起标记意义的作用，不承担文本层职责（比如不能用来自动切采样，也不能显示在原片时间轴上，更不能生成字幕采样）。更多详见[关于字幕和译文](docs/user/tutorial.md#关于字幕和译文)。

### 字幕采样

导入字幕层后在原片「作品与输入设置…」开启「把字幕创建的采样段加入采样库」，即可自动对每条字幕生成一个“字幕采样”并直接加入采样库。字幕采样的定位是为了**将字幕段投影进采样库**而生的临时采样。

如果对某条字幕采样做了任何持久化操作（如打星标、评分、加自定义标签、加入项目、手调边界、改名等），它将**自动“转正”为一条真正的独立采样**。关闭「把字幕创建的采样段加入采样库」后，涉及到的未转正的字幕采样都会直接消失。

![字幕采样](docs/images/subtitle-samples.png)

### 素材加工

PyMSS 模型处理（如人声分离）、截取片段、音高拉平、回导四种加工方式，可以在处理之后的采样上再次处理，自由组合成加工链。你再也不用为了处理采样开四百个软件导出八百个文件打军体拳了。

- 绝大部分的处理会保留原片时间映射，处理后的采样一样可以同步原画面，在采样和原片间双向导航，也可以从详情区查看加工链、打开相关采样。
- 整片 PyMSS 处理的结果可以像原片自带的音轨一样使用。把分离出的人声设为默认人声轨，之后从台词建采样就可以用它做语音分析。一次分离，反复用，一劳永逸。（须知：目前默认分离后使用 mp3 格式的可变码率最高档编码，这很适合人声分离轨常有长时间静默的情况，和 wav 格式几乎不存在任何人类可感知的差异，但毕竟不是无损的。）
- 拉平可以只拉元音、也可以保留首尾只拉中间，目标音高还能手动指定音名。
- 回导操作的定位是让一些软件内部不支持的声音处理（如效果器处理等）可以在外部做完把声音回导到原位置，这样原来的画面映射和区段标签之类的还能接着用。这会作为一个新的局部音轨导入。

![素材加工](docs/images/sample-processing.png)

<img src="docs/images/flatten.webp" alt="拉平台：外选区、处理范围与目标音高">

### 语音分析

在播放区可以查看音高和响度曲线，日语台词支持音素级对齐，使用 pydomino 模型处理生成音素级时间戳。这些标记可以用于发音检索、节奏检索和卡拍，以及被 Agent 获取。

![语音分析](docs/images/speech-analysis.png)

### 发音检索

想找一个拖得够长、音高又稳的「あ」做 Lead 采样？搜 `a`，在「逐音条件」里把最短时长填成 300 ms，最大波动填成 50 音分，再选「稳定段优先」。如果不限元音，把 `a` 换成通配符 `V` 就能一起搜五个元音。

想找个拖得长一点的「し」？搜 `sh i`，再给 `i` 设个最短时长就行。也可以搜一整串，比如「だから」（`d a k a r a`），给每个音单独加条件，按想要的[时长和音高](docs/user/how-to.md#发音检索)把合适的排在前面。

### 活字声库

在[发音矩阵](docs/user/how-to.md#活字声库)里选中 `ka`，可以按音高、时长等条件筛选候选，收藏质量高的音，矩阵会记住每格最新选中的收藏录音，直接拖矩阵的那一格相当于拖出这条录音。「角色菜单」里可以一键补搜未搜的格子。

![活字声库](docs/images/voice-matrix.png)

### 智能卡拍

填写 BPM 后，把台词里元音或拨音的起音对到拍点上进行试听或直接拖出。算法会尽量保住素材原有的节奏。

![智能卡拍](docs/images/beat-fit.png)

### 节奏检索

在格子上把所需的语音节奏画出来，让软件去库里找哪句话念起来能对上给定的节奏。每个音块还能进一步指定辅音、元音、音高和响度等。

![节奏检索条件](docs/images/rhythm-query.png)

![节奏检索结果](docs/images/rhythm-matches.png)

### 音高检索(Beta)

去采样库甚至整条音轨里按音高搜索命中的片段，还可以忽略八度。原音系特攻。

### 训练语料导出

在采样库按人物、标签筛选并勾选采样，可以[导出训练语料](docs/user/how-to.md#训练语料)，暂时支持 WAV、WAV 配文字、GPT-SoVITS 和 so-vits-svc四种。

### 字幕质检与连续听审

[字幕质检](docs/user/how-to.md#精校与连续听审)是一个给粗轴字幕辅助修正时轴的功能，会把疑似截音、留白和重叠的可疑字幕自动挑出来由你（或你的 AGENT）审阅。改动只写进库里，原字幕文件不动。

### Agent 联动和 Harness

这个项目非常适合作为大模型 Agent 辅助制作音 MAD 的素材库和工具库基座。采用 human-in-the-loop 的设计思路，通过 CLI + skill 的 Harness，开放了几乎全部能力和数据接口让 agent 调用。可以大致理解为接入的 LLM 能调用所有你能看到的数据，能执行你在这个软件里能执行的所有操作（高危不可逆的默认需授权），而且都能写脚本批量实施。

可以直接跟 Codex、Claude Code 等说要求，让它们找台词、做分析或处理采样。结果会同步到界面，方便你随时试听和接手。支持撤销的修改可以逐条或按会话撤回；不可逆的危险操作默认需要你批准才执行。

- 打开「设置 → 命令行与 agent」或运行 `otto status`、`otto guide skills` 时，应用会同步当前工作区 `Agent/skills/` 下的内置 skill，[保留你改过的文件](docs/user/agents.md#修改-skill-和约定)。现在只预载字幕预处理（含对轴和说话人标记）和片头片尾查找。选音、挑台词可以直接告诉 agent 你的要求。我们不计划提供类似“生成ytpmv”这类 skill，虽然现在软件的能力开放已经完全足够，且 6.3a 显然已经能在良好的 harness 下完全自主地制作出非常好的ytpmv，但这类 skill 不可避免地会将开发者的审美和创作习惯固化为所有人的默认模板。

OttoSmasher 会尽可能开放自身的能力，至于如何利用这些能力进行创作，交给你和你的 agent 决定。

## 配合 LLM agent 使用

系统方面，MacOS 是最为推荐的用于 Agent 接入的操作系统，但 Windows 也可用。需要注意的是 Windows 下很多 Agent 工具为了运行 `otto` 命令只能开 Full Access 模式，不然会撞沙箱。

原生多模态模型（如 6.3a、gemini 系、minimax h3）是最为推荐的接入模型。虽然这个项目的 skill 已经会给原生无听觉模态的模型一定的音频分析能力了，但是如果用 ds 这种指令遵循不太好还没原生多模态的模型会有点吃力，做好和大肥鱼扯皮的准备吧。

### 开场白

把下面的话发给 agent，后面接上 prompt 即可：

```
请用命令行 otto 操作我电脑上的 OttoSmasher：先运行 otto status 和 otto guide，应用没开就运行 otto open。
任务：……
```

了解更多接入方式，见[让 agent 操作 OttoSmasher](docs/user/agents.md)。

## 系统要求

| 系统   | macOS 15 或更新（Apple 芯片）；Windows 10 / 11 x64（支持 DirectML 显卡加速，没有独显时使用 CPU）                                                                                                                                                                                                                                 |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 磁盘   | 应用约 1.2 GB（含模型）；40 集动画建立全量采样的情况下各类数据和文件占用约 1GB（不含原素材）                                                                                                                                                                                                                                                    |
| 语言   | 界面支持简体中文、英文和日语（日语自 0.4.4 起提供）。语音分析目前只支持日语。见[中日术语对照表](docs/japanese-terminology.md)。                                                                                                                                                                                                                             |
| 人声分离 | 可以先装 [PyMSS Studio 最新稳定版](https://github.com/pymss-project/pymss-studio/releases/latest)。遇到兼容问题，请先在设置 → PyMSS Studio 切换 Worker / CLI（Studio v0.1.6 带 CLI）。也可以用 Worker 模式回退到已验证的 [v0.1.1](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.1) 试试。安装和模型选择见[分离人声](docs/user/how-to.md#分离人声)。 |

## 安装

### macOS

1. 从[发布页](https://github.com/Axolyz/OttoSmasher/releases)下载 `OttoSmasher-<版本>-macos-arm64.zip`，解压后把 `OttoSmasher.app` 拖入“应用程序”。
2. 第一次打开前，在终端运行：
   ```
   xattr -dr com.apple.quarantine /Applications/OttoSmasher.app
   ```
   应用没有经过 Apple 公证，不运行这条命令会被 macOS 拦下。每次下载新版本后都需要重新运行。也可以在被拦下后，到“系统设置 → 隐私与安全性”点击“仍要打开”。

### Windows

从[发布页](https://github.com/Axolyz/OttoSmasher/releases)下载 `OttoSmasher-<版本>-windows-x64.zip`，解压到任意文件夹，运行 `OttoSmasher.exe`。安装包没有签名，SmartScreen 拦下时点击“更多信息 → 仍要运行”。

## 常见问题

### 数据存放在哪里？

都在工作区中，首次启动时可在欢迎页确认或更改位置，默认是系统文档目录下的 `OttoSmasher Workspace`。欢迎页也可以登记原素材总文件夹。请把原素材和其他文件放在工作区外，以免影响数据库升级和数据整理。生成的音轨和导出文件在其中的 `Library/`。数据库在 `Data/`。点击顶栏的工作区名称可[切换、新建或复制工作区](docs/user/how-to.md#管理工作区)。普通导入的外部素材仍在原位置。

### 更新会丢失数据吗？

采样、标注和保存的筛选器会保留。**首次升级到支持发音检索结果标签页的版本时，旧检索标签页和命中记录会清空**，需要时重新检索。新版本需要升级数据库时，会先自动备份到 `Data/Backups/`。自动备份只含数据库。建议先退出应用并复制整个工作区，外部媒体单独保管。回退旧版请用升级前的副本。
如果发现升级之后真丢了，让 ai agent 恢复自动备份是比较好的选择。

### 会复制或修改我的原素材吗？

不会。OttoSmasher 只记录原素材的位置，也不会删除磁盘上的原始文件。

### 需要联网吗？

应用本身不需要。发布版自带内置功能所需的模型；人声分离的模型由 PyMSS Studio 下载。不过如果让使用云端模型的 agent 接入本应用，它读到的台词和音频可能会被上传，是否这样使用由你决定。

### 为什么要另外安装 PyMSS Studio？

Studio 自带图形界面，下载、切换和管理模型更方便。

人声分离计算量大，有时需要硬件加速。如果把支持 CUDA 的 PyTorch 运行环境一起打包，会让 OttoSmasher 的发布包超过 2 GB。把分离交给 Studio，可以让 OttoSmasher 保持相对轻量；而且如果不做分离就不用安装这套环境。

### 不分离人声、没有字幕或者素材不是日语，能用吗？

能用，基础功能都不受影响：登记和播放、在时间线上截取、人声分离、整段拉平、音高检索、标签整理，以及导出 WAV 和视频片段。

但很多高级功能依赖干净的人声和音素对齐，受到的影响可能很大：

| 情况     | 受影响的功能                                                                                                                                                       |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 没有分离人声 | 语音分析可以直接跑在原混音上，但有背景音乐或音效时，音素对齐的错误率会大幅上升。卡拍、节奏检索和 REAPER 的拉伸标记都建立在对齐结果上，会跟着出错。音高测量也容易被伴奏干扰，进而影响音高检索和自动定音。agent 的对轴、拆分多人字幕和声纹分组同样需要干净的人声。原本就是干声的素材（如游戏语音）不用分离。 |
| 没有字幕   | 少量日语发声可以在选区里直接标注，相当于软件本身提供了一定的字幕编辑功能。如果想大量处理，见[处理没有字幕的视频](docs/user/how-to.md#处理没有字幕的视频)。更多详见[关于字幕和译文](docs/user/tutorial.md#关于字幕和译文)。                     |
| 不是日语   | 字幕可以导入，也可以按文字搜索和开启字幕候选。但语音分析目前只支持日语，所以依赖该分析的发音检索、卡拍、节奏检索、REAPER 的拉伸标记和只拉平元音同样用不了。agent 也用不了应用的对齐和读音分析能力。                                                     |

## 已知问题

- Windows 下部分 agent（如 DeepSeek Harness）的受限沙箱会拦住本地命名管道连接，提示 Access denied。使用 Codex 以外的 LLM agent 时，目前建议在宿主中开启 **Full Access**。
- Windows 下 Alt 拖到资源管理器需先松开 Alt 再放。
- 在 macOS 上把 WAV 拖进 DAW 时，接收软件通过系统接口读取路径后，可能会把 `が` 读成 `か` 加一个组合浊点。OttoSmasher 导出的 WAV 文件名保留合成写法，实际表现取决于接收软件。
- 操作说明是龙语 AIGC，建议使用 AI 辅助阅读，我已经重写了 readme 和入门教程，其他的我暂时改不动了。
- 更具体的未结事项见[路线图](docs/ROADMAP.md)。

## 问题反馈

问题和建议请[提交 issue](https://github.com/Axolyz/OttoSmasher/issues)，并附上系统版本、复现步骤和工作区 `Data/Logs/` 下的相关日志。

## 致谢

本项目使用了 [pydomino](https://github.com/DwangoMediaVillage/pydomino)、[pyopenjtalk-plus](https://github.com/tsukumijima/pyopenjtalk-plus)、[tsqyomi](https://huggingface.co/tsukumijima/tsqyomi-models)、[FCPE](https://github.com/CNChTu/FCPE)、[HiFiShifter](https://github.com/ARounder-183/HiFiShifter)、[OpenVPI](https://github.com/openvpi) 的 PC-NSF-HiFiGAN、[Signalsmith Stretch](https://github.com/Signalsmith-Audio/signalsmith-stretch)、[PyAV](https://pyav.org/)、[OpenH264](https://github.com/cisco/openh264)、[mpv](https://mpv.io/)、[FFmpeg](https://ffmpeg.org/)、[ONNX Runtime](https://onnxruntime.ai/)、[Electron](https://www.electronjs.org/)、[React Aria](https://react-spectrum.adobe.com/react-aria/) 和 [PyMSS Studio](https://github.com/pymss-project/pymss-studio)。完整清单和各自的许可见 [THIRD_PARTY.md](docs/THIRD_PARTY.md)。

## 许可

OttoSmasher 自有程序源码、脚本和测试采用 [MIT 许可](LICENSE)，可以商用、修改和再分发，保留版权及许可声明即可。本程序不提供担保。已发布的 GPL 版本保留原有许可。

- 第三方组件、模型权重、品牌和外来资料保留各自权利。详见[第三方声明](docs/THIRD_PARTY.md)和发布包内的 `licenses/`。
- 随包的 PC-NSF-HiFiGAN 权重采用 CC BY-NC-SA 4.0。[OpenVPI](https://openvpi.github.io/vocoders/) 允许用声码器制作商业作品，分发或自动下载权重另有条件。

## 参与开发

该部分内容为开发者提供，普通用户可以跳过。

- 从源码运行、测试、打包：[DEVELOPMENT.md](docs/DEVELOPMENT.md)
- 开发约定（人和 AI 代理通用）：[AGENTS.md](AGENTS.md)
- 系统结构：[ARCHITECTURE.md](docs/ARCHITECTURE.md)
- 现行决定：[DECISIONS.md](docs/DECISIONS.md)
- 计划：[ROADMAP.md](docs/ROADMAP.md)

## 友情链接

- [HiFiShifter](https://github.com/ARounder-183/HiFiShifter)（我要在这里催更一下拉伸标记功能，将在更新后第一时间适配）
- [OTTO-sample-manager](https://github.com/ywb2164/OTTO-sample-manager)（采样管理器的前辈, 部分灵感来源）
