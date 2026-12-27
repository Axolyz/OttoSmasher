# 导出

主采样库的正式导出可传顶层 directory 绝对路径，默认写入 Library/Exports/日期。按 target.kind 选择对象，区间从音轨起点计秒。每次独立写入。onConflict 默认 error，另有 skip、number、replace。仅在明确允许覆盖时使用 replace。跳过时检查 skipped，不能把同名旧文件当作新结果。批量可用 `exports.batch`，逐条返回 sampleId、status（written、skipped、failed）、path 和 error。

| 用途 | 命令 |
|---|---|
| 整条采样卡拍 | `audio.export {"target":{"kind":"sample","id":"s","version":"stretched","plan":"near_fast"}}` |
| 按区间自动命名，可指定 content | `audio.export {"target":{"kind":"range","assetId":"a","start":1,"end":2}}` |
| 手动命名，可指定 directory | `audio.export {"target":{"kind":"named","assetId":"a","start":1,"end":2,"content":"clip","track":"mix"}}` |
| 按检索证据试听 | `audio.render {"target":{"kind":"hit","resultId":"r","rank":0,"index":0,"version":"stretched"},"sound":"voice"}` |
| 音乐保音高变速，需原曲 BPM | `audio.export {"target":{"kind":"music","id":"s","targetBpm":120}}` |
| 视频 | `video.export {"target":{"kind":"sample","id":"s","version":"original"}} --wait` |

`audio.export` 返回 path、reused、range、sampleRate、frames 和 mapping（文件秒到原片秒）。匹配片段使用 hit，version 可选 original 或 stretched，scope 默认为 fragment，节奏匹配片段可用 plan 导出完整语段或整句。`reaper.template` 的匹配片段引用仍用 wholePlan。批量 `exports.samples` 传 ids 与可选的 versions，返回路径数组。`rhythm.bpm` 只读，全局 BPM 由用户设置。

`video.export` 接受 sample、hit 或 range。缺少画面先绑定。卡拍版 picture 可用 synced 或 original（另存卡拍 WAV）。复用时直接读 path，等待新任务后读 video.path，也可以在任务结果中查找。

`audio.export`、`exports.samples`、`voiceLibrary.exportWav` 和 `exports.render` 仅拖出时传 dragOut 为 true，省略 directory，新 WAV 写入 Library/DragOut/Audio，拖出视频写入 Library/DragOut/Video。`exports.render` 用 key 与 content 复制试听文件，`playback.retainRender` 保护最近的渲染，传 null 解除。

用 `storage.cleanDragOut` 单独清理已登记的拖出文件。media 为 audio（默认）或 video。请先将媒体收集到 DAW 或视频工程并保存，应用不会检查外部引用。查看 `storage.report` 核对数量和大小。默认移到系统废纸篓。

使用 `storage.outputFolder {"area":"exports"}` 或 area 为 reaper 可按需创建并返回目录。遇到同名文件时请先检查，应用不会删除它。

素材反查（Beta）每次最多核验 256 MiB 的文件内容。超出额度的文件按名称查询。exact 只描述时间精度，来源请另查 evidence。

`materials.lookup` 接收 paths 数组或 text。读 WAV、文件夹、RPP 和 HSHP，按路径去重，包含所有 take。rows 含 input、evidence、candidates，每项返回当前 sampleId 或原片 sourceId 和原片秒 start、end。检查 errors、online、歧义和 conflict。digest 表示文件与本地索引一致。embedded 表示已校验 WAV 的 OT1 信息和内容，改名和清索引后仍可用。可检查 exportId、originalSampleId、originalAssetId、segmentId 及原片秒 sampleRange。操作使用当前 sampleId。同名、短码和旧记录须核对，不要仅按时间换到其他音轨。用 `desktop.action` 展示候选。
每行 uses 保留全部引用。候选的 segments 按原片秒 start/end 分组，precision 为 exact（实际区间）、export（导出范围）、sample 或 source。`localStart`/`localEnd` 从音轨起点计秒，仅在 `assetId` 一致时使用。每段 uses 保留 project、track、item、take、工程秒 position 和 duration、文件秒 fileStart/fileEnd 以及回退原因 reason。
片段可用时，给 `audio.export` 或 `video.export` 的 target 传 kind=range、sampleId、assetId，并用 localStart/localEnd 填 start/end。视频用同步画面，version 选 original、stretched（当前方案）或 project。project 还需从一次精确引用取 duration 作为 targetDuration（秒），只做整体变速。

`video.export` 默认正式导出，`delivery` 的 drag 和 group 供桌面交接。`shared` 为真表示复用在途编码任务，勿随意取消。`audio.export` 导出 range 时可提供同一音轨上的 `sampleId` 以记录来源。
