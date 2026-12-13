# 日语角色声库和训练语料

## 角色声库

「角色声库」页与 `otto call voiceLibrary.*` 使用同一份资料。用 `otto commands --grep voiceLibrary` 找命令，用 `otto describe voiceLibrary.<action>` 核对参数。搜索前和用户确定素材人物与范围。

| 步骤 | 做法 |
|---|---|
| 打开角色 | 用 `voiceLibrary.roles`、`voiceLibrary.create` 和 `voiceLibrary.overview`。用 `voiceLibrary.updateRole` 携带角色版本来更新默认范围或归档。范围沿用主采样库筛选，也可限定采样 ID。 |
| 搜索 | 用 `voiceLibrary.search` 加 `--wait`。只传角色 ID 预搜发音，传 `mode: "transitions"` 预搜过渡，传 `keys` 单独搜这些格子。用 “k.a” 表示 CV，用 `i>k.a` 表示 VCV。局部搜索可覆盖默认范围。素材人物可留空，范围可包含多个人物标签。提交时冻结实际采样与分析身份。 |
| 读取匹配 | 用 `voiceLibrary.entry` 看录音和搜索任务。用 `voiceLibrary.results` 传任务 ID、`offset` 和 `limit`，从 `items` 读取本页，`count` 是符合条件的候选总数。默认目标元音至少 80 ms，时长优先。按需传 `minMidi`、`maxMidi`、`minMs`、`minConsonantMs`、`previous`、`next`，或用 `ranking: "stable"` 优先基频稳定。可用 `targetMidi` 在主要指标相同时选择更接近的音高。 |
| 试听及保留 | 用 `voiceLibrary.audition` 指定录音、任务候选、手选范围或组件。原声的返回值可交给 `playback.resolveAsset`，拼合的缓存键可交给 `playback.resolveRender`。采用时带任务 ID 和候选 ID，手工加入时带采样或音轨的当前版本。所有切点和标记都是资产局部秒。 |
| 编辑 | 调 `voiceLibrary.edit` 时传格子的当前版本、操作和对应参数。返回值包含录音、修订和排除记录。用 `voiceLibrary.components` 找同角色的原声组件，拼合时指定组件格子、录音 ID 和修订，先试听接缝。 |
| 撤销 | 用 `voiceLibrary.undo` 并带当前格子版本。编辑也进入统一编辑历史，可按会话撤回。版本冲突或撤销后重新读取该格。 |

字幕候选退场后，重新搜索再做新的选择。已保留的录音和已收集的训练片段保留原区间。`sampleId` 可用于追溯，可能已查不到。核对 `stale`，不要自行绑定到附近的新候选。重算或停用音素不影响已保留录音。检查实际音源，切入、拍点和切出均用资产秒，旧固定区不再限制拍点。训练片段仍需核对所用音素版本、转写和说话人。

`otto call voiceLibrary.search '{"roleId":"ROLE_ID","keys":["k.a","i>k.a"],"options":{"minMs":100}}' --wait` 在同一次任务里搜索两格。分别按格子和任务 ID 读取结果。过渡证据在 `transition` 与 `issues`，有辅音起点建议时用试听模式 `seam`。

旧库的独有录音和共享录音都按原 ID 列出一次。默认列表排除继续生效，其他音色的局部排除只保留记录。

用 `voiceLibrary.results`的 `filter` 调整快照的 `minMs`、`minConsonantMs`、`minTailMs`、`maxSpread` 和 `includeIssues`。概览还支持按音素键指定 `cellFilters`。用 `selected` 传当前候选 ID 可在筛选时继续编辑它。传 `previousFilter` 可查刚进入列表的 ID。旧快照返回 `needsRescan` 时，用 `voiceLibrary.search` 传 `fromJobId` 并加 `--wait` 补扫原范围和条件。

用 `voiceLibrary.retained` 按 `roleId`、`key` 查收藏，`filter` 选实测条件，`targetMidi` 按音高距离排序。用 `voiceLibrary.handoff` 传同一格的版本和 `takes`，每条含 `takeId`、`revision`，可传 `adjustMs` 临时调整拍点。仅 macOS 开放多选。原始切片 `original` 的拍点为 `savedBeat`，交接文件 `file` 的 `beat`、`phones` 含前导静音，均用文件秒。无可用来源标注时音素为空。返回清单路径和 REAPERMedia 字符串，命令本身不写剪贴板。

`search.pronunciation` 传 `roleId` 可在角色范围检索，同源发音只显示一次。用 `search.pronunciationResults` 选一个带 `key` 的单音或过渡。用该键读格子，调 `voiceLibrary.edit` 时传 `op: "adopt"` 和 `pronunciation` 对象（`jobId`、`hitId`、`cut`）。整串可取音，新增收藏只收一个演唱目标。

## 训练语料

用 `voicebanks.list`、`voicebanks.create` 的 `corpus` 类型和 `voicebanks.get` 打开「工具」页的训练语料项目。用 `voicebanks.collect` 冻结采样。用 `voicebanks.reviewPage` 按 `issues`、`spot-check` 或 `all` 分页阅读，继续翻页时带上项目版本。目标为 `gpt-sovits`、`so-vits-svc` 和 `diffsinger`。

按条目或原句的资产局部秒试听，基频和音素分别查看。用 `voicebanks.previewUpdate` 检查项目稿，再用 `voicebanks.update` 带版本和预览令牌写入。需要重对齐时，用 `voicebanks.realign --wait` 和 `voicebanks.realignResults` 读建议，对照和试听后采纳。用 `voicebanks.undo` 或统一历史恢复。

导出前通过 `voicebanks.exportPreview` 看入选条目和阻挡原因。用 `voicebanks.export --wait` 按预览的版本、目标导出，以 `voicebanks.exportResults` 查看逐项结果。重试复用冻结的范围并重新核对来源。从包内清单找回原文件和原片坐标。

历史 UTAU 项目仍在 `voicebanks.list`。已有 CLI 命令可以读取及导出这些项目。
