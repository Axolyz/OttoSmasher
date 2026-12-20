# OttoSmasher 要迁到 UVR6 吗？

2026-12-20 后续决定见 [DECISIONS §9](../DECISIONS.md#9-分离与拉平)。保留 PyMSS Studio，在 Worker 和 CLI 间手动切换。允许推理时补下载，因此采用普通 `infer`，未接入工作流。下文保留决定前的比较与当时的限制。

本机验证使用 macOS Apple Silicon 版 Studio v0.1.6，内置 PyMSS 2.5.1。两个入口列出的 19 个模型及其声部一致，包括用户导入的 BandIt `checkpoint-multi.ckpt`。合成 48 kHz 音频验证 HyperACE v2 两个选区和 BandIt 整轨指定声部。真实《摇曳百合》第一集原片 182–190 秒经 HyperACE v2 分离，两个入口各登记 352800 帧、44.1 kHz 的人声轨，解码后相关系数约 0.99994。仅验证该片段的数据和映射，未评判听感。Windows、独立更新内核未实测。

## 哪部分维护工作能交还上游

以整集分人声和一次分离多个对白选区为例。Otto 要找出已装且能跑的模型，让用户选声部，冻结设备，拼接选区，分离后按原片时间切回。[现有协议](../../core/ottosmasher/studio/protocol.py)还会检查模型文件前后指纹，[任务处理](../../core/ottosmasher/jobs/worker.py)只采信 `task_done.outputs`，每轨按输出采样率换算后最多相差一个采样帧。失败不能留下半套音轨。

| 方案 | 能交给上游的事 | Otto 仍要解决的事 |
|---|---|---|
| 沿用 Studio worker | 已安装模型、配置中的声部、进度、错误、逐声部输出路径都有结构化数据，能明确禁止下载 | 自行发现 Python 和活动环境，跟进内部协议。单独升级内核后的环境覆盖目录仍待验证，见 [L85](../ROADMAP.md) |
| 评估 Studio 自带 CLI | Studio 负责找环境、内核覆盖目录、模型目录和自定义模型。用户可沿用安装和权重 | 补齐已安装状态、实际声部和输出清单，验证下载、设备和采样率行为。旧版 Studio 需要兼容安排 |
| 改用 UVR6 CLI | 公开命令支持列模型、设备、批处理、分离、融合和退出码。可用 `--defaults` 隔离 GUI 偏好，并显式选浮点 WAV | 用户要配置另一套模型库。列模型仅有分组、显示名和部分识别状态，保存结果打印路径。缺少直接对应的模型文件、声部和结果 JSON，需要另行验证对应关系 |

[UVR6 命令行指南](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/docs/COMMAND_LINE.md)和[命令实现](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/uvr6/cli.py#L191-L205)明确了脚本入口。解析翻译后的终端文字，或再去读取内部配置，会把兼容风险带回 Otto。

## PyMSS 已经有两条不同的命令行路径

Studio v0.1.6 的 [Windows 说明](https://github.com/pymss-project/pymss-studio/blob/v0.1.6/README.zh-CN.md#L118-L133)列出同目录的 `pymss.exe`。[macOS 打包流程](https://github.com/pymss-project/pymss-studio/blob/v0.1.6/.github/workflows/release-macos.yml#L157-L182)安装并检查 `Contents/MacOS/pymss`。[启动器](https://github.com/pymss-project/pymss-studio/blob/v0.1.6/src-tauri/src/studio_cli.rs#L419-L456)处理活动内核和模型目录，正好覆盖 L85 的风险点。[Studio 发行说明](https://github.com/pymss-project/pymss-studio/releases/tag/v0.1.6)提醒已有环境独立更新，以下行为仅针对 PyMSS 内核 v2.6.0。

- [`list --json` 和 `info`](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/cli.py#L59-L117)能给出目录条目和解析后的文件路径。目录里有记录不保证本地文件齐全，`target_stem` 也不能替代实际配置里的所有声部。
- [`infer`](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/cli.py#L342-L369) 遇到内置模型缺文件会主动下载，省略 `--download` 也一样。与现行要求冲突。
- [`workflow run`](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/cli.py#L524-L555) 可以只放一个步骤。[分离节点](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/graph/nodes.py#L675-L715)受下载开关约束。但 [YAML 转节点](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/graph/yaml_compiler.py#L195-L246)写入设备编号 0 和 44100 Hz，[保存节点](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/graph/nodes.py#L432-L495)按该值重采样。须核对非零 CUDA 卡和 48 kHz 素材。输出日志只汇总处理数量，缺少 worker 的逐轨结果事件。

## 加工链和值得比较的模型

例如先分出对白、音乐和音效，保留音效，只对白去混响，再取干声。[PyMSS 工作流](https://github.com/pymss-project/pymss/blob/v2.6.0/README_CN.md#L175-L179)能把前一步指定声部送到下一步，也能运行节点图。UVR6 的 Ensemble 把多个模型对同一输入的结果融合，另有[辅助模型、Demucs 预处理、人声再分离等固定组合](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/uvr6/inference/chain.py)。未找到等价的通用工作流命令。用多次调用串联则由 Otto 管中间文件和失败清理。

目前 Otto 每个任务只交一个模型，详情里的加工链记录音轨来源。若将来接多步工作流，宜在外部保留浮点中间结果，只把最终需要的声部交给 Otto 编码，避免每一步都经过一次 MP3。

| [Otto 教程](../user/how-to.md#分离人声)中的模型 | 核对结果 |
|---|---|
| HyperACE v2 人声版 | [UVR 下载表](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/uvr6/data/download_checks_uvr6.json#L60-L62)指向的[作者权重](https://huggingface.co/pcunwa/BS-Roformer-HyperACE/blob/main/v2_voc/bs_roformer_voc_hyperacev2.ckpt)与 [PyMSS 目录](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/resources/model_catalog.json#L6122-L6142)的 SHA-256 一致，前缀 `54cf516f` |
| Becruily Deux | [UVR](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/uvr6/data/model_catalog.json#L1227-L1254) 与 [PyMSS](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/resources/model_catalog.json#L7019-L7043) 的 SHA-256 一致，前缀 `10255c02` |
| BandIt v2 multi | UVR 有 [Multilang 条目](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/uvr6/data/model_catalog.json#L1012-L1023)及 [48 kHz 三轨配置](https://github.com/Anjok07/ultimatevocalremovergui/blob/v6.0.3/uvr6/data/mdx_c_configs/bandit_v2_multi_mvsepless.yaml)。[PyMSS 内置目录](https://github.com/pymss-project/pymss/blob/v2.6.0/pymss/resources/model_catalog.json#L8055-L8076)中 `bandit_v2_checkpoint_multi.ckpt` 标为不支持，另有可用的分语言版本。目录可更新，用户也能导入转换版，需核实实机上的文件身份、声部顺序和输出 |

核对了 [UVR6 v6.0.3](https://github.com/Anjok07/ultimatevocalremovergui/releases/tag/v6.0.3) 的 Apple Silicon DMG，SHA-256 与官方一致，内有 `Contents/MacOS/UVR_CLI`，包内 `uvr6/cli.py` 与标签源码逐字节相同。Windows 文档提供 `UVR_CLI.exe`。未安装或运行两款软件，未测 Windows。以上权重比较用发布元数据，未下载模型。相同权重不能证明分块、重叠、重采样、速度或听感相同。

## 何时值得换

1. 先验证 Studio 更新内核后的现有 worker。若主要问题局限于环境发现，优先解决 L85。可向上游建议提供明确禁下载、按本地可用性列出模型和声部、机器可读的进度与逐声部输出清单。
2. 若获准试验新接口，先用独立目录、合成 WAV 验证缺权重或缺配置时不下载，取消和部分失败不入库，选定设备生效，44.1 和 48 kHz 单段及多段切回误差不超过一帧。再用同一段带 BGM 的对白、唱段和含音效片段，核对辅音、串音、混响尾音、用时和内存。Mac 与 Windows 分开验。
3. Studio CLI 满足上述条件后再提议替换 worker。若 UVR6 具备稳定的逐轨输出接口，或在常用素材上有明确优势，再考虑接入。眼下偶尔使用 UVR6，可用已有「添加音轨」导入等长整轨，不需改变默认行为。
