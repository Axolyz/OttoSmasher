# 采样：建立、语音分析、标签、查找

整季检索先复用已有采样。需要让台词随库内字幕变化时，在用户指定的范围开启字幕候选。先用 `sources.get` 核对原素材的 `version` 和 `subtitle_candidates`。开关默认关闭，开启时记录当时的默认人声轨和字幕留白。需先导入台词、设置默认人声轨。通过 `edits.apply` 对 `source` 发带版本的编辑，字段为 `{"subtitle_candidates":true}`。不必再把全部台词创建为普通采样。语音分析按需另行提交。

`samples.list` 返回的 `subtitle_candidate` 为真时，可以直接检索和试听。候选会随台词改变，旧匹配结果失效时重新查询。只保存选中的片段。打星或直接给采样加标签会将其就地保存。仅保存时，对 `sample` 发带版本的编辑，字段为 `{"candidate_state":0}`。关闭原素材的开关会移除未保存的候选，已保存的区间保留。

## 读台词

```sh
otto call textLayer.list '{"sourceId": "<id>"}'
```
`segments[]` 有 `id`、`text`、`speakers`、`start`/`end`（原素材秒）、`oped`（在 OP/ED 里）、`analysis`、`usedBy`
（已有几个采样读它）。要哪些台词由你自己判断（例如“这句在说游戏”）。
用 `samples.list {"text": "..."}` 搜名称、备注、原句、读音和已开启检索的译文。开启显示时，`samples.get`、`samples.list`、`samples.rows` 和 `textLayer.list` 的台词段有匹配时返回 `translations`。采样按判定区间读取相交原句，跨句时按译文记录去重。即使只截取一个音，译文也描述整句。

## 从选中的段建采样

需要直接创建固定区间、且没有可复用的采样或候选时再用。

```sh
otto call samples.plan '{"from": {"kind": "segments", "sourceId": "<id>", "ids": ["<段ID>", ...], "track": "default"}}'
```
计划里有 `token`、`missingDefault`（原素材还缺的默认轨——先设好）、以及 `items[]`（`key`、
`name`（= 台词）、`nature`、`status`）。只有 `status: "pending"` 的能建（`oped`、`no-name`、`out-of-track` 不能）。

```sh
otto call samples.createPlanned '{"from": <同样的 from>, "token": "<token>", "keys": ["<key>", ...], "nature": "speech"}'
```
返回新采样的 `ids`。`overrides` 可以给单条设置名称或采样自身的标签，例如 `{"<key>": {"name": "...", "localTags": ["project:demo"]}}`。标签与采样在同一事务中保存。
其他来源：`kind: "whole"`（整个原素材，`sourceIds`）、`"hints"`（音效提示）、`"selection"`
（`assetId`、`start`、`end`，从音轨起点计秒），或者直接建一段：`samples.create {"assetId", "start", "end"}`。

## 语音分析

```sh
otto call speech.preview '{"entry": "samples", "ids": ["<sampleId>", ...]}'   # 要分析 / 已有结果 / 无法处理及原因
otto call speech.submit  '{"entry": "samples", "ids": [...]}' --wait
otto call speech.results '{"jobId": "<job>"}'
```
台词分析默认跳过仍适用的结果，`rerunFresh: true` 强制重测。`speech.preview` 和 `speech.submit` 用 `segments` 时，`readerAssetId` 按读取轨选择测量轨，显式 `assetId` 优先。`speech.sample` 按判定区间读采用的发音，`unmatchedSegments` 是待核对的台词。`boundaryFit` 为空时查看 `review`，标注可能仍可用。`extended` 要检查新增声音。

以下示例展示独立建组、查询、停用和恢复。实际写入使用最新返回的 `unitId`、`runId` 和 `version`。

```sh
otto call speech.annotate '{"assetId":"<track>","start":1.1,"end":1.6,"text":"えっ"}' --wait
otto call speech.groups '{"assetId":"<track>","start":1.1,"end":1.6}'
otto call speech.archive '{"unitId":"<group>","version":1}'
otto call speech.switchHead '{"unitId":"<group>","runId":"<run>","version":2,"checkConflict":true}'
```

`speech.annotate` 用本轨秒和日语文字创建独立组，成功后直接采用，不建台词。`speech.groups` 按发音或原目标与选区相交查询，返回原片秒。改句后重测成功会自动更新模型版本。只保护当前手修，切回模型后历史手修不影响更新。`speech.saveManual` 传读取轨 `assetId` 和本轨时间。停用可解除重复发音冲突。版本冲突后重新读取。

