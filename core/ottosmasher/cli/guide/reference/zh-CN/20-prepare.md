# 原素材、字幕与人声

## 登记

`tracks.addExternal {"id", "path"}` 给原素材加一条与其实际解码时长严格相同的外部单音轨文件。用等价压制文件替换时，先调 `sources.replaceMediaPreview {"id", "path"}`，查看按顺序对应的容器音轨，再把返回的 `token` 连同原来的 `id` 和 `path` 交给 `sources.replaceMedia`。原有音轨 ID、时间和测量仍生效。固定速度的歌曲可在原素材的版本化编辑里设置 `original_bpm`。

应用按文件布局认东西：登记的总文件夹下，第一层子文件夹是**作品**；原素材只记位置，不复制。

```sh
otto call roots.add '{"path": "/path/to/root"}' --wait     # 收编并扫描
otto call sources.list                                     # 所有原素材（work、episode、subtitle_path、counts、audio_streams）
otto call sources.rescan --wait                            # 改过、新加过文件后重新扫描
```
不在总文件夹里的文件也能登记：`sources.add {"paths": [...]}`。登记后就能分离、加台词、分析，结果留在库里、可撤销。

文件名推断的默认格式只有 `作品 [01v2]`、`作品 - 04` 和 `作品 S01E11`。前两种可带 `[发布者]` 前缀，集数后的标签忽略。推断不出时作品留空，素材标识用不含扩展名的文件名；已登记总文件夹内的作品仍取第一层子文件夹名。

## 应用怎么认字幕

- **关联**：和媒体同一文件夹、**完全同名**的 `.srt` 优先，其次 `.ass`；再其次同名加后缀（`<视频名>.ja.srt`，日语后缀优先），再其次同一文件夹的字幕子文件夹（`Subs`、`Sub`、`Subtitles`、`字幕` 等，不分大小写）里的。只关联，导入要另外做。要求 UTF-8。
- **不读**视频文件里内挂的字幕流；图形字幕（PGS、VobSub）是图片，不是文字。
- **ASS**：所有样式的 Dialogue 都读进来，不按样式区分（双语字幕的中文那条也会变成台词）；`{…}` 特效标签、`<…>` 去掉，`\N` 是换行，Comment 行不读。
- **每一行的解释**（规则在设置里，可改；逐行读，宁可少记、不记错）：
  - 台词行**行首**的括号是这一行的说话人：`（京子）こんにちは`；`（虹夏、リョウ）せーの` = 几个人同时说。名字里嵌套的读音默认去掉：`（京子(きょうこ)たち）` → 「京子たち」。
  - 台词中间的括号从不当人名，只从台词里去掉：`歳納(としのう)京子` → 台词「歳納京子」。
  - 只有括号的一行是音效：`（足音）`（括号里的换行不算换行）。**但下一行是没标注的台词时，音效和说话人都不认**（可能是单独一行写的人名）。
    一条里既有音效行又有台词，就各出一个：一条音效提示 + 一段台词。
  - 没标注的台词行 = 不知道是谁，**从不跟上一行**。一条里**每个台词行都标了**才记说话人（不同的人 = 多人）；有一行没标就不记，
    段上的 `speakersWithheld` 为真。
  - 所以段的 `speakers` 是**确定能读出**的说话人，空 = 不知道，不是“没人说”。完整的标注在段的 `raw`（原字幕这一条的原文；编辑、拆分后仍在，合并后是各段原文连起来）。
    想要每条都有说话人，就先把字幕洗成“一条一个人、每个台词行都标”的写法。
  - `♪～` 开头 / `～♪` 结尾的行标出 OP / ED（`〜` 也认）。
  - `♪（ハミング）` 这样的行会变成只有“♪”的台词，语音分析会报 `frontend-failed`（`empty-text`）。
- **台词文字就是对齐用的文字**：语音分析按它去对齐声音，所以要写实际说出来的话（目前只支持日语）；翻译、注释混在里面会对不准或失败。

查看应用怎么读：

| 想看 | 命令 |
|---|---|
| 一行 | `subtitles.ruleTest {"text": "（京子）こんにちは"}` |
| 任意一个字幕文件（不登记、不导入） | `subtitles.parse {"path", "duration"}`（主题 `primitives`） |
| 已登记原素材的关联字幕，导入前预览 | `subtitles.preview {"sourceId"}` / `subtitles.previewMany {"sourceIds"}`：`segments`、`speakers`（名字和次数）、`hints`（音效）、`oped`、`problems`、`token` |

