# 活字声库和训练语料

## 活字声库

「活字声库」页与 `otto call voiceLibrary.*` 使用同一份资料。用 `otto commands --grep voiceLibrary` 找命令，用 `otto describe voiceLibrary.<action>` 核对参数。搜索前和用户确定素材人物与范围。

按 `otto guide audio` 核实音频输入。试听命令返回的路径和范围还要实际送入模型。优先原生听辨原句、切片和衔接，音高与可用时长帮助缩小范围。单模态或收不到音频时可以筛选和准备 A/B 片段，标明哪些仍待听辨。

| 步骤 | 做法 |
|---|---|
| 永久删除声库 | 归档后等该库任务结束，和用户核对要删除的声库。用 `voiceLibrary.deleteRole` 传入 `id` 和当前角色 `version`。本库选音、收藏和编辑历史会永久删除，保留素材、采样、其他声库和导出文件。 |
| 打开角色 | 用 `voiceLibrary.roles`、`voiceLibrary.create` 和 `voiceLibrary.overview`。用 `voiceLibrary.updateRole` 携带角色版本来更新默认范围或归档。范围沿用主采样库筛选，也可限定采样 ID。 |
| 搜索 | 用 `voiceLibrary.search` 加 `--wait`。只传角色 ID 补搜未搜发音，传 `mode: "transitions"` 补搜过渡。传 `keys` 单独重搜这些格子。`batch: "initialize"` 跳过已成功或在搜的格，`batch: "refresh"` 按已搜各格的原范围刷新并跳过在搜的格。用 “k.a” 表示 CV，用 `i>k.a` 表示 VCV。局部搜索可覆盖默认范围。素材人物可留空，范围可包含多个人物标签。提交时冻结实际采样与分析身份。 |
| 读取匹配 | 用 `voiceLibrary.entry` 看录音。`current` 中的 `id` 指向本格当前结果，`pending` 是在途任务。`voiceLibrary.overview` 返回的 `searched` 含零命中。向 `voiceLibrary.results` 传 `roleId`、`key`、`jobId`、`offset` 和 `limit`。`items` 是本页，`count` 为符合条件的总数。默认目标元音至少 80 ms，时长优先。 |
| 试听及保留 | 用 `voiceLibrary.audition` 指定录音、任务候选、手选范围或组件。原声的返回值可交给 `playback.resolveAsset`，拼合的缓存键可交给 `playback.resolveRender`。采用时带任务 ID 和候选 ID，手工加入时带采样或音轨的当前版本。所有切点和标记都是资产局部秒。 |
| 导出单条 WAV | 用 `voiceLibrary.exportWav` 的 `recording` 传切片试听请求，例如 `{"recording":{"roleId":"ROLE","key":"k.a","takeId":"TAKE","revision":1}}`。可用当前候选、手选范围、已保存录音、已存区间或整条拼合。可选 `marks` 用资产局部秒。省略单听、接缝和波形参数。返回原速 24-bit WAV 持久路径、导出键和是否复用，不写入收藏。 |
| 编辑 | 调 `voiceLibrary.edit` 时传格子的当前版本、操作和对应参数。返回值包含录音、修订和排除记录。用 `voiceLibrary.components` 找同角色的原声组件，拼合时指定组件格子、录音 ID 和修订，先试听接缝。 |
| 撤销 | 用 `voiceLibrary.undo` 并带当前格子版本。编辑也进入统一编辑历史，可按会话撤回。版本冲突或撤销后重新读取该格。 |

字幕候选退场后，重新搜索再做新的选择。已保留的录音和已收集的训练片段保留原区间。`sampleId` 可用于追溯，可能已查不到。核对 `stale`，不要自行绑定到附近的新候选。重算或停用音素不影响已保留录音。检查实际音源。四个标记均用资产局部秒，满足 `start ≤ onset ≤ fixed < end`。`onset` 为先行发音。`fixed` 是固定区末端，新录音默认取 `onset + min(0.025, (end - onset) / 2)`。保留已有合法标记。

`otto call voiceLibrary.search '{"roleId":"ROLE_ID","keys":["k.a","i>k.a"],"options":{"minMs":100}}' --wait` 在同一次任务里搜索两格。分别按格子和任务 ID 读取结果。过渡证据在 `transition` 与 `issues`，有辅音起点建议时用试听模式 `seam`。

旧库的独有录音和共享录音都按原 ID 列出一次。默认列表排除继续生效，其他音色的局部排除只保留记录。

