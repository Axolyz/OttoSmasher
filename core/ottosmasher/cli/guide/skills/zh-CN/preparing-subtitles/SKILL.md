---
name: preparing-subtitles
description: "为 OttoSmasher 准备字幕或质检库内台词。用于整季或单句校轴、查漏、拆分换人、标说话人，也可在明确需要时整理导入前的字幕文件。"
---

# 字幕质检与准备

先看 `otto guide prepare`。已经入库就读库内台词，外部文件保持原样。未入库时先确认任务是否包含导入。只做用户指定的部分，文字已确认就保留原文。下列路径相对于这个技能。

## 听辨与范围

按 `otto guide audio` 用短片确认本次会话的输入。优先原生听辨，听整句与邻句，再核局部。单模态或收不到音频时继续检查、整理证据和待听片段，不能用转写或测量冒充听过，也不凭数字自行改轴。

按 `otto guide workflow` 沿用商定精度。快速查明显问题，标准全范围筛查、重点听审并抽查其他场景，精细核完所有可疑边界、换人和重叠，再抽查正常处。全量逐句听辨另按要求执行。精度决定听审投入，应用仍检测整集。

## 库内校对

1. 按集调用 `subtitleQuality.scan`，按 `references/verification.md` 核对检测轨、覆盖和当前范围。已有检查直接复用，跳过旧的本地边界筛查脚本。对不确定的整体错位保留疑点，其他区间继续。
2. 把接话两侧、疑似漏句、说话人冲突并到同一次听审。按 `references/retiming.md` 对照原句和草稿，先 `subtitleQuality.preview`，获授权且听审确认后才 `subtitleQuality.apply`。改文字、补句和改轴分别处理。
3. 重读受影响的句子与邻句。只对实际听过的当前依据调用 `subtitleQuality.listened`。按集交接已完成范围、修改和未决项。

## 导入前整理

双语字幕拆开保存。需要参考译文时用 `translations.preview` 核对独立的 SRT 或 ASS，再按约定用 `translations.import` 导入。替换整份译文前核对范围。日语台词只保留实际说出的内容。

需要清晰人声时先用 `tracks.separatedVocals` 查已有结果。按约定分离，只有明确要设置默认时才用 `tracks.defaultFromSeparation`。改外部文件前保留原件，已有备份不覆盖。

核对版本偏移、清文字、拆分先后换人，再按需核对时间和声纹。保留同时发声，区分未处理和听后仍未知的身份。需要 SRT 时保存为视频同名 UTF-8 文件，按 `references/verification.md` 验收。约定导入时只导入一次，后续修订在库内完成。

## 按需查阅

| 任务 | 读 |
|---|---|
| 清理杂乱或双语字幕 | `references/cleaning.md` |
| 修正段或字幕的时间 | `references/retiming.md` |
| 字幕来自别的版本 | `references/cleaning.md`（“核对这个版本的时间轴”） |
| 标每句是谁说的 | `references/cleaning.md`（标注体检），再读 `references/speakers.md` |
| 给没有字幕的素材做字幕 | `references/no-subtitles.md` |