导入：把预览给的 `token` 交给 `subtitles.import` / `subtitles.importMany {"items": [{"sourceId", "token"}]}`；字幕里的 OP/ED 标记一起导入。
**重新导入**只替换和新字幕时间有交叠的旧对象；时间不交叠的旧段会留下（按规格），要删就用编辑。新字幕碰到**受保护**的旧对象（段被改过、或有手动音素；音效提示被改过或手动加的；OP/ED 人工标过）时，这一条新字幕跳过（预览里 `status: skip`、`reason: protected`）；`options` 里 `replace: false` 则保留所有旧对象，`force` 可以逐条强制替换（`otto describe subtitles.preview`）。
普通重导会保留同文同轴段的说话人和原文。要用修订版替换单个原素材的字幕，预览和导入都传 `options: {"replaceAll": true}`，先看 `removed`。受保护的段会保留，同文同轴的段可原地补说话人或更新原文。若 `problems` 报出读不出时间轴的条目，整批替换会被拒绝。修正对应文件行号后重新预览。

OP/ED 类型可在 `options` 中显式指定：`{"opedConfirm": [{"index": 0, "kind": "OP"}]}`。index 是预览 `oped` / `pairs` 的配对序号（从 0 起），不是字幕行号；kind 为 OP 或 ED。用同一份 options 重新预览并导入，适用于独立 OP/ED 片段或需要修正类型推断时。

## 参考译文

提供单独的 UTF-8 SRT 或 ASS。每个原素材只存一份。台词需要单独导入，译文只供阅读与查找。

1. 调用 `translations.preview`，传 `{"sourceIds":["<id>"]}`。默认查找原素材旁 `Translations/` 中的同名文件，SRT 优先。可加 `"paths":{"<id>":"/path/to/translation.ass"}` 手选，导入后记住路径。传空字符串恢复自动匹配。缺文件、无有效文字或时间轴错误时检查 `error` 和 `path`，不要提交没有 `token` 的行。
2. 核对待导入条数、首条译文及已导入的内容来源。把选中行的 `sourceId`、`path`、`manual`、`revision`（首次为 null）和 `token` 原值组成 `items` 数组交给 `translations.import`。同一请求整批提交，重新导入整份替换。文件或库内修订变化后须重新预览。
3. 移除时调用 `translations.clear`，只传 `items` 数组，每项为 `sourceId` 和当前非空 `revision`。替换和移除都无法撤销，外部文件及日语台词保持原样。

## 检查一集的台词边界

先只运行第一条扫描。后面三条分别用于显式指定混音、恢复默认轨、登记实际听过的行，按需单独使用。听辨路径见 `otto guide audio`。

```sh
otto call subtitleQuality.scan '{"sourceId":"SOURCE","level":"normal"}'
otto call subtitleQuality.configure '{"sourceId":"SOURCE","mixId":"STREAM_ASSET"}'
otto call subtitleQuality.configure '{"sourceId":"SOURCE","mixId":null}'
otto call subtitleQuality.listened '{"sourceId":"SOURCE","tokens":["TOKEN"],"listened":true}'
```

- 从已导入的文本层读所有未删除台词，含片头片尾。默认跟随人声轨。只有明确要求用原混音时才用 `configure` 指定同一原素材自带的一条完整混音轨。该选择在本集保留，传 null 恢复跟随。重设当前选择可重试失败的测量。
- `empty` 无台词，`waiting` 等人声轨，`pending` 等后台测量，`partial` 有端点无法测量，`failed` 看 error。收到 `subtitleQuality.changed` 后重读，或等片刻再查。对照 `timelineChecked`、`audioChecked` 和 `totalEndpoints`，只有 `ready` 且两项覆盖齐全才算完成这两类检查。
- `rows` 总是返回全量。按 `selected` 取当前范围，`strong` 高度可疑，`normal` 常规（默认），`wide` 全部疑点，`all` 全部台词。起止为原片秒。`head` 和 `tail` 各有相邻间隔 gapMs（负值为重叠）、越界标志、原因和测量依据。measurement 为 null 表示未测。用 `assetId` 对照音轨，导出时按映射换算。重叠也可能是真实同时发声。
- 分别报告本档已听句数 `selectedListened/selected`、全集疑点句数 `flagged` 和其中未听句数 `remaining`。只把实际听过的行的非空 token 交给 `subtitleQuality.listened`，传 false 取消。依据过期则整批拒绝，刷新后复查。已听不会消除疑点。修改文字用 `edits.preview` 和 `edits.apply`，写后重查本句与邻句。外部字幕保持原样。