`voiceLibrary.search` 的 `scope` 决定素材范围，`options` 只设读取时的默认条件。`voiceLibrary.results` 和 `voiceLibrary.overview` 的 `filter` 整体替换默认条件，`{}` 恢复基础条件。概览可用 `cellFilters` 为指定键替换整套条件。可传 `minMs`、`minConsonantMs`、`minTailMs`、`minMidi`、`maxMidi`、`maxSpread`、`previous`、`next` 和 `includeIssues`。`ranking` 可选 `duration`、`voiced`（最长稳定段）、`stable`（基频波动）或 `pitch`，按音高接近度排序要传 `targetMidi`。排序在分页前完成。`voiceLibrary.results` 按录音计数，`offset` 从 0 起，默认 0，`limit` 为 1–100，默认 5。用 `selected` 传当前候选 ID 可在筛选时继续编辑它。传 `previousFilter` 可查刚进入列表的 ID。旧快照返回 `needsRescan` 时，用 `voiceLibrary.search` 传 `fromJobId` 和 `keys` 并加 `--wait` 补扫指定格的原范围。元音和 ん 的 `voicedRun` 为资产局部秒起止，未知排后。按连续有声和强弱变化估计。长度为 `1000 × (voicedRun.end - voicedRun.start)` 毫秒，起点偏移为 `1000 × (voicedRun.start - onset)` 毫秒。null 表示缺测。

`voiceLibrary.results` 可传 `"filter":{"ranking":"target","targetMs":200,"targetMidi":62}` 联合排序。两个目标可单填，传正数 `targetMs` 且未指定排序时自动用 `target`。与 `search.pronunciation` 共用算法，只看该格目标音。元音和 ん 的稳定段够长不扣分，辅音过长和过短都计入（VC 用 `consonantMs`）。拉长到 2 倍相当于偏离 6 个半音。`Ms` 后缀表示毫秒，音高用 MIDI，波动用音分。目标只影响顺序。

用 `voiceLibrary.retained` 按 `roleId`、`key` 查收藏，`filter` 选实测条件，`targetMidi` 按音高距离排序。用 `voiceLibrary.handoff` 传同一格的版本和 `takes`，每条含 `takeId`、`revision`，可传 `adjustMs` 临时调整拍点。仅 macOS 开放多选。原始切片 `original` 的拍点、固定区末端为 `savedBeat`、`savedFixed`，交接文件 `file` 的 `beat`、`fixed`、`phones` 含前导静音，均用文件秒。无可用来源标注时音素为空。返回清单路径和 REAPERMedia 字符串，命令本身不写剪贴板。

`search.pronunciation` 传 `roleId` 可在角色范围检索，同源发音只显示一次。用 `search.pronunciationResults` 选一个带 `key` 的单音或过渡。用该键读格子，调 `voiceLibrary.edit` 时传 `op: "adopt"` 和 `pronunciation` 对象（`jobId`、`hitId`、`cut`）。整串可取音，新增收藏只收一个演唱目标。

用 `otto call voiceLibrary.exportUtau '{"id":"ROLE_ID","version":1}' --wait` 导出角色全部收藏。传实际角色版本，可用 `name` 指定 CP932 音源名。任务的 `result` → `path` 指向独立包。每种单音和过渡的第一条收藏用原别名，如 `ka`、`i ka`。其余从 2 编号，如 `ka2`、`i ka2`。无音阶分组，重叠 0 ms。在 `./manifest.json` 核对别名、录音 ID 和修订。

### 用途区间和拼合落拍

`voiceLibrary.edit` 的原声操作 `add`、`adopt`、`revise` 可带 `whole`（`unknown`、`yes`、`no`）和完整的 `regions`。省略保留原值，传空数组清除区间。每段有本条内唯一且稳定的 `id`、`use` 和资产局部秒 `start`、`end`。前置元音 `lead` 和元音主体 `vowel` 要带 `vowel`（a、i、u、e、o）。前导可在普通切入前，结束不晚于先行发音。字头 `head` 包含先行发音。自然收尾用 `tail`。不同用途允许重叠。先读取旧区间再合并。以下时间只用于说明格式。

```bash
otto call voiceLibrary.edit '{"roleId":"ROLE","key":"n.i","version":2,"op":"revise","takeId":"NI","whole":"no","regions":[{"id":"HEAD","use":"head","start":1,"end":1.234},{"id":"BODY","use":"vowel","vowel":"i","start":1.11,"end":1.35}]}'
```

重切保留原位置。只引用返回的 `regionMarks` 中有本段 ID 的区间，先检查录音 `stale`。用 `voiceLibrary.retained` 查本格、`voiceLibrary.components` 查同角色原声，可按 `use`、`vowel`、`whole` 筛选。`use` 还可选 `whole` 或在收藏中选 `assembled`。结果按录音返回，保留原有全部区间。原声测量不代表局部。单听用 `voiceLibrary.audition` 传原格、`takeId`、`revision`、`regionId`。整用判断不影响 UTAU 导出。

