# 核对与收尾

## 库内先查覆盖

按 `otto guide prepare` 对每集调用 `subtitleQuality.scan`，记录 sourceId 和实际检测的 assetId。修改后重新查。分开报告三项。

- **检测覆盖**。核对 timelineChecked、audioChecked 与 totalEndpoints。仅 ready 且两项齐全才表示端点检测完成。empty 表示没有台词，waiting 等默认人声，pending 等测量，partial 有未测端点，failed 记录错误。必要时重查。仅在明确选择原混音时用 `subtitleQuality.configure`，不要静默切轨。
- **范围内已听**。rows 含全部台词，按每行 selected 取队列，汇总 selectedListened / selected。strong、normal、wide 从严到宽，wide 包括弱疑点。完全位于同一个 OP/ED 内的句子默认收起，跨界句保留。逐句全听用 level 为 all 且 includeOped 为 true。
- **全集疑点**。flagged 为全部疑点句数，remaining 为其中未听句数。已听不消除疑点。按 `references/retiming.md` 保留或修正，另记听过仍待定的问题。

## 听审与查漏

用 `audio.export`（重复取音可用 onConflict=number 避免覆盖） 取整句及邻句，保留 mapping。相邻窗口可合并，记录每个片段对应的台词 ID、原片秒和试听文件秒。按 `otto guide audio` 核实实际听到的内容。只把确实听过的行的非空 token 交给 `subtitleQuality.listened`。依据变动后重新读、重新听，不能给新 token 沿用旧判断。

端点检查无法发现全部漏句。需要查漏时另查字幕空档的人声活动和已有台词中的叠声。联听前后文，区分漏句、邻句拖尾、呼吸和背景声。保留能确认的短促感叹，无法辨认的内容记录区间和疑问。逐句听过也不能宣称查完所有空档。

## 写后复查与导入前验收

提交后复查改句及邻句。复验失败时保留 editId，避免重复提交。对 review 为 text 或 timing 的音素按需补算。当前模型版本重测成功会自动更新。先看 `speech.results` 的 candidateReason，再用 `speech.groups` 核对当前采用版本。需要切换时用 `speech.switchHead` 并传 checkConflict:true，检查跨组发音重叠。遇到 linked 时对照 segmentIds 中所有台词。boundaryFit 为 extended 时核对新增范围。

单独准备文件时，先从原文、样式和声音弄清名字、换人、读音和音效写法。用 `subtitles.parse` 查格式、说话人、问题和 OP/ED 配对，再核对重叠、覆盖和姓名一致性。汇报实际产物、核验范围和未决项。