- 整句处于同一个片头片尾区间时，行的 `oped` 为 OP 或 ED，默认不进 `selected`，跨界句照常筛选。要听完整一集，给 `subtitleQuality.scan` 同时传 `level: "all"` 和 `includeOped: true`。展开不影响检测覆盖和全集疑点。
- 遇到 `shared` 时，先听清邻句和背景声。它只说明间隔不足 40 毫秒且边界两侧各有至少 20 毫秒连续有声，不能确定声音归属。间隔非负时直接进高度可疑，连听前后两句，确认是否有尾音被划给下一句。真实重叠另行分档。补句先用 `segments.checkAdd` 查重叠。确认同时发声时，给 `segments.add` 传 `resolve: "keep"` 保留原段。可用 `speakers` 字符串数组一并写入说话人。只有明确要删旧段或缩短旧段时才用 `replace` 或 `cut`。

### 精校库内台词

从 `subtitleQuality.scan` 取当前行的 id、version、非空 token 和原片秒起止。句首尾的 `suggestedAt` 是建议的原片秒，null 表示没有建议。它可能把弱辅音当成留白，把呼吸或背景声当成截音。先试听原句、拟议区间和前后文。接话处同时听两侧，分别判断两个端点。可以只手调其中一侧，另一侧传原值。

```sh
otto call subtitleQuality.preview '{"sourceId":"SOURCE","drafts":[{"id":"LINE","version":1,"token":"TOKEN","start":1.1,"end":2.5}]}'
otto call subtitleQuality.apply '{"sourceId":"SOURCE","drafts":[{"id":"LINE","version":1,"token":"TOKEN","start":1.1,"end":2.5}],"previewToken":"PREVIEW"}'
```

预览不写库。检查 `changes` 中的音素影响、`newOverlaps` 和 `affected` 中的新边界与邻句。确认后原样传 drafts，带上 previewToken。冲突时整批拒绝，重新扫描后再决定。成功后按 editId 可用 `edits.undoOne` 整批撤销。写后重查本句和邻句。

## 准备清单

`sources.prep {"id"}` 返回八项状态（各带 `ok`）。这是状态摘要，没有固定顺序，也不要求每项都完成（没有字幕本来就是正常的）：

| 项 | 相关命令 |
|---|---|
| `subtitle`（文本层） | 字幕预览与导入（上面）；没有字幕时 `segments.checkAdd` → `segments.add {"sourceId", "start", "end", "text"}`（原素材秒） |
| `oped` | 导入时没配成对看 `opedErrors`；`oped.identify {"sourceId"}` 给出建议的 `pairs` 和 `errors`；`oped.add {"sourceId", "kind", "start", "end", "via": "confirm", "refs"}` |
| `separation` | 见下一节 |
| `defaultVocal` / `defaultSfx` | `tracks.setDefault {"sourceId", "role": "vocal" / "sfx", "assetId"}`；`tracks.originalAsVocal {"sourceIds"}` 一次把原混音设为人声；`tracks.separatedVocals {"sourceIds"}` 列出已有的人声声部，`tracks.defaultFromSeparation {"sourceIds", "model", "stem"}` 把它一次设为默认人声轨 |
| `subtitleCandidates` | 准备面板按 `sources.get` 的 `subtitle_candidates` 开关计进度，即使当前没有台词。 |
| `lineSamples` | 保留从台词段建的采样计数，见主题 `samples`。 |
| `speech` | `speech.preview {"entry": "source", "ids"}` → `speech.submit` 同样参数 → `speech.results {"jobId"}` |

“语音分析”这一项里，文字本身读不出音而失败的段（例如只有“♪”）单独记作读不了，不挡这一项完成。

## 分离与人声轨

- `studio.status`：PyMSS Studio 装没装、有哪些模型（`ok` 为 false 时先核对返回的错误）。`studio.status {"refresh": true}` 刷新已安装模型列表，不下载权重；子目录文件变化会使缓存失效。看 `env` 中的 `mode` 确认 `studio.mode`（默认 `worker`，也可选 `cli`）。CLI 推理时 Studio 可能补下载文件。更新后入口失效时可在设置 → PyMSS Studio 切换，等新列表读完再重试。已提交任务保留原模式，重试用当前设置。保留返回的声部名。按声部名预填音轨用途时不区分大小写。先查 tracks.separatedVocals / assets.tracks，复用已有声部。
- `separation.submit {"assetId", "model"}` 分离整条；加 `start` / `end`（从音轨起点计秒）只分离一段；`ranges: [[start, end], ...]` 一次分离多段——拼成一个输入一起分离（Studio 按约 22 秒的块推理，短段单独交也按整块算）。结果 `separation.results {"jobId"}`：每个声部一条新音轨，带时间映射。
- 局部分离可传 `localTags` 给新建的声部采样打标签，或传 `useCurrentProject: true` 在提交时加入桌面当前项目。整轨分离不建采样。
  局部分离出来的声部只盖住那一段，人声声部按设置自动标为人声轨；**局部分离的每个声部还会自动建一个采样**（整轨分离不建）——这些采样撤销不了，删除要用户确认，多段分离就会建很多个。每次请求都真的分离一遍、生成新的音轨，不会复用已有结果；要重跑前先看 `assets.tracks`，多出来的用 `assets.delete` 删（有采样在用的删不了）。整集分离要十几到几十分钟（长任务的等法见总览“等待长任务”）。
