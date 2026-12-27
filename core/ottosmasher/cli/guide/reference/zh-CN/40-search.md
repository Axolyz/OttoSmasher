# 检索：节奏（语音）与音高

两种检索都在一个**范围**里进行（和 `samples.ids` 同一套条件），结果存成**固定结果**，之后资料变化也不会改它。

采样模式的覆盖检查、准备、检索和单音指标任务都遵守 `projectTag`、`createdBySession` 和 `orderedIds`。空 ID 列表不选中任何采样。检索原片音轨时请去掉这三项。单音指标 `metrics` 只作浏览即时筛选。

节奏检索以**采样**为单位。搜一整季时复用已有采样，或开启字幕候选并按需做语音分析（见 `otto guide samples`）。无需全量建采样。要在**原料**里找一句台词在哪一集、哪个时间点，用 `textLayer.search`：
搜文本层的段和音效提示（规范化原文子串，或读音子串，和采样的“原句”筛选同一套规则），结果是原片上的位置（原片秒），不是采样、不存结果；
`sourceIds` 缺省 = 全部原素材；`notImported` = 关联了字幕但文本层是空的（搜不到）；`readingPending` = 读音还没算好的段数（这些段仍可按原文或已开启检索的译文匹配）。

`subtitle.translation_search` 和 `subtitle.translation_display` 默认都开启。原句与译文重叠达到较短一方的 50% 就关联。按译文匹配时 `match` 为 `translation`，位置仍是原句，`spans` 为空。开启显示时，匹配的译文按时间列在 `translations`。

## 检查和补齐覆盖

用实际检索的同一组范围条件调用 `search.coverage`。节奏用 `mode: "speech"`，采样音高用 `"pitch"`，原素材音轨用 `"pitchSources"`。覆盖结果里有 `total`（范围总数）、`ready`（已就绪）、`stale`（待准备）和 `noAnalysis`（缺少有效语音分析）。

- 节奏模式的 `noAnalysis` 包括没有可用分析，以及已有分析但无法生成音块索引的采样。用 `speech.preview` 检查相关采样，用 `speech.submit` 补能补的语音分析。比如缺台词段或有音素重叠时，按实际原因处理。
- 节奏模式的 `stale` 表示分析已有、索引缺失或过期。后台若正在准备，可以等它完成。也可以用同一范围调用 `search.prepare` 并加 `--wait`。这一步只建索引。音高模式的 `search.prepare` 则补测基频（F0）。

准备完成后再查覆盖。检索只处理当时已就绪的部分。报告结果时可用结果统计里的 `searched` 和 `total` 给出实际检索数和范围总数，并说明剩余缺口。固定结果记录的是执行当时的覆盖，补齐后要重新检索。

## 语音 / 节奏检索

```sh
otto call search.speech '{"query": {"blocks": [{"vowel": "a"}, {"vowel": "i"}]}, "scope": {"tags": {"expr": "topic:game"}}}' --wait
```
查询是一串**音块**（一个音块 ≈ 一个音节核），每块可选条件：`vowel`（a/e/i/o/u）、`consonants`、
`pitch`（0–11）与 `octave`、`duration`、`trend`（up/down）、`relPitch`、`loudnessMin`、`character` 等。
默认 `strategy: "free"` 只看顺序。`strict` 和 `rank` 每块填写按顺序、不重叠的 `note: [起拍, 止拍]`。
连续起音的间隔决定统一密度，单块用绘制长度推导。块内禁止额外起音。需要声音持续到块尾时设 `sustain: true`。
`strict` 要求间隔成比例。`rank` 同时限制卡拍前的最大和平均相对偏差（`maxDeviation: 0.3`、`meanDeviation: 0.15`）。两者都精确对齐目标起音。
`speedRange` 限制卡拍后匹配片段的真实速度。排序参数传实际系数。平均偏差 `rhythmWeight` 默认 1，范围 0–4。原速偏好 `speedPreference` 默认 0.4，范围 0–1.6。局部形变 `deformWeight` 默认 0.5，范围 0–2。界面倍率乘以对应默认值即为系数，0 关闭该项。调整后另开查询。
顶层 `bpm` 省略时用全局 BPM，传 null 时为每处匹配求接近原速的 BPM。匹配片段的试听和导出使用保存的目标方案，整句其余部分沿用推导密度，采样设置保持不变。
要重跑固定的节奏检索，传回旧查询、范围和 `bpm`（null 表示原速）。退出采样库的字幕候选对应的匹配结果过期。
`rhythm.view` 中的 `cells` 是相对时值，单位为份。`restCells` 单独记录休止份数，`density` 表示每拍有多少份。绘制网格的每拍等分数只影响吸附。

采样的相对时值、拆点、语段切分或停顿参数改变，以及旧结果缺少节奏参数快照时，`results.page` 对应行标为 `stale`，`hits.resolve` 报 `hit-stale`。等索引就绪后重搜，再试听或交接。
写错的查询报 `speech-query-invalid`，指出字段和第几块。

## 音高检索