`originSegmentId` 是最初来源。`segmentIds` 是当前关联，恰好一条才有非空 `segmentId`。拆合后 `review=linked` 表示沿用原标注，新句重测有其他组在用时先留候选。`active` 表示采用中。切换或停用前先读最新的组版本。

`speech.preview.candidates` 是 `fresh` 中已有相同输入候选、尚未采用的数量。新任务的 `speech.results` 成功项返回 `runId`，`candidateReason` 为空表示当时已采用，否则说明保留候选的原因。跳过已有候选时为 `existing`。查现状用 `speech.groups` 的 `active`、`headRunId` 和 `archived`。停用后仍保留头，选区外的头可能不在列表里。`speech.switchHead` 传 `checkConflict:true` 时，跨组发音重叠返回 `speech-group-overlap` 和原片秒，不写入。确认仍要采用可传 false（兼容默认值）。

分析完成后应用会在后台准备检索索引（事件 `search.coverage`）。

## 打标签

```sh
otto call samples.batchEdit '{"ids": [...], "fields": {"addTags": ["topic:game"]}}'   # 预览，不写入
otto call edits.apply '{"batch": <预览里的 batch>}'
```
`fields` 还能设 `name`、`nature`、`starred`、`rating`、`removeTags`。查看采样的有效标签：`tags.ofSamples {"ids"}`。
全局改名或移除一个标签：`tags.globalPlan` → `edits.apply`。

## 找采样

`samples.ids`（所有匹配的 ID）与 `samples.list`（分页，`limit`/`offset`、`sort`）用同一套条件：
`natures`、`starred`、`text`、`sourceId`、`expr`（主表达式）、`tags: {"facets": [{"facet": "other", "values": ["topic:game"]}], "expr": "..."}`。
例：`otto call samples.ids '{"tags": {"expr": "topic:game AND character:*"}}'`。
用 `tags.facets` 查看标签与采样数。传 `resultId` 限定到固定采样结果，或传 `orderedIds` 限定到指定采样，省略时统计全库。
只查某个项目时，传 `projectTag: "project:dil"`，匹配采样自身的完整标签。

## 把成品加入项目

从 `otto call workflow.context` 读取当前项目与完整的 `projectTag`。Agent 新建的采样默认不加入项目，桌面自动加入开关只控制手动操作。用户明确要求加入当前项目时，给 `samples.create` 或 `samples.createPlanned` 显式传 `useCurrentProject: true`。按计划建采样时，这个选项作用于全部选中的键。应用在创建时读取项目，没选项目会在写入前报错 `current-project-unset`。

如果要让一批操作始终归属同一个项目，开始时记下完整标签，给 `samples.create` 传 `localTags`，或给 `samples.createPlanned` 的选定条目传 `overrides[key].localTags`。给已经存在的采样加入项目时，用 `samples.batchEdit` 的 `addTags`，再应用返回的批次。

## 筛选与创建物

列表用 rows/total/offset，允许的 sort 为 created、name、source、duration、rating、used。`samples.ids` 与列表共用过滤器，createdBySession 可查某个会话创建的采样。不要把 samples.list 的过滤器再包进 scope；search 与 metrics 的范围才用 scope。`samples.metrics {"ids"}` 只读取已有指标，逐个返回 ready/stale/missing，不会启动测量。

已有采样用相关范围和来源判断后复用；新建不可撤销。局部采样读到 partial 分析可能是有意截取，并不必然是错误。


## 已缓存的声学指标

`samples.metrics {"ids": [...]}` 读取现有指标，每个采样带 ready/stale/missing 状态。缺失的测量用 metrics.prepare 计算，尚无测量值的字段保持 null。采样的音高曲线用 measure.f0 读取采样在音轨上对应的区间，列表的 glyphs 显示语音形状。

spectrum.get 返回 data 字节、scale、nyquist 和每行中心频率 frequencies（Hz），可用来解释 log/mel 行。列表 sort 接受 created / name / source / duration / rating / used；createdBySession 按创建会话筛选，samples.ids 也支持。同名的轨道或采样用 ID 区分。

`samples.list` 可传 `direction` 为 `asc` 或 `desc`。`used` 按最近使用排，未知值始终在末尾。正式导出计入使用，准备拖出文件不计入。
