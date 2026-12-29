# 撤销与记录

* 你做的每个修改都记在你的**会话**（`OTTO_AGENT_SESSION`）名下，来源是 `agent`。
* `otto call edits.history '{"session": "<会话>"}'` 列出你的编辑，新的在前（`label`、`changes`、`undoneBy`）。
* `otto call edits.undoSession '{"session": "<会话>"}'` 从新到旧撤销。遇到不能安全撤销的编辑就停下，在 `blocked` 里报告。`remaining` 是还剩几条。
* `edits.undoOne {"editId"}` 撤销 `edits.history` 标为 `undoable` 的一条编辑。撤销改名会保留后来加的标签。撤销保存字幕候选会影响整条采样，后来加过备注或已独立化时不能撤销这次保存。
* `edits.undo` 撤销任何人最近一条可以安全撤销的编辑；撤自己的工作优先用 `edits.undoSession`。
* 用户在应用的「操作历史」面板里能看到这些（谁改了什么），也能在那里撤回你的会话。
* **不在编辑记录里**（所以 `edits.undoSession` 撤不掉）：新建的采样、原素材与音轨
  （登记、分离结果、回导）、已完成的任务、导出的文件。
  建出来的采样只能用 `samples.delete` 删除，而它需要用户确认——所以先计划再建，
  并记下你建的 ID（`samples.createPlanned` 会返回）报告给用户。
* 危险命令（总览“危险操作确认”）永远撤销不了。
