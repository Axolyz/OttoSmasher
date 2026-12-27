# OttoSmasher 中日术语对照

翻译时先看用户在做什么。同一个播放键右键试听，台词按节奏卡拍用「セリフ合わせ」，音乐按目标 BPM 变速用「テンポ変更」。

日本作者的文章用于核对创作技法的叫法。界面名称以 OttoSmasher 的实际操作为准，表中的产品用词不代表圈内统一标准。用最后一栏的键在[中文文案](../app/renderer/i18n/locales/zh-CN.json)和[日文文案](../app/renderer/i18n/locales/ja.json)中查完整句子。

## 音 MAD 创作技法

| 中文 | 日语 | 适用场景与出处 | 文案键或文档 |
|---|---|---|---|
| 音 MAD | 音MAD | 日文连写。用「音MAD制作者」指创作者。 | [日文 README](../README.ja.md) |
| Rap、念白卡拍 | セリフ合わせ | 将台词配合音乐节奏。[まいまい的 REAPER 教程](https://ytpmv.info/How-to-Make-Otomad-in-REAPER-4/)介绍了切分和伸缩台词的过程。曲中的说唱仍叫「ラップ」，见[捻挫的创作实录](https://note.com/truenenza/n/naed17410e382)。 | `rhythm.panel`、`export.stretch` |
| 音乐变速 | テンポ変更 | 按原曲 BPM 和目标 BPM 改变整段音乐的速度。 | `music.auditionBoth`、`export.tempo` |
| 用素材演奏旋律 | 音合わせ | 用不同音高的素材配合曲调。和「セリフ合わせ」分别描述旋律与台词节奏，见[ヘーベルの人的教程](https://note.com/madcreator/n/n402147958bda)。 | [素材加工](../README.ja.md#素材を加工する) |
| 拉平 | ピッチ固定 | 把指定范围的音高固定，保留时长。[「シンセ化」的制作示例](https://note.com/madcreator/n/n402147958bda)还包括延长声音。介绍用途可提这项技法，按钮保留「ピッチ固定」。 | `flatten.action` |
| 不移调，靠选音剪贴配旋律 | シュペランカー戦法 | 介绍音高检索用途时可举此例。检索本身只找音，拼贴由创作者完成。见[焼き鮭对不同技法的比较](https://note.com/yakijakep/n/n3e23a925e0a6)。 | `search.kind.pitch`、[日文 README](../README.ja.md) |

## 节奏与卡拍

| 中文 | 日语 | 使用区别 | 文案键 |
|---|---|---|---|
| 原速卡拍 | 等速セリフ合わせ | 不指定 BPM 时，让整体语速尽量接近原速，局部仍按节奏伸缩。 | `audition.stretchedOriginal` |
| 近快、近慢、倍快 | 速め、遅め、速めの倍 | 指定 BPM 后，近快选择不慢于原速且最接近原速的方案。近慢和倍快的每拍份数分别为近快的一半和两倍，见[方案生成](../core/ottosmasher/algo/stretch.py)。 | `rhythm.plan.near_fast`、`rhythm.plan.near_slow`、`rhythm.plan.double` |
| 节奏量化、相对时值、份/拍 | リズムのクオンタイズ、相対音価、単位/拍 | 相对时值用份数表示音块的节奏比例。份/拍表示卡拍方案的密度。 | `rhythm.route.raw`、`rhythm.col.cells`、`rhythm.planLabel` |
| 每拍等分数 | 1拍の分割数 | 仅描述绘制网格的吸附精度。 | `search.speech.divisions` |
| 长音时值补偿 | 長音の音価を補正 | 根据长音的实际情况[调整相对时值](../core/ottosmasher/algo/rhythm.py)，避免暗示每个长音都固定增加一份。 | `rhythm.longVowel` |

## 素材、台词与音素

| 中文 | 日语 | 使用区别 | 文案键 |
|---|---|---|---|
| 原素材、原片 | 素材、元の素材、元動画 | 原素材也可能是纯音频。界面用「元の素材」指来源，教程明确谈视频时用「元動画」。 | `nav.sources`、`lookup.source` |
| 采样、采样库 | サンプル、サンプルライブラリ | 从素材中截取、保存的片段。描述截取操作用「切り出し」。 | `layers.derived`、`nav.library`、`sources.clip` |
| 音轨、音频 | トラック、音声 | 选择、绑定或删除一条音轨时用「トラック」。指听到的声音或音频内容时用「音声」。 | `tracks.deleteBlocked.asset-samples`、`error.flatten-asset-changed` |
| 原混音、原声 | 元のミックス、原音 | 前者指分离前的混音轨，后者指试听或交接时未卡拍的声音。分离出的声轨也可以试听原声。 | `track.original`、`audition.original` |
| 音轨用途、人声音轨、音效音轨 | トラックの用途、ボーカルトラック、効果音トラック | 同一条音轨可以兼用。 | `aliases.role`、`ann.scope.vocal`、`ann.scope.sfx` |
| 人声分离、声部 | ボーカル分離、ステム | 分离输出的每一路称「ステム」。ボーカル、効果音是音轨的用途。 | `prep.separation`、`sep.stems`、`role.vocal`、`role.sfx` |
| 台词、台词段、说话人 | セリフ、セリフ区間、話者 | 台词段有起止时间，话者指这段话是谁说的。 | `subtitle.kind.line`、`layers.sub`、`seg.speakers` |
| 字幕质检、参考译文 | 字幕チェック、参考訳 | 前者检查字幕时间，后者供对照、搜索。译文不参与日语语音分析。 | `qc.title`、`translations.title` |
| 语音分析、音素对齐 | 音声解析、音素アライメント | 分析中的对齐步骤确定各音素在音频中的起止位置。校准字幕时间另用「字幕のタイミング調整」。 | `prep.speech`、`voices.evidence.alignment` |
| 音素、日语音拍、音块 | 音素、モーラ、音ブロック | 「か」是一个モーラ，检索时可分别给 `k` 和 `a` 两个音素设条件。音块是软件按元音或拨音「ん」划分的节奏单位。 | `speech.layer.ph`、`speech.layer.mora`、`rhythm.col.block` |
| 采样类型 | サンプルの種類 | 与音轨用途分开表述。 | `nature.label` |
| 有音高单音、无明确音高单音 | 単音（音程あり）、単音（音程なし） | 按是否有明确音高分类。「音程あり」也包括原本就有稳定音高的单音。 | `nature.pitched`、`nature.unpitched` |

## 人力素材与 UTAU

| 中文 | 日语 | 使用区别 | 文案键 |
|---|---|---|---|
| 活字声库、某个声库 | 人力素材、ライブラリ | [草箱的制作后记](https://note.com/6518q/n/n0787e0e050f9)用「人力素材」指从游戏台词取出的人力演唱素材。OttoSmasher 选它作导航名，具体的库用「ライブラリ」，可参考[なめうぇーぶ教程](https://note.com/walkingsushibox/n/n4f9061ba27c5)。 | `nav.voices`、`voices.name` |
| 发音矩阵、格子 | 発音表、マス | 按辅音和元音选音的表格。一个格子可存多个录音（テイク）。 | `voices.expandGrid`、`voices.searchCell`、`voices.details` |
| 过渡、前一元音 | 音のつながり、前の母音 | 这里的「前」指前一个音。选 `i` 后既可找 `i → k`（VC），也可找 `i → ka`（VCV），不宜统称「連続音」。 | `voices.transitions`、`voices.frontVowel` |
| 声库、声库菜单 | ライブラリ、ライブラリメニュー | 声库可从多个人物取音。训练语料中的说话人用「話者」。 | `voices.name`、`voices.roleMenu`、`voicebank.speaker` |
| 收藏、拼合 | お気に入り、つなぎ合わせ | 收藏保留选好的录音。拼合把同一声库已收藏的原声片段接成一个音。 | `voices.retained`、`voices.compose` |
| 切入、切出 | 切り出し開始、切り出し終了 | 波形上保留这段声音的起止位置。 | `voices.mark.start`、`voices.mark.end` |
| 先行发音、固定区末端 | 先行発声、固定範囲の終端 | 前者标出对拍位置，后者标出固定区的终点。界面调整的是位置，UTAU 参数会用到相对时长。参见 [UTAU 日文帮助](https://utau2008.xrea.jp/utauhelp/gamen06.html)。 | `voices.mark.onset`、`voices.mark.fixed` |
| 拼合时的交叠、UTAU 重叠 | 前のパーツとの重なり、オーバーラップ | 拼合时调整前后两段录音重叠多少。UTAU 的重叠参数控制相邻音符的衔接，本软件[导出音源](user/how-to.md#导出-utau-音源)时设为 0 ms。 | `voices.join`、`voices.utauHint` |
| 导出 UTAU 音源、导出训练语料 | UTAU 音源を書き出す、学習用データの書き出し | 前者用人力素材中的收藏生成音源。后者从采样整理供模型训练的音频和文字。 | `voices.utau`、`voicebank.direct` |

## 检索、导出与 REAPER

| 中文 | 日语 | 使用区别 | 文案键 |
|---|---|---|---|
| 发音、节奏、音高检索 | 発音検索、リズム検索、ピッチ検索 | 分别按音素序列、节奏型、目标音高找素材。命中称「ヒット」。 | `search.kind.pronunciation`、`search.kind.speech`、`search.kind.pitch` |
| 稳定段从长到短、音高波动从小到大 | 安定区間が長い順、音高の変動が小さい順 | 前者重视有声区间内音量平稳的持续时间，后者看音高的波动，见[调整候选和排序](user/how-to.md#调整候选和排序)。 | `voices.voicedFirst`、`voices.stableFirst` |
| 反向搜索采样 | サンプルの逆引き | 从已经使用的文件、文件名或工程追溯来源。 | `lookup.title` |
| 拖出、导出、回导 | ドラッグで取り出す、書き出し、再読み込み | 拖出可使用缓存，正式导出要选目录，回导把外部加工后的文件带回原时间位置。 | `dragout.hint`、`handoff.export`、`reimport.action` |
| 交接、复制 REAPER 交接 | 受け渡し、REAPER 用にコピー | 操作按钮明确复制给哪个软件。REAPER 时间线上的条目用「アイテム」。 | `handoff.menu`、`handoff.reaperMenu`、`handoff.rtt` |
| 音头、拉伸标记 | 立ち上がり、ストレッチマーカー | 音头可能晚于条目开头。REAPER 的标记可放在音头上调整局部速度。[捻挫的教程](https://note.com/truenenza/n/naed17410e382)也提到部分日语版界面写「伸縮マーカー」。 | `settings.export.reaper_snap.hint`、`handoff.reaperOriginal` |
| 卡拍 WAV、REAPER 卡拍效果 | セリフ合わせ WAV、ストレッチマーカーでセリフ合わせ | 前者已把处理结果写入音频。后者用原声和可编辑的标记实现相同节奏，见[导出和交接](user/how-to.md#导出和交接)。 | `handoff.stretchedWav`、`handoff.reaperFitted` |
