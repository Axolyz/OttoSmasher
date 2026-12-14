# 核对与修正边界

## 库内改轴

- 从 `subtitleQuality.scan` 读句首尾的证据、间隔和 `suggestedAt`。建议用原片秒，空值表示没有建议。听原句、前后文和拟议区间。弱辅音可能被判作留白，轻呼吸或背景哭声也会触发截尾。确认声音归属后再改，可以保留原轴。
- `shared` 表示间隔不足 40 毫秒且边界两侧各有至少 20 毫秒连续有声。非重叠接话高度可疑，连听两句，分别判断两端。真实同时发声允许重叠。补句先用 `segments.checkAdd`，确认同时发声时 `segments.add` 传 `resolve: "keep"`，避免误删或裁短邻句。
- 按 `otto guide prepare` 用 sourceId 和 drafts 调 `subtitleQuality.preview`。每行带 id、version、非空 token 和拟议 start、end（原片秒）。只改一端时另一端传原值，跳过无改动行。核对 changes 中的手修影响、newOverlaps 及 affected 中的邻句。
- 在授权范围内把完全相同的 drafts、sourceId 和返回的 previewToken 交给 `subtitleQuality.apply`。依据变化就重新扫描、试听并预览。记录 editId，按 `references/verification.md` 复查。单独改字时用 `edits.preview`，带回段版本和 `alignmentVersions` 给 `edits.apply`，再取新证据。

## 定位与辅助对齐

导出用 `mapping` 将文件秒换回原片秒（`otto guide export`）。若多句整体错位，用多处明确发言核对字幕版本和偏移变化。导入前可借助词时间或音量起止粗定位。已精调区间避免整段平移。

`speech.align` 只帮助精修已定位的语音。给出完整、与实听一致的文字，分离人声窗口前后可先各留 0.1–0.2 秒。对齐器会把文字塞进窗口，结果仍要复听。

## 窗口不对的迹象

对齐结果里 `edges` 接近 0 时，检查是否截掉了字头或字尾、混入相邻台词，也可能只是语音确实贴着窗口边缘，要结合上下文判断。某个音长得离谱（例如 0.8 秒的「ン」）时，也要检查窗口和台词是否对应。

## 检查首尾

首尾都要看，包括没有静音间隙的相邻发言。按实际声音区分顺序发言和同时重叠。精细档核完全部可疑项，其他场景抽查，见 `references/verification.md`。
