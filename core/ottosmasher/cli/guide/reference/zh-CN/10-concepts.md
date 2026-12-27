# 概念

## 对象

| 对象 | 是什么 | 用什么读 |
|---|---|---|
| **原素材**（source） | 登记的一个视频或音频文件，从不复制。属于一个**作品**（第一层文件夹），有一个**素材标识**（集数 / 编号）。 | `sources.list`、`sources.get`、`sources.prep` |
| **音轨**（`assetId`） | 属于原素材的音频：原混音（`origin: stream`）、添加的外部音频、分离出的声部（`separation`）、拉平或回导的版本。**音轨用途**（`role`）可选人声（`vocal`）或音效（`sfx`），也可同时选两项或都不选。每个原素材最多各设一条**默认人声轨**和**默认音效轨**。 | `assets.listForSource`、`assets.tracks` |
| **文本层** | 每个原素材的：**段**（说了什么：`text`、`speakers`、`start`/`end`）、**音效提示**、**区段标签**、**OP/ED** 区间。来自字幕或手动输入。 | `textLayer.list` |
| **音素** | 原片时间线上的发音标注组，可关联台词，也可从选区建立。 | `speech.forAsset`、`speech.sample`、`speech.groups` |
| **采样** | 在一条音轨上截取的一段声音（整季检索优先用随台词更新的字幕候选，见 `otto guide samples`。可逐句截取或保存选中的候选），有名称、**采样类型**（`nature`，`speech` 语音、`pitched` 有音高单音、`unpitched` 无明确音高单音、`music` 音乐、`unclassified` 未分类）、标签、星标、评分。采样读取与判定区间相交的已采用发音。 | `samples.list`、`samples.get`、`samples.ids` |
| **固定结果** | 一次节奏或音高检索保存下来的结果。 | `results.list`、`results.page` |
| **任务** | 任何耗时或调用模型的工作（扫描、分离、分析、导出视频）。 | `jobs.list`、事件 `job.updated` |

一个文件可能有多条音频流（正片、解说、别的语言的配音……）。每条都登记成一条 `origin: stream` 的音轨，但原素材只有一条**分析音轨**
（`sources.get` 的 `default_audio_stream` = `streams` 里音频流的 `ordinal`；`sources.list` 的 `audio_streams` 是条数）：
导入字幕、把原混音设为人声、从台词段建采样、播放都用它。登记时按设置里的素材语言找语言标记相同的那条，找不到就取第 1 条——
没有标记、或解说也标成同一种语言时会选错，改它见主题 `combine`；改了不会自动换默认人声轨。
各音频流共用原片时钟和文本层，配音的音素分开。需要独立文本层时可分开登记。

## 时间

每个时间值都说明它属于哪个时钟：**原素材秒**（段、OP/ED、采样的 `source_start`/`source_end`）、
**音轨局部时间**（从音轨起点计秒，用于采样的 `start`/`end` 和分离区间）、**文件秒**（媒体文件内部）。应用负责换算；
通常把应用给你的值原样交回给同一个对象就行。
`assets.get` 返回的 `mapping` 用一组点 `[[音轨秒数, 原素材秒数], …]` 表示时间对应关系。例如只分离原素材的第 100–110 秒，新音轨的 `mapping` 为 `[[0, 100], [10, 110]]`。这条音轨的第 2 秒对应原素材的第 102 秒。
WAV 导出的结果直接带着这个文件的 `mapping`（文件秒 → 原素材秒），外部工具给出的时间按它换算回原片（主题 `export`）。

## 标签

标签是字符串，一般写成 `命名空间:值`。分面：`work:`（来自作品文件夹）、`type:`、人物（`character:` /
`participants:`，来自段的说话人）、`pitch:`，以及**其他**（别的都算，例如 `topic:game`）。采样的**有效标签**
= 直接加在采样上的标签 + 从原素材和所在区段标签继承来的标签。
标签表达式：`NOT` > `AND` > `OR`，可用括号、双引号，`ns:*` 匹配整个命名空间。用 `tags.checkExpr` 检查。

## 修改资料

* 大多数写入走**编辑通道**：原子、可撤销，对象带 `version`。
  `samples.batchEdit`、`tags.globalPlan`、`works.settingsBatch` 这类命令返回带 `batch` 的**预览**；
  你看过之后把 batch 原样交给 `edits.apply`。期间资料变了，`edits.apply` 会拒绝（重新规划）。
* 有些命令直接写入，但同样可撤销（`tracks.setDefault`、`visuals.bind`、`subtitles.importMany` 等）。
* 少数撤销不了，要用户确认（总览“危险操作确认”）。
* 带 **token** 的两步流程：`samples.plan` → `samples.createPlanned`，`subtitles.preview(Many)` → `subtitles.import(Many)`。
  把 token 交回去；资料变了会报 `*-stale` 错误：重新规划。

## 任务与事件

任务命令返回任务摘要（`id`、`status` = queued / running / succeeded / failed / cancelled / interrupted、`progress`、
`error`、`result`）。用 `--wait`，或 `otto wait job <id>`，或 `otto events --name job.updated` 观察。
检索返回 `{"searchId"}`，以事件 `search.finished` 结束；`--wait` 同样能处理。
批量任务保留逐条结果（`speech.results`、`flatten.results`）；一条都没做成时任务是 `failed`（`job-all-items-failed`，逐条原因照样在结果里），
只要有一条做成就是 `succeeded`——所以 `succeeded` 不等于每条都成了，逐项失败要看结果（逐条结果、`result` 里的 `warnings`、`f0Errors` 等）。
所有事件：`otto commands --events`。

## 当前坐标与分析归属

段和 OP/ED 用原片秒，采样 `start`/`end` 从音轨起点计秒，媒体文件内的位置用文件秒。音轨的 `mapping` 和导出 WAV 的 `mapping` 可不同，使用对应对象的映射。音素属于原素材的段时间线，勾选了「人声」的音轨共享。未知说话人为空，不表示没有人；无标注行不继承上一行说话人。

任务的 succeeded 只表示至少一项成功，逐项结果仍须检查。用 `jobs.summaries` 看精简状态及排队数量，用 `jobs.get` 看单个完整任务。二进制的 JSON 是 base64，`otto run` 的 Python 返回原生 bytes。
