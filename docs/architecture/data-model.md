# 哪些资料会一起变化

接手一处变更，先沿着 **原素材 → 音轨 → 采样** 找到实际声音。再分别核对标注、测量、索引、固定结果和已经交付的文件。它们各有自己的有效条件。表中只列定位字段，完整定义以[增量迁移](../../core/ottosmasher/store/migrations)为准。枚举用稳定内部值，显示时再翻译。

## 按改动查影响

| 改动 | 先查什么 | 哪些资料另有依据 |
|---|---|---|
| [改默认人声轨](../features/sources.md#三种容易混淆的换轨) | 后续默认取材和测量选轨 | 已保存的采样仍使用原先的音轨。已开启的[字幕候选](../features/samples.md#按字幕选材)还记着开启时的轨和留白 |
| [确认等价替换](../features/sources.md#找回等价替换与删除) | 核对预览令牌、流序号和新文件快照，复查波形与导出 | [测量身份](#从来源到资产)保留。再次拖出要核对新文件，不能仅凭音轨 ID 复用旧输出 |
| 改字、改轴、拆合台词 | 复查关联、继承标签、候选是否刷新，以及沿用字幕的[训练语料](../features/voice-library.md#直接导出训练语料) | 正式采样的声音范围保留。已采用标注仍在组上，[收藏](../features/voice-library.md#收藏独立于发现它的标注)另有音源和切点 |
| 缩短[判定区间](../features/samples.md#有三个范围) | 核对标签、读到的音素组和节奏索引 | 声音选区没变。[发音检索](../features/pronunciation-search.md#先看命中资格)仍按完整采样选组，旧结果是否有效还要核对索引键 |
| [重测或手修](../features/speech-analysis.md#复用候选与手修) | 先看测量是否被采用，再查哪些采样实际读到这个组 | 只留候选不会切换当前头。更换采用版本后核对人工节奏编辑、索引和旧命中。任务当时的登记结果保留 |
| 手动调整时值或切分 | 检查该采样的节奏参数、准备状态和[旧命中](../features/rhythm-search.md#固定结果与重放) | 跨采样共享的音素组不随之改写。固定页保留排名不保证能取用 |
| 删除音轨或释放媒体 | 先按[删除预览](../features/sources.md#删除音轨还是释放原素材)检查引用、在途任务和独立切片 | [直接删除测量轨](../../core/tests/unit/test_timeline_phonemes.py)会移除该轨的测量版本。[保留独立采样并释放媒体](../features/samples.md#外部回导与释放媒体)能保留标注，即使原测量轨只剩记录。收藏本身不提供媒体副本 |

## 从来源到资产

界面上的一条音轨在库里对应一条**声音资产**记录（`sound_asset`）。`assetId` 标识这条音轨。采样独立化后，同一条音轨可以从原文件或独立切片读取，音轨 ID 和时间轴都不变。查实际读取的文件时，还要看 `asset_storage` 覆盖的区间。

| 需要定位 | 表和关键字段 | 读取规则 |
|---|---|---|
| 原素材 | `source` 的 `id`、`path`、`path_key`、`root_id`、`rel_path`、`media_state` | 视频、长音频或短音频均可登记。`released` 仍有原素材身份，先查保留下来的独立采样 |
| 容器里的流 | `source_stream` 的 `source_id`、`kind`、`ordinal`、`container_index` | 按第几条音频流选择。封面图不算视频 |
| 逻辑声音 | `sound_asset` 的 `id`、`source_id`、`origin`、`stream_ordinal`、`content_id`、`mapping` | 通过[映射](time-mapping.md)在音轨局部时间和原片时间之间换算（单位为秒）。独立化不重写时间轴 |
| 实际读取位置 | `asset_storage` 的 `asset_id`、`range_start`、`range_end`、`media_file_id`、`kind` | 按覆盖范围找主存储 `primary` 或独立无损切片 `materialized_slice` |
| 文件 | `media_file` 的 `path`、`location`、`file_snapshot`、`measurement_snapshot` | 外部文件和库内文件的[删除权限](storage.md)不同。外挂整轨有自己的外部文件和恒等映射 |
| 音轨用途 | `asset_role` 的 `role`、`state` 和 `default_track` 的 `source_id`、`role`、`asset_id` | 人声和音效可兼任，明确取消的用途不自动加回。每个原素材每种用途至多一条默认轨，需完整、未变速，容差 20 ms |

**查加工来源。** `sound_asset.origin` 区分容器流、外挂、分离、拉平和回导。`input_asset_id` 与输入起止记录上一步，`production` 保存参数和模型、算法身份，`stem_name` 保留原大小写。[返回原素材](../../core/ottosmasher/core/lineage.py)沿链往上找第一条整轨。迁移 0015 的触发器沿链传递回导来源 `reimport_id` 和分离标志 `from_separation`，回导成品本身指向自己。

**查替换后的身份。** 文件快照记录大小、修改时间和流签名，不读完整文件计算内容摘要（2026-10-06）。用户确认等价替换后，Core 在同一事务内更新路径、流元数据和物理快照，保留已有音轨 ID、流序号和时间窗口。首次替换前的逻辑快照保存在 `measurement_snapshot`，供 F0 和单音指标继续读取。文件校验、波形、缩略图与导出看当前文件。复核见[换源测试](../../core/tests/unit/test_sources.py)。

## 文本、采样、标注

台词段、音效提示与 OP/ED 都用原片秒。[区段标签](../features/sample-library.md#有效标签从哪里来)按原片或音轨用途标注时也用原片秒。只标一条音轨时，`range_tag.scope_asset_id` 指向该轨，起止用该轨的局部秒。参考译文在 `translation_set` 和 `translation_cue`，`segment_translation` 随当前时间关联。查一条采样时按下列顺序定位。

1. **实际声音**。`sample.asset_id` 和局部秒 `[start, end)` 确定播放范围，`src_start`、`src_end` 为对应的原片秒。列表通过 `active_sample` 排除退役候选。
2. **读取范围**。`tag_judge_start`、`tag_judge_end` 是判定区间。`sample_tag` 只含本地选择，`sample_effective_tag` 还汇入[继承标签](../features/sample-library.md#有效标签从哪里来)。核对音轨用途、说话人和来源后再解释命中。
3. **采用的声音标注**。查相同 `content_id` 上实际读到的音素组。区分最初从哪句创建、现在关联哪些句、当前使用哪次测量。手修和对齐历史均属资料。

| 问题 | 数据位置 | 核对方法 |
|---|---|---|
| 最初从哪来 | `phoneme_group` 的 `seed_segment_id`、`content_id`、`enabled`、`lo`、`hi` | 0023 建组，0024 将旧 `segment_id` 改名。独立选区无来源句。来源与声音的唯一键用于普通重测去重 |
| 现在关联谁 | `phoneme_group_segment` 的 `group_id` 与 `segment_id` | 同一原素材内多对多，建组时关联原句。`phoneme_links` 只读未删除的句 |
| 哪个版本生效 | `measure_head` 的 `owner_type`、`owner_id`、`kind`、`run_id`、`version` | 对齐沿用 `asset_text`，所有者 ID 是组 ID。手修、切换和停用核对并递增版本。停用保留头，查 `phoneme_current` 还要限定 `enabled=1` |
| 这次测了什么 | `measure_run` 的 `asset_id`、`inputs`、`status`、`manual`、`result` | 版本记录测量轨和输入快照。目标区间看 `range_start` 和 `range_end`，实际非停顿发音跨度看 `span_start` 和 `span_end`。触发器据采用版本更新组的原片秒范围，旧数据缺跨度时取测量目标 |

### 哪些测量可以复用

- **音素组**按声音内容和原片时钟关联。同源人声轨可以共享组，测量版本仍归各自的轨。见[读取与删除](../features/speech-analysis.md#读取共享和生命周期)。
- **音高帧**按音轨 ID 和测量身份复用已覆盖的分段。身份取决于文件快照、音频流、存储窗口、映射、模型与算法版本。测量记录关联音轨，`kind=f0`。[测量文件](../../core/ottosmasher/models/f0store.py)在 `Data/Measurements/f0/<音轨ID>/<测量身份>/`，每 60 秒一段，最多 6000 帧，每帧保存 float32 的 F0、置信度与能量。段文件和 `manifest.json` 需保留，推理上下文见[共享测量](../features/pitch.md#fcpe-共享测量)。
- **单音指标**按采样保存。`acoustic_metric` 每个采样一行，[读取和筛选](../../core/ottosmasher/core/acoustic.py)还要匹配音轨 ID、选区、存储签名及算法版本。两个采样即使共用 F0，也要各自查指标。

## 重建与快照

### 准备新检索

详情区的[节奏视图](../../core/ottosmasher/core/rhythm.py)在内存中缓存。检索用 `speech_index`，按采样保存输入键、状态、失败原因及数据。先查[覆盖统计](../features/speech-analysis.md#已分析却不计入可检索范围)，再判断需要对齐、准备索引还是调整查询。

[准备任务](../../core/ottosmasher/jobs/search.py)可用只读进程池构建索引。成功行以 [MessagePack](../../core/ottosmasher/algo/speech_search.py) 按列保存逐块属性、音素成员、停顿段与语段编号，并记录停顿、切口、窗口、采样率、整句和各语段的相对时值。人物由采样标签、关联说话人与区段共同判断。采样删除时索引级联删除。

[采纳时](../../core/ottosmasher/core/search_index.py)重新计算 `speech_keys`，只写入输入仍匹配的行。检查失效原因时分三组看。

- **采样与标注**。音轨 ID、选区、判定区间、节奏参数，以及 [reads_sql](../../core/ottosmasher/core/units.py) 读到的组、采用版本和关联说话人。旧组签名中的句子时间与文字取测量快照。
- **属性与存储**。人物标签、音轨用途、相关区段标签摘要、存储签名与原素材文件快照。F0 看测量身份和采样所需分段的覆盖，补测同一身份下范围外的分段不会单独使它失效。
- **计算参数**。算法与格式版本、时值复杂度惩罚。改名、星标和普通标签不改变输入键，见[索引回归](../../core/tests/unit/test_search_index.py)。

批量核对时，每批按音轨读取一次共用资料。根据当前声音内容中最长的启用音素组，跳过不可能与选区相交的更早记录，仍按原有的严格相交条件和组顺序生成签名。单条查询直接查区间。两种路径的输入键和重放依据必须一致，判定区间与完整采样范围分别核对。

### 取用已有结果

`result_set` 保存查询、原始范围、参数、统计和页面状态。`result_member` 按原排名保存成员、各处命中及 `binding_snapshot`。重启恢复固定页不会重搜。[页内筛选](../features/sample-library.md#四种标签页)只改变显示，取用时由[结果服务](../../core/ottosmasher/core/search.py)逐项核对。

| 采样结果 | 核对音轨与选区后还查什么 |
|---|---|
| [节奏](../features/rhythm-search.md#固定结果与重放) | 实际读到的分析和逐采样节奏参数。新查询需要重建索引时，原命中仍可能有效 |
| [发音](../features/pronunciation-search.md#先看命中资格) | 按完整采样选组计算的索引键。使用 `full_range=True` 时，键中仍有判定区间和节奏参数 |
| [音高](../features/pitch.md#完整检索与排名) | 采样范围的 F0 身份。整轨模式的成员按音轨 ID 定位，不能直接套用采样判断 |

**对照同一条采样的两种旧命中。** 假设开始时两页都能取用，每次只改一项，其余输入不变。这里的“有效”只表示旧命中能取用，不预测新查询是否还会找到它。

| 单独改动 | 节奏页 | 发音页 |
|---|---|---|
| 直接给采样加普通标签，不含人物标签 | 有效 | 有效 |
| 手动调整时值 | 失效 | 失效 |
| 缩判定区间，读到的组、版本和说话人都没变 | 有效 | 失效 |
| 重测只留候选，测量身份和覆盖也没变 | 有效 | 有效 |

重测还可能[同时补测 F0](../../core/ottosmasher/core/speech.py)。如果身份或本范围所需分段的覆盖变化，须另查发音页的键。检索期间改动再撤销时，核对[节奏分片实际读到的索引](../../core/tests/unit/test_search_service.py)和[发音扫描时跳过的成员](../../core/ottosmasher/core/voice_library_search.py)。撤销不能补回没写入结果的命中。

### 文字和筛选条件

`segment_search` 是按辞典版本准备的文字索引，保存规范化原文及平假名读音（pyopenjtalk-plus，不经 tsqyomi）。`saved_filter` 只保存标签分面和表达式，不含查找文字（2026-10-06）。

### 离开结果页后

- [活字声库](../features/voice-library.md#收藏独立于发现它的标注)用 `voice_library_role` 和 `voice_library_entry` 管理声库与录音。旧语料项目另查 `voicebank_project`、`voicebank_revision`。
- `sample_usage` 记录使用时间，`export_origin` 记录交接来源及映射。旧行缺证据时按[反查规则](../features/export.md#反向搜索采样beta)核对。
- `Data/Cache/` 中的波形、缩略图、帧索引与渲染可以重建。实际清理前仍要查[文件归属和占用](storage.md)。

## 编辑与任务

| 表 | 关键字段 | 说明 |
|---|---|---|
| `edit`、`edit_change` | `seq`、`undo_of`、`undone_by`。逐项查实体 ID、操作、变更前后的值与版本 | [同一批编辑](tasks.md#编辑事务)一起应用。撤销要核对当前状态，没有重做 |
| `job` | `kind`、`channel`、`status`、`params`、`device`、`affects`、`progress`、`error`、`result`、`retry_of` | [先登记再执行](tasks.md#队列与采纳)。核对提交时的参数与设备、模型或轻量通道、后台标志和重试来源 |
| `job_item` | `job_id`、`idx`、`target`、`status`、`error`、`result_ref` | 批量语音分析和拉平逐项看失败与登记结果，不能仅凭任务总状态判断每一项 |
| `export_file` | stable_key, path, kind(wav/drag-wav/video/drag-video/reaper_wav/manifest), size, mtime_ns, sha256, created_at | 交付路径登记、拖出复用与清理核对 |
| `visual_binding` | id, owner_type(source/sample), mode(`sync`/`image`/`loop`/`materialized_clip`), media_file_id, clip_offset, version | 采样 > 原片 > 原片自带视频流 |
| `user_dictionary` | version, source_text, compiled_path, created_at | 全局一份；编译成功才原子启用 |
| `setting` | key, value, version | [设置编辑](tasks.md#改设置时沿哪条路查)与直接保存的工作参数分开。例，[`rhythm.bpm`](../../core/ottosmasher/core/rhythm.py) 重启保留，但不进撤销 |
| `ui_state` | window, page, key, value | 重启恢复（勾选集合不恢复）。顶栏的当前项目和桌面自动加入开关存在 `main/shell` 的 `currentProject`、`projectAutoJoin`。`workflow.context` 向 CLI 提供项目和 BPM 的只读快照 |
| `model_probe` | model, file_sha, device_setting, status, ep_node_counts, error, tested_at | “文件就位 / 运行库可加载 / 实测通过”分开记 |

核对表关系时用[升级测试](../../core/tests/unit/test_db.py)、[候选回归](../../core/tests/unit/test_subtitle_candidates.py)、[标注服务](../../core/tests/unit/test_speech_service.py)和[索引](../../core/tests/unit/test_search_index.py)。
