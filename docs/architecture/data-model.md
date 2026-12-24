# 哪些资料会一起变化
> 迁移草稿，验收前沿用原开发依据。

判断失效前先列出实际读过的声音、文字、标注版本和选择，再追索引与呈现。正式结构以[增量迁移](../../core/ottosmasher/store/migrations)为准。下表只列定位用的关键列，不可用它生成 DDL。枚举存稳定内部值，界面按语言翻译。文件快照、测量身份、导出内容摘要分别用于不同目的。

## 从来源到资产

原素材及其流记录来源，sound_asset 定义逻辑声音与时间轴，asset_storage 说明哪一段如今由哪个文件提供。独立化更换可读介质，不能重写旧时间基准。文件路径、逻辑 ID、播放句柄不可互换。

| 表 | 关键字段 | 说明 |
|---|---|---|
| `source` | id, path, path_key, import_root, root_id, rel_path（原素材文件夹里的相对路径）, file_snapshot, duration, work, episode, source_type, original_bpm（可空）, subtitle_path, default_audio_stream, media_state(`available`/`released`), visual_binding_id, version | 原片（可以是视频、长音频或很短的纯音频）。`media_state=released` 是删除原片后保留独立化采样的“媒体已释放的原片”。列表按作品分组、默认折叠 |
| `source_stream` | source_id, kind(audio/video), ordinal（第几条音频/视频流）, container_index, codec, sample_rate, channels, bit_depth, language, title, start_time, duration, is_attached_pic | 封面图不算视频；音轨按“第几条音频流”选择（R22.2） |

**文件快照**（取代内容指纹，所有者 2026-10-06）：大小 + 修改时间 + 流签名（各音频/视频流的编解码、采样率、声道、时长）。不读文件内容、不算哈希。

等价换源：Core 用文件预览的版本与快照核对确认请求，在一个事务里更新原素材路径与流元数据、原容器音轨的物理文件快照。容器内已有的序号、资产 ID、时间窗口不动。外挂整轨用独立的外部 `media_file` 和恒等映射。

| 表 | 关键字段 | 说明 |
|---|---|---|
| `sound_asset` | id, source_id, origin(`stream`/`external_track`/`separation`/`flatten`/`reimport`), media_file_id, stream_ordinal, duration, mapping（控制点数组）, input_asset_id, input_start, input_end, stem_name（原样大小写）, production（操作、参数、模型身份/指纹、算法版本）, language, reimport_id, from_separation, content_id | 不可变。声音的测量（F0、单音指标）按“资产 + 音频流”共享（同一资产内覆盖所需区间即可复用；不同资产不共享）；音素组按声音内容和原片时钟关联，同源人声轨可共享，每次测量版本归测量轨。`input_asset_id` 等构成**加工链**（`core/lineage.py`：详情区「加工链」、「返回原素材」换到的整轨 = 沿链往上第一条整轨）。建资产时由触发器从输入资产抄下两件事（迁移 0015）：`reimport_id` = 从哪个回导成品来的（回导成品 = 自己），`from_separation` = 是不是从分离声部来的 |
| `asset_storage` | asset_id, range_start, range_end, media_file_id, kind(`primary`/`materialized_slice`) | 资产的**物理存储**。正常只有一条 primary；独立化时增加覆盖采样区间的无损切片。这是“显式存储迁移”：只改位置/编码，不改时间关系 |
| `media_file` | id, path（工作区相对或绝对）, location(`external`/`library`), file_snapshot, format, sample_rate, frames, encode_manifest | 原片文件、库内音轨、回导文件、物化切片 |
| `asset_role` | asset_id, role(`vocal`/`sfx`), state(`on`/`removed_by_user`) | 角色集合；“用户显式移除”单独记，系统不再加回（R2.5） |
| `default_track` | source_id, role, asset_id | 每原片每角色最多一条；写入时校验“完整覆盖且未变速（容差 20 ms）” |

## 文本、采样、标注

台词段、音效提示、区段标签与 OP/ED 都在原片时钟。译文在 translation_set / translation_cue，segment_translation 依当前时间动态关联。说话人由段经人声角色参与有效标签。采样绑定一条声音的连续局部区间，通过[映射](time-mapping.md)对照原片范围。候选跟随段，实体保留明确选择，列表读取 active_sample 过滤退役项。