- 默认人声 / 音效轨必须盖住整个原素材，局部声部不能当默认轨。但需要指定音轨的地方都能直接给它：
  `speech.preview` / `speech.submit` 加 `"assetId"` 就用那条轨分析（只分析落在它范围里的段），`samples.create`、`audio.export`、原始能力也都收 `assetId`。
- 音素按组保存。音频流和回导成品分别分析。每个版本归 `measuredOn` 的测量轨。`assets.deletePreview` 和 `assets.unused` 提供 `activeGroups` 和 `manualVersions`。`assets.delete` 会同时删除该轨的音素版本，其他轨的历史版本仍需显式采用。删除音轨、原素材或另存独立采样后释放原素材媒体时，库内文件默认移到系统废纸篓。外部原片保留。只有明确要求永久删除才传 `permanent:true`。
- 执行 `sources.delete` 前先查 `sources.deletePreview`。数量表示操作前的总数。`mediaState` 为 `available` 且已有独立采样时，保留原素材记录、文本层和独立采样。只对一条音轨生效的区段标签会保留所属音轨记录和标注时间。要保留声音，还须另存对应的独立采样。状态为 `released` 时，再次删除会清除剩余记录和独立采样。
- 若 `rootId` 非空且本次会删除记录，提醒用户留在原素材文件夹内的文件会在下次启动或重新扫描时重新登记，已删除的采样和标注不会恢复。
- 用 `samples.independ` 同时指定要保留的采样 `ids` 和原素材 `deleteSource` 时，任务会等同素材已有的自动准备结束。遇到 `source-has-active-jobs` 时先核对占用任务，结束后重新确认。切片登记和媒体释放一起生效。音轨或待删除的采样有变化时（`sample-plan-stale`），重新查 `sources.deletePreview` 并确认保留项。若 `independ-invalid` 的原因为 `slice-invalid`，保留原媒体。新切片可重试，已另存的切片缺失、过短或变化时先恢复再释放媒体。
- 质检改轴用上面的 `subtitleQuality.preview` 和 `subtitleQuality.apply`。单独改文字等常规编辑先用 `edits.preview`。`alignmentImpacts` 给出 `runId`、`manual` 和改后的 `review`。编辑不会切换或停用音素。提交 `edits.apply` 时将 `alignmentVersions` 原样带回同一条操作，同时保留段的 `version`。冲突时重新读取再判断。外部字幕文件不改。
- 一个文件有多条流时，查看 `assets.tracks`，按实际配音选择测量轨。

## 任务与队列

分离、语音分析、测音高（包括原始能力 `speech.align`、`f0.track`）走“模型”通道，扫描、`text.analyze` 等走“轻量”通道；同时跑几个由设置 `jobs.concurrency_model`（默认 1）/ `jobs.concurrency_light`（默认 2）决定
（`settings.list` 读，`edits.apply` 的 `setting` 实体改）。排队时你和用户提交的任务先于应用自动准备的任务，其余按提交顺序；`jobs.promote` 把排队中的任务提到同一通道最前面
（最近提的在前），运行中的不会被打断。分离成功后中间文件会自动删掉，失败的保留现场。

## 分析成功 ≠ 对得准

对齐只在“段的时间 ± 设置里的容差（`analysis.tolerance_before` / `analysis.tolerance_after`，默认各 0 秒；`settings.list` 看当前值）”这个窗口里找，并且总会把整句塞进窗口——
段的边界偏了，音素会被硬拉到旁边的声音上，任务照样成功。边界和实际说话差零点几秒以上时，结果就不可靠（主题 `primitives` 有试验数字）。

## 当前导入与准备状态

`subtitles.parse` 会在 problems 中列出超过 120 秒的条目，导入跳过这些条目。重扫只更新关联、不导入；手动选过或清空过的关联保持用户选择。相同时间和文字的段再导入不会更新说话人和 raw。修订优先使用 edits.apply 更新已有对象，必要时先看 subtitles.clearPlan 再清导入标记。受保护对象按预览结果分别处理。

`sources.prep {"id"}` 返回 subtitle、oped、separation、defaultVocal、defaultSfx、subtitleCandidates、lineSamples、speech 八个顶层键，各自有 ok；没有 items 数组。这些项目显示应用准备状态，内容核验另见 workflow。sources.list 的 counts.speech 是语音类型的采样数，counts.analyzed 是其中有可用分析的数量；段数看 counts.lines。

原片含多音轨时 default_audio_stream 决定分析流，不会自动更换默认人声轨。
