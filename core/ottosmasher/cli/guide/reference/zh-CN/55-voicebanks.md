# 日语角色声库和训练语料

## 角色声库

「角色声库」页与 `otto call voiceLibrary.*` 使用同一份资料。用 `otto commands --grep voiceLibrary` 找命令，用 `otto describe voiceLibrary.<action>` 核对参数。搜索前和用户确定素材人物与范围。

| 步骤 | 做法 |
|---|---|
| 打开角色 | 用 `voiceLibrary.roles`、`voiceLibrary.create` 和 `voiceLibrary.overview`。用 `voiceLibrary.updateRole` 携带角色版本来更新默认范围或归档。范围沿用主采样库筛选，也可限定采样 ID。 |
| 搜索 | 用 `voiceLibrary.search` 加 `--wait`。只传角色 ID 预搜发音，传 `mode: "transitions"` 预搜过渡，传 `keys` 单独搜这些格子。用 “k.a” 表示 CV，用 `i>k.a` 表示 VCV。局部搜索可覆盖默认范围。素材人物可留空，范围可包含多个人物标签。提交时冻结实际采样与分析身份。 |
| 读取匹配 | 用 `voiceLibrary.entry` 看录音和搜索任务。用 `voiceLibrary.results` 按任务、音高组、偏移和条数读取。默认 12 半音一组，目标元音至少 80 ms，时长优先。按需传 `minMidi`、`maxMidi`、`minMs`、`minConsonantMs`、`previous`、`next`、`octaveSize`，或用 `ranking: "stable"` 优先基频稳定。可用 `targetMidi` 在主要指标相同时选择更接近的音高。 |
| 试听及保留 | 用 `voiceLibrary.audition` 指定录音、任务候选、手选范围或组件。原声的返回值可交给 `playback.resolveAsset`，拼合的缓存键可交给 `playback.resolveRender`。采用时带任务 ID 和候选 ID，手工加入时带采样或音轨的当前版本。所有切点和标记都是资产局部秒。 |
| 编辑 | 调 `voiceLibrary.edit` 时传格子的当前版本、操作和对应参数。返回值包含录音、修订、分界和排除记录。用 `voiceLibrary.components` 找同角色的原声组件，拼合时指定组件格子、录音 ID 和修订，先试听接缝。用 `anchor` 指定 MIDI 锚点或通用主选，用 `boundary` 调整高区的第一个半音。 |
| 撤销 | 用 `voiceLibrary.undo` 并带当前格子版本。编辑也进入统一编辑历史，可按会话撤回。版本冲突或撤销后重新读取该格。 |

字幕候选退场后，重新搜索再做新的选择。已保留的录音和已收集的训练片段保留原区间。`sampleId` 可用于追溯，可能已查不到。核对 `stale`，不要自行绑定到附近的新候选。重算或停用音素不影响已保留录音。检查实际音源，切入、拍点和切出均用资产秒，旧固定区不再限制拍点。训练片段仍需核对所用音素版本、转写和说话人。

`otto call voiceLibrary.search '{"roleId":"ROLE_ID","keys":["k.a","i>k.a"],"options":{"minMs":100}}' --wait` 在同一次任务里搜索两格。分别按格子和任务 ID 读取结果。 用 `voiceLibrary.updateRole` 的 `colorEdit` 新建或重命名音色。搜索、读格、采用和锚点命令用 `color` 选择音色，省略时使用默认音色。用 `share` 和 `targetColor` 共享录音。过渡证据在 `transition` 与 `issues`，有辅音起点建议时用试听模式 `seam`。

预搜完成后，用 `voiceLibrary.recommend` 读音区和缺项。传 `roleId`，可选 `color`、`mode` 和 `priorities`（音素键和 MIDI 音高）。审核数量按不同台词计。缺项带 `candidate` 时可直接试听，或将候选 ID 作为 `focus` 传给 `voiceLibrary.results`。缺候选时可用返回的音域准备单格检索。继续传同一份 `cuts` 可对比同一组分界的进度，传 `recalculate: true` 可重算分界。采用时用 `voiceLibrary.updateRole` 传当前角色版本，以及含 `color`、`mode` 和 `cuts` 的 `presearchBands`。每个分界值是较高浏览组的首个 MIDI 音高。播放音区依照各格主选。

用 `voiceLibrary.results` 或 `voiceLibrary.recommend` 的 `filter` 调整快照的 `minMs`、`minConsonantMs`、`minTailMs`、`maxSpread` 和 `includeIssues`。推荐和概览还支持按音素键指定 `cellFilters`。用 `selected` 传当前候选 ID 可在筛选时继续编辑它。传 `previousFilter` 可查刚进入列表的 ID。旧快照返回 `needsRescan` 或 `rescanJobId` 时，用 `voiceLibrary.search` 传 `fromJobId` 并加 `--wait` 补扫原范围和条件。歌曲优先项可加 `minMs` 指定元音时长（VC 用前元音尾巴），或加 `previousMidi` 让 VCV 参考前后音程排序。

## 训练语料

用 `voicebanks.list`、`voicebanks.create` 的 `corpus` 类型和 `voicebanks.get` 打开「工具」页的训练语料项目。用 `voicebanks.collect` 冻结采样。用 `voicebanks.reviewPage` 按 `issues`、`spot-check` 或 `all` 分页阅读，继续翻页时带上项目版本。目标为 `gpt-sovits`、`so-vits-svc` 和 `diffsinger`。

按条目或原句的资产局部秒试听，基频和音素分别查看。用 `voicebanks.previewUpdate` 检查项目稿，再用 `voicebanks.update` 带版本和预览令牌写入。需要重对齐时，用 `voicebanks.realign --wait` 和 `voicebanks.realignResults` 读建议，对照和试听后采纳。用 `voicebanks.undo` 或统一历史恢复。

导出前通过 `voicebanks.exportPreview` 看入选条目和阻挡原因。用 `voicebanks.export --wait` 按预览的版本、目标导出，以 `voicebanks.exportResults` 查看逐项结果。重试复用冻结的范围并重新核对来源。从包内清单找回原文件和原片坐标。

历史 UTAU 项目仍在 `voicebanks.list`。已有 CLI 命令可以读取及导出这些项目。