sample 记录资产、选区、判定区间、性质与人工标记。sample_tag 保存本地选择，sample_effective_tag 汇集来源和本地标签。继承条件按段、角色和判定区间求值，勿把物化的有效标签当成全部由用户写入。详见[采样](../features/samples.md)与[标签](../features/sample-library.md)。

等价换源后的 `media_file.measurement_snapshot` 保留首次换源前的逻辑测量身份。F0 与单音指标继续按该身份读取，物理快照仍用于实际文件校验、波形、缩略图和导出。采样音素归属原素材时钟。这里的等价关系由用户显式确认。

| 表 / 文件 | 关键字段 | 说明 |
|---|---|---|
| `measure_run` | id, kind(`alignment`/`f0`/`acoustic`), owner_type(`asset_text`/`asset`/`sample`), owner_id, asset_id, range_start、range_end（目标）, span_start/span_end（首个到末个非停顿音素，迁移 0011）, inputs（语言、文本与来源、句名、辞典版本、前端版本、模型身份与指纹、目标区间、窗口、容差、音频身份、设备）, status(`ok`/`failed`/`cancelled`/`stale`), manual(bool), result（对齐结果；F0 指向文件）, created_at | 不可变版本 |
| `phoneme_group` | id, source_id, content_id, seed_segment_id（可空）, enabled, lo, hi, removed_version | 0023 建组，0024 将旧 `segment_id` 改名。来源与声音的唯一键只用于普通重测去重。独立选区无来源句。触发器维护采用版本的首末非停顿音素范围（原片秒，旧数据缺跨度时取原测量目标）。 |
| `phoneme_group_segment` | group_id, segment_id（联合主键） | 0024 回填已知来源，建组时自动关联原句。限制同一原素材。`phoneme_links` 只读未删除的台词。 |
| `measure_head` | owner_type, owner_id, kind, run_id, version | 对齐仍用 `asset_text`，`owner_id` 为不透明的组 ID。切换、手修和停用均检查并递增组版本，停用不删除头。`phoneme_current` 连接组、头和成功测量，读取采用版本须限定 `enabled=1`。 |
| `Data/Measurements/f0/<asset_id>/<身份>/` | 每 60 秒一段 `<段号>.npy`（6000×3：F0、置信度、能量，float32 逐帧无损，两侧各 1 秒上下文推理）+ `manifest.json` | 按资产共享；身份 = 文件快照 + 音频流 + 存储窗口 + 映射 + 模型与算法版本（`models/f0store.py`）；只测用到且没测过的段；测量记录 kind=f0、归属 asset |

音素组保存实际声音标注，台词通过多对多链接使用组。来源台词、现有关联和当前采用版本不能混用。改轴后核对关联，不删除测量历史。音高帧、对齐和手修视为资料。收藏保留实际声音、切点和用途，训练条目另外管理转写及选材，见[活字声库](../features/voice-library.md)。

## 重建与快照

| 表 | 内容 | 失效条件 |
|---|---|---|
| （节奏视图） | 不落库：详情区的节奏视图在 Core 内存里按身份缓存（`core/rhythm.py`），检索用的逐块属性在 `speech_index` | — |
| `speech_index`（迁移 0008） | 每采样一行：失效键 + msgpack（逐块属性按列：起音、结束、前导辅音开始、首元音、前导辅音、MIDI 中位数、波动、覆盖率、走势、相对音高、相对响度、强度、持续终点、角色（产生该块的那一段的说话人）、停顿段号、语段号；整句与各语段的占格、停顿、切口、窗口）。由「准备检索索引」任务构建（`jobs/search.py`，只读、进程池并行），采纳时核对失效键 | 失效键全部来自数据库（`core/search_index.py::speech_keys`：采样范围、判定区间与节奏参数、读到的段〔区间、文本、说话人〕与各段用的分析版本〔`units.reads_sql`〕、区段标签、F0 测量头、存储签名与文件快照、惩罚度、算法版本）；改名、星标、普通标签不失效（R14.14）；采样删除级联 |
| `acoustic_metric`（迁移 0009） | 每采样一行单音指标（JSON）；有效 = 资产、范围、存储签名、算法版本都等于现在的（SQL 里核对，筛选直接分页） | 内容变了失效 |
| `Data/Cache/` 文件 | 波形峰值金字塔、缩略图、帧索引、卡拍试听渲染、Studio 模型列表（临时解码 PCM 走管道、不落盘） | 可清理 |