从 ni 取头、从 mi 取 i 的示例如下。换成当前角色、实际原声 ID、修订、区间 ID 和目标格版本。用 `playback.resolveRender` 取回试听文件，确认后再保存。

```bash
otto call voiceLibrary.entry '{"roleId":"ROLE","key":"n.i"}'
otto call voiceLibrary.components '{"id":"ROLE","use":"vowel","vowel":"i"}'
otto call voiceLibrary.audition '{"roleId":"ROLE","key":"n.i","parts":[{"key":"n.i","takeId":"NI","revision":3,"regionId":"HEAD"},{"key":"m.i","takeId":"MI","revision":4,"regionId":"BODY","joinMs":34}],"timing":{"part":0,"takeId":"NI"},"waveform":true}'
otto call voiceLibrary.edit '{"roleId":"ROLE","key":"n.i","version":5,"op":"assemble","parts":[{"key":"n.i","takeId":"NI","revision":3,"regionId":"HEAD"},{"key":"m.i","takeId":"MI","revision":4,"regionId":"BODY","joinMs":34}],"timing":{"part":0,"takeId":"NI"}}'
```

`parts` 为 2–8 条同角色原声。每段 `marks` 可在区间内再裁，`gainDb` 为 ±24 dB 内的增益，`joinMs` 为与前段交叠的 0–100 ms。省略 `regionId` 可用整条。修改或另存已有拼合时，可给某段附加 `"snapshot":{"takeId":"MIX","revision":1,"part":0}`，按同格原拼合的段号读取已冻结的原声。仍传该段原格、原声 ID、原修订、区间 ID 和需要保留的增益与重叠，勿传返回值里的 `raw` 或 `region`。

段号从 0 开始。新建时省略 `timing` 按末段，字头模板显式指定第 0 段。落拍和固定区末端可在 `timing` 里用 `beatMs` 和 `fixedMs` 分别微调。试听时 `solo: 0` 单听首段，`mode: "loop", seam: 2` 循环第 2、3 段之间的接缝。返回的 `render` 中 `duration` 为本次播放秒数，`beat`、`fixed`、`loopStart` 属于整条拼合文件秒，`frames` 是总帧数。传 `waveform: true` 取得各段峰值与实际起始帧。UTAU 清单给出成品秒与组件帧偏移。

旧配方只改拍点时，先传拼合 ID 和新 `timing` 试听，再用当前格版本提交。外层 `takeId` 是拼合，内层是落拍段的原声。省略 `parts` 保留快照。要还原可撤销本次修改或显式选回末段，已生成的文件不变。

```bash
otto call voiceLibrary.audition '{"roleId":"ROLE","key":"n.i","takeId":"MIX","revision":1,"timing":{"part":0,"takeId":"NI"}}'
otto call voiceLibrary.edit '{"roleId":"ROLE","key":"n.i","version":6,"op":"revise","takeId":"MIX","timing":{"part":0,"takeId":"NI"}}'
```

## 训练语料

直接导出时用采样 `ids` 调用 `voicebanks.selection`。将相同的 `ids`、返回的 `snapshot`、`target` 和 `edits`（空列表，或按片段 `id` 指定 `text`、`speaker`、`excluded`）交给 `voicebanks.previewSelection`。处理阻止项后用同样的参数加预览 `token` 调用 `voicebanks.exportSelection --wait`。选区变化时重新读取。不会保存项目或修改字幕。

兼容旧流程时，用 `voicebanks.list` 找项目，或用 `voicebanks.create` 建立 `corpus` 项目。用 `voicebanks.get` 读取版本。通过 `voicebanks.collect` 按项目范围或指定的 `sampleIds` 收集片段，固定音源和区间。无需音素或逐条审批。

用 `voicebanks.previewUpdate` 预览 `clip` 或 `clips` 修改，再将同一份修改、版本和 `previewToken` 交给 `voicebanks.update`。按片段 id 设置 `excluded`、`text` 或 `speaker`。用 `refresh` 从字幕重新读入转写。用 `voicebanks.undo` 或统一历史撤销。

用 `voicebanks.exportPreview` 核对未排除条目和阻挡原因。纯音频目标为 `wav` 和 `so-vits-svc`。后者写入 `dataset_raw/`。带文字的 `wav-text` 生成同名 UTF-8 文本，`gpt-sovits` 生成日语 annotation.list，转写不能含竖线或换行。带文字时先处理缺失或过期的转写。没有角色时按 `unassigned` 分组。

用 `voicebanks.export --wait` 提交预览对应的项目 id、版本、目标和 `token`，用 `voicebanks.exportResults` 读逐项结果。重试沿用冻结的选区并复验来源。包内清单记录素材坐标。`voicebanks.*` 只管理训练语料，角色录音用 `voiceLibrary.*`。
