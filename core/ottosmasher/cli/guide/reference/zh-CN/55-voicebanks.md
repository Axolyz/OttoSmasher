# 日语声库与训练语料

「工具」页和 `otto call voicebanks.*` 操作同一批持久项目。用 `otto commands --grep voicebanks` 查命令，用 `otto describe voicebanks.<操作>` 查参数。先确定素材范围、导出目标，以及哪些选择由谁试听定稿。

| 步骤 | 用法 |
|---|---|
| 新建或继续 | 用 `voicebanks.list`、`voicebanks.create`、`voicebanks.get`。项目种类为 `utau` 和 `corpus`。记下项目和条目的 ID。用 `voicebanks.archive` 归档或重新打开。 |
| 搜 UTAU 候选 | 用 `voicebanks.update` 设定采样范围、发音、别名与音区。用 `voicebanks.presets` 读取日语 CV，运行 `voicebanks.search --wait` 填入候选。重新搜索会保留已定稿条目。 |
| 收集训练语料 | 用 `voicebanks.collect` 冻结本轮的采样。用 `voicebanks.reviewPage` 分页读取，`view` 可选 `issues`、`spot-check` 和 `all`，翻页时传上一次返回的项目版本。目标值为 `gpt-sovits`、`so-vits-svc` 和 `diffsinger`。 |
| 试听 | 用 `playback.resolveAsset`，或按条目的资产局部坐标用 `exports.range` 导出 WAV。听上下文时使用候选的 `contextRange`，或训练条目 `original` 里的 `start` 和 `end`。基频测量和音素对齐分别核对。 |
| 审核 | 用 `voicebanks.previewUpdate` 预览修改。把同一份修改、版本和 `previewToken` 交给 `voicebanks.update`，其中包含要处理的格或条目 ID 以及审核决定。发生版本冲突时重新读取再提交。用抽查与疑点条目各自的证据确认。 |
| 重跑单条对齐 | 运行 `voicebanks.realign --wait`，用 `voicebanks.realignResults` 读建议。试听比较后再写入项目。 |
| 撤销 | `voicebanks.undo` 撤销对应项目最近的修改。项目修改也出现在 `edits.history`，可按记录的 agent 会话撤回。核对项目里的结果再继续操作。 |
| 导出 | 用 `voicebanks.exportPreview` 核对覆盖范围、待审条目与错误。带上预览的版本和目标，运行 `voicebanks.export --wait`。用 `voicebanks.exportResults` 查看逐项结果。重试沿用原来冻结的范围，并重验音频来源。 |

`otto call voicebanks.create '{"name":"日语 CV 试听","kind":"utau"}'` 可以新建空项目。逐步把选择写进项目，在桌面工作台打开同一个项目继续核对。

UTAU 默认的 `searchOptions` 为 `{"minVowelMs":80,"priority":"duration","preferTargetPitch":false}`。通过 `voicebanks.update` 保存。最短时长只计算裁切后保留的元音，下限是 45 毫秒。`priority` 可改为 `stability`，优先基频稳定。开启 `preferTargetPitch` 后，主要条件相同的候选按距录音目标的远近排序。

导出前检查覆盖情况、被排除和待审条目，以及格式错误。提交预览时的版本，记录成品位置和逐项结果。给其他工具交接时看包内清单。导出 WAV 有自己的时钟，原片和原片区间以清单为准。
