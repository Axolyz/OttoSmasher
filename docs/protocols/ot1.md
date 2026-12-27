# OT1 主采样库 WAV 交接协议

2026-12-23 · [决定与范围](../DECISIONS.md#10-画面独立化与导出) · [用户操作](../user/how-to.md#导出和交接)

OT1 把三件事分开。采样 ID 指向库里当前那条采样。导出 ID 描述这次写出的声音及其来源和标记。文件名前半段方便人辨认，可随名称、语种和排版变化。兼容性测试见 [test_ot1.py](../../core/tests/unit/test_ot1.py)。

## 从文件名找线索

```text
示例_0.2-0.5s__原混音__OT1-Scccccccc-Raaaaaaaa_62200-62500_E285cf13a4f1c.wav
<可变前缀>__OT1-[S<采样 ID 前 8 位>-]R<原素材 ID 前 8 位>_<原片开始毫秒>-<原片结束毫秒>_E<导出 ID 前 12 位>.wav
```

从末尾解析，方括号表示可省略。ID 为十六进制，写出用小写。起止取映射的首尾原片秒乘 1000 后就近取整，正好一半取偶数。机器部分与扩展名不截断。保留起点前的 L 给无原片映射的局部时钟，当前有映射的文件均用原片毫秒。短码允许单独输入，出现多条候选时保留歧义。只凭文件名不保证找回精确选区。

前缀按内容、处理、人物、出处、音轨排列，缺项或重复可省去。内容优先使用可确定的片段和采样名，无法确定时附相对采样起点的秒数。用 NFC，按 UTF-8 最多 255 字节，自动编号置于机器部分之前。读者不要按前缀分隔符数量推断身份。旧文件仍可按旧键、时间、清单和索引查询。

## WAV 结构

RIFF/WAVE，小端，PCM 24 位交错。单、双声道为 PCM，多声道为 WAVE_FORMAT_EXTENSIBLE PCM。写入顺序为 `fmt `、`data`、`OTTO`，可选 `cue ` 和 `LIST/adtl`。块大小排除块头与奇数长度补零。读取按块大小遍历，忽略无关块。只允许一个 OTTO 块。当前读取器最多扫描 4096 块，OTTO 内容和标准标记合计字节分别限制在 8 MiB 以内。超出、截断、格式或校验不符时不采用内嵌映射。

OTTO 块为 UTF-8 JSON，无 BOM 和结束符。以下样例为 48 kHz、立体声、14,400 帧静音，data 是 86,400 个零字节，无标准媒体标记。按当前写入器生成整个文件共 86,846 字节。

```json
{"assetId":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb","channels":2,"exportId":"285cf13a4f1cf26a5e0319cbf2d0cfdf058792f823c8006551807cc65d1db46d","frames":14400,"kind":"sample","mapping":[[0.0,62.2],[0.3,62.5]],"onsets":[],"phones":[],"protocol":1,"sampleId":"cccccccccccccccccccccccccccccccc","sampleRange":[62.0,64.0],"sampleRate":48000,"segmentId":null,"sourceId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}
```

| 字段 | 解释 |
| --- | --- |
| protocol, kind | 版本 1。sample 表示采样，range 表示不属于某个采样的音轨区间。预留 voice，活字声库暂沿用原格式 |
| sourceId, assetId | 原素材和音轨的完整 ID，各为 32 位十六进制 |
| sampleId, segmentId | 所属采样、来源字幕段的完整 ID，无对应项时为空 |
| sampleRange | 拖出时整条采样的原片秒区间，可空。即使只截取局部也保留整条范围 |
| mapping | 完整分段线性映射。每对值为文件秒、原片秒，两列严格递增，从文件秒 0 开始。末端与文件时长最多差一个音频帧 |
| frames, channels, sampleRate | 音频帧数、通道数、采样率，与 fmt 和 data 交叉验证 |
| onsets | 已有分析得到的音头，含 label、frame。frame 从 0 起，为输出文件中的帧偏移 |
| phones | 已有音素，含 label、frame、end。区间左闭右开，clipped 为真表示音素起点已被左侧裁去 |
| exportId | 64 位小写十六进制，算法见下文 |

无可用分析时相应数组为空，不发起新分析。标准媒体标记默认关闭。onsets 写音头位置，pronunciation 追加非空发音标签，phones 改写音素位置及标签。cue 点从 1 编号，引用 data，位置和样本偏移均为输出帧。labl 为点编号加 UTF-8 文本和一个零字节。REAPER 专用交接另有可编辑的 ITEM 标记，底层 WAV 保持原声时钟。外部宿主可能丢弃自定义块或按不同编码展示标签。

## 版本计算与验证

```text
exportId = hex_lower(SHA256(
    bytes(4f 54 31 00) || SHA256(data_payload) || SHA256(marker_chunks) || canonical_json
))
```

两个内层摘要都取原始 32 字节。data_payload 仅为 PCM，不含块头与补零。marker_chunks 按文件顺序拼接完整 cue 和 LIST/adtl 块，包括块头与补零，关闭或无可写标记时取空串。canonical_json 是删除顶层 exportId 后的 OTTO 对象，按 Python json.dumps 的 sort_keys=True、ensure_ascii=False、allow_nan=False、separators=(',', ':') 编码为 UTF-8。跨语言实现应保留浮点数形式，包括 0.0。当前规范写入的 JSON 可直接移除顶层 exportId 键值和相邻一个逗号，其余字节原样使用。参考 [ot1.py](../../core/ottosmasher/domain/ot1.py) 与 [otwav.py](../../core/ottosmasher/media/otwav.py)。

版本用来判断内容一致性，不认证作者。路径、采样名、人物、出处、日期和缓存用途不写入身份字段。相同声音的两条独立采样各有版本。已有标记发生变化时随实际写入内容换版本。单改名称仍用原版本，按新名称创建文件，已有路径留在原地。正式导出每次处理目标冲突，拖出和专用交接才按版本与路径复用。

## 工程回查与迁移

先用整个文件的摘要查本地索引。没有记录时可校验 WAV 内嵌来源。只对直接提供的文件或工程目录内的本地普通引用读取内容，每次查询的文件大小预算共 256 MiB。仅有名称时优先查记录，缺失时短 ID 和毫秒只作定位线索。文件内容与记录矛盾时核对冲突，不套用旧映射。

样例的完整采样在原片 62–64 秒，导出区间为 62.2–62.5 秒。工程从文件 0.05 秒起用 0.1 秒原速声音，按相邻映射点插值得原片 62.25–62.35 秒。固定变速先折算为文件区间，再查映射。复杂拉伸、反向、循环越界等无法确定时只提供已知区间或来源。使用接口见 [Agent 导出指南](../../core/ottosmasher/cli/guide/reference/zh-CN/50-export.md)。

等价媒体替换沿用现有原素材、音轨与采样 ID。跨库迁移须保留 ID、关联及映射，旧文件兼容还需保留来源索引。若只有原视频，重新导入会分配新 ID。原条目消失时不猜测对应音轨，不保存整份媒体或固化字幕候选。需要更改机器语义时另设版本，保留 OT1 读取与测试样例。