| 表 | 关键字段 | 说明 |
|---|---|---|
| `result_set` | id, kind(`speech`/`pitch`/`pronunciation`), created_at, title, query, scope_snapshot（标签条件（分面和高级表达式）、查找栏文字与临时条件，以及当时选用的筛选器内容）, params（含 BPM）, stats（后端耗时、缺少有效分析计数、是否截断）, ui_state（激活、页码、选中、滚动）, closed | 固定结果；重启后恢复不重搜 |
| `result_member` | result_id, rank, sample_id 或 (asset_id, 原片模式), binding_snapshot（asset_id/start/end/分析版本/索引版本）, hits（每处命中：区间、证据、方案、分数） | 固定排名。不同检索核对的字段不同，发音核对索引键，节奏绑定快照未覆盖全部人工占格，见 [L103](../ROADMAP.md) |
| `segment_search`（迁移 0014） | segment_id, text, dict_version, norm, reading | 文字搜索：段的规范化原文与平假名读音（pyopenjtalk-plus + 用户辞典，不经 tsqyomi）；可重建，检索前补齐过期行、资料变化后在后台补 |
| `saved_filter` | id, name, conditions（**只有标签条件**：分面〔作品、类型、人物、音高、其他标签〕+ 可选的标签表达式；所有者 2026-10-06：文字不能进筛选器，筛选器只放标签）, sort_order, version | 范围栏上的命名预设 |

临时候选和反查的次序、范围和依据随页签保留。固定结果记录原始范围、命中与查询参数；页内筛选和重新查询有不同的生命周期。sample_usage 记录使用，export_origin 记录交接来源与映射，兼容旧行缺信息，见[导出与反查](../features/export.md)。

## 编辑与任务

| 表 | 关键字段 | 说明 |
|---|---|---|
| `edit` | id, seq, created_at, label_code, label_args, undo_of, undone_by；逐项变更在 edit_change（entity、entity_id、op、before、after、version_before、version_after） | 统一编辑通道；没有重做 |
| `job` | id, kind, channel(`model`/`light`), status(`queued`/`running`/`succeeded`/`failed`/`cancelled`/`interrupted`), params（提交时冻结的业务输入）, device（冻结）, progress（阶段、done/total、消息码）, error（码 + 参数 + 日志路径）, affects（原片/采样 ID）, result, retry_of, items_total/ok/failed, background, promote_seq | 先持久化再执行（R19.1）；批量任务的逐条结果在 `job_item` |
| `job_item` | job_id, idx, target, status, error, result_ref | 批量语音分析/批量拉平的结果表，可只重跑失败项 |
| `export_file` | stable_key, path, kind(wav/drag-wav/video/drag-video/reaper_wav/manifest), size, mtime_ns, sha256, created_at | 交付路径登记、拖出复用与清理核对 |
| `visual_binding` | id, owner_type(source/sample), mode(`sync`/`image`/`loop`/`materialized_clip`), media_file_id, clip_offset, version | 采样 > 原片 > 原片自带视频流 |
| `user_dictionary` | version, source_text, compiled_path, created_at | 全局一份；编译成功才原子启用 |
| `setting` | key, value, version | 走编辑通道（可撤销）；只作用于之后的操作 |
| `ui_state` | window, page, key, value | 重启恢复（勾选集合不恢复）。顶栏的当前项目和桌面自动加入开关存在 `main/shell` 的 `currentProject`、`projectAutoJoin`。`workflow.context` 向 CLI 提供项目和 BPM 的只读快照 |
| `model_probe` | model, file_sha, device_setting, status, ep_node_counts, error, tested_at | “文件就位 / 运行库可加载 / 实测通过”分开记 |

核对表关系时用[升级测试](../../core/tests/unit/test_db.py)、[候选回归](../../core/tests/unit/test_subtitle_candidates.py)、[标注服务](../../core/tests/unit/test_speech_service.py)和[索引](../../core/tests/unit/test_search_index.py)。