「采样库」会检索当前范围内的采样，包括仍有效的未保存字幕候选。「原素材整轨」仅检索已完成整轨音高测量的音轨。

旧音高结果缺少测量身份时保留排名，需重新检索后取用。

```sh
otto call search.pitchCheck '{"text": "0.3 C4\n0.3 E4"}'       # 校验 / 转换文本格式（每行“秒数 音高”）
otto call search.pitch '{"blocks": [{"seconds": 0.3, "low": "C4"}, {"seconds": 0.3, "low": "E4"}], "mode": "samples"}' --wait
```
`mode: "samples"` 在已保存的采样里找；`"sources"` 在已测的原素材音轨上找。`params` 设音分容差（50）、
覆盖率（0.8）、`ignoreOctave`、`elastic` 时长弹性等。结果是完整的（不截断），属于近似检索。

## 读结果

`--wait` 打印带 `resultId` 的最终状态。然后：
```sh
otto call results.page '{"id": "<resultId>", "offset": 0, "limit": 100}'
```
采样结果可传 `filters`，例如 `{"id":"<resultId>","filters":{"starred":true}}`。按当前采样资料筛选固定成员后再分页，`total` 是筛选后的采样数，`result.stats` 仍是原统计。取用匹配片段时传行里的原 `rank`，不能用筛选后的行号。省略 `filters` 读取完整结果。整轨结果不接受采样筛选。

每行有 `sampleId`（原素材模式是 `assetId`）、`state`（ok / deleted / changed / stale）和带区间的 `hits[]`。
匹配片段可以渲染或导出：`audio.export`、`video.export`、`audio.render`（用它的证据所选的卡拍方案），也可以用
`samples.create`（`via: "hit"`）存成采样。不再需要的结果：`results.close`。

节奏匹配片段的原声和卡拍 WAV 交接可以传 `scope: "plan"`，取该方案计算时使用的完整采样或完整语段。

## 发音检索

大写 `V` 匹配一个元音（`a i u e o`），`C` 匹配一个辅音，均排除拨音、促音和停顿。小写 `v` 仍匹配 `v`。`- V` 要求元音前没有辅音。通配符各占一个标注音素和一项逐音条件，可与具体音素组合，如 `V k V`。结果和取音保留实际音素。

`otto call search.pronunciation '{"phones":"V","conditions":[{"minMs":300,"maxSpread":50}],"rank":"voiced"}' --wait` 找有效时长至少 300 ms、音高波动不超过 50 音分的元音，稳定段长的排在前面。

`otto call search.pronunciation '{"phones":"d a k a r a","conditions":[{},{},{},{},{},{"minMs":200}]}' --wait` 在同组内找连读。可用 `scope` 中的 `filters` 或 `sampleIds` 限定范围，`character` 形如 `character:One`。逐音条件不计零辅音占位符 `-`。硬筛选用 `minMs`、`maxMs`（毫秒）和 `maxSpread`（音分）。全段共用一种 `rank`。`duration` 默认按有效时长，`stable` 按基频波动从小到大，`pitch` 只看与已填 `targetMidi` 的距离。`voiced` 按元音和 ん 的稳定段总长排序，纯辅音按时长排序。

`{"phones":"k a","rank":"target","conditions":[{},{"targetMs":200,"targetMidi":62}]}` 只给元音设目标。`target` 逐音合计已填的 `targetMs`（正数，毫秒）和 `targetMidi`（0–127），两项可单独使用。传 `targetMs` 且未指定排序时自动用 `target`。伸缩按对数计，拉长到 2 倍相当于偏离 6 个半音。元音和 ん 看稳定段，够长不扣分。辅音按实测时长计，压缩也扣分。缺测排后。目标不淘汰候选、不改切点。

采样库需要固定结果时传 `saveResult: true`，不能同时传 `roleId`。成功后用任务的 `result.resultId` 调用 `results.page`，每处匹配的 `pronunciation` 包含音素和取音范围。`hits.resolve` 核验完整匹配结果。省略该选项时不会新增标签页。

用 `search.pronunciationResults` 按 `jobId` 翻页。`offset` 从 0 起，默认 0，`limit` 为 1–100，默认 20。`count` 统计行数。普通检索每条采样一行，按最佳匹配排序。传 `roleId` 后每个去重发音一行。逐行查看 `hits`、`sounds`、`issues` 和 `cuts`。用 `search.pronunciationClip` 传 `jobId`、`hitId` 与从零开始的 `cut` 下标核验选区。用返回的 `assetId`、`start`、`end` 调用 `audio.export`。起止时间从音轨起点计秒。

`sounds` 中元音和 ん 的 `voicedRun` 与音素都从同一条音轨的起点计秒。稳定段长度为 `1000 × (voicedRun.end - voicedRun.start)` 毫秒，起点偏移为 `1000 × (voicedRun.start - sound.start)` 毫秒。null 表示缺测，辅音没有该字段。`effectiveMs` 单列有效时长，`midi` 为 MIDI 音高，`spread` 为音分。
