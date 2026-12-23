# 偶发测试失败调查 · 2026-12-23

**优先查独立化（L67）。** 已在 macOS 上用合成素材复现用户能遇到的部分完成状态。其次是 Agent 会话登记顺序，随后是字幕规则试算。三者都可以先在本机调试。建议 Windows 留给修复后的跨平台复核。

## 查了什么

核对 11 月 3 日至 12 月 23 日 GitHub Actions 可见的 188 次工作流运行（含 122 次 Windows、22 次 macOS 和辅助构建），并回看 10 月以来的本地记录、测试代码和修复提交。统计截至 v0.4.2 第二次尝试，云端仍是 `d5fc5ce6`。

Windows 的 101 份 app 任务日志含明确的 Playwright 成败行，共 4,607 条，50 条失败，分布在 31 份日志中。按文件和测试标题计数，含单项诊断、同提交不同分支或标签、重跑及取消前已经输出的结果。跳过、未执行、缺日志的任务不计。下表是**失败次数 / 有结果的次数**，混合版本和有意复测使比例不能代表用户遇到故障的概率。macOS 云端主要跑发布包冒烟，本地日志也不完整，不能直接对比两端失败率。

## 仍值得调试

| 问题 | 证据 | 下次怎么查 |
|---|---|---|
| L67 删除原素材并独立化 | **12/84**。9 次明确是 `available`，另 3 次约一分钟失败后任务被取消，缺断言详情。v0.2.0 同提交 main 过、标签和定向失败。v0.4.2 标签首轮失败，重跑 4.2 秒通过。 | 见下方复现。优先保证失败时资料一致，保留对占用中素材的保护。 |
| Agent 握手后立即查会话 | [v0.3.2 测试](https://github.com/Axolyz/OttoSmasher/actions/runs/50730774070/job/156543908280) 读到空列表，[同提交 main 的 Core](https://github.com/Axolyz/OttoSmasher/actions/runs/50730768971/job/156543986606) 通过。更早同名测试还出现过 PID 不符，两件事分开看。 | 见下方复现。等待会话登记事件，再核对同一个 peer 和断开事件。 |
| 字幕规则试算 | **2/78**。11 月 3 日填多行音效后仍见“台词”，11 月 15 日点两条示例规则后仍见“園児”，随后找不到结果节点。[同提交标签通过](https://github.com/Axolyz/OttoSmasher/actions/runs/43713557031)。 | 在 `SubtitleRulesEditor.tsx` 记录输入序号、200 ms 定时器、`subtitles.ruleTest` 请求及完成顺序、错误和组件卸载。分别检查试算失败、组件关闭、旧响应覆盖。尚未锁定原因。 |
| 采样详情拖选文字 | 本地两份记录只选到“台”或“copy-so”。现测试会滚入视口、悬停再测文字，见 `ed3fc73f`。没有同版本复测证据证明问题仍在。 | 再遇时记录按下、移动、松开时的文字框、滚动量和选区端点，核对是否有布局变化。 |
| 边界编辑与节奏交接，证据较少 | `bounds` **1/92**，任务取消前只留下一条失败行。`rhythm` **3/80** 中有一次 180 秒总超时、一次取消前失败、一次明确是 CRLF（`a877b45e`）。 | 先记录最后完成的操作、焦点和任务列表。无法确认这几次有共同原因。 |

## L67 实验

在隔离工作区用 [独立化测试](../../e2e/independ.spec.ts) 的 6 秒合成视频和两个采样，打开删除确认框，勾选一个采样。只改变从建完采样到点击确认的间隔。诊断副本观察到任务结束和媒体状态即停止，未跑后面的试听步骤。下表时间是点击返回时相对建完采样的毫秒数。

| 临时工作区 | 确认时刻（ms） | 观察 |
|---|---|---|
| 默认无模型，自动准备开 | 1,466 | 独立化报 `source-has-active-jobs`。音高任务稍后因缺模型失败。另 6 个时点完成释放。 |
| 本机 FCPE 模型，自动准备开 | 1,464、1,554 | 两次独立化都报相同错误，冲突的任务 ID 都对应 `f0.measure`，后者都成功。 |
| 同模型，自动准备开 | 1,635、1,741、3,471 | 三次都释放成功。 |
| 同模型，临时关闭自动准备 | 1,568、1,659 | 两次都释放成功。此组只用于对照。 |

第一例有模型的失败中，以独立化提交为 0 ms，测音高在 +63 ms 提交，独立化在 +125 ms 失败，测音高在 +213 ms 成功。另一例测音高先提交 40 ms。查两份失败库都看到保留项已独立化，另一条仍在，原素材为 `available`。**有模型时也会发生**，仅解决 L56 缺模型问题无法消除这个窗口。旧 Windows 记录缺冲突任务 ID，无法倒推全部历史失败。

- [自动准备](../../core/ottosmasher/core/search_auto.py) 合并变化后等 1.5 秒，可能在删除预览结束之后才提交测音高。
- [独立化登记](../../core/ottosmasher/core/independence.py) 先提交采样切片，再调用 [原素材删除](../../core/ottosmasher/core/sources.py)。后者检查关联的排队、运行任务，只跳过独立化本身。此时音高任务仍在就会拒绝。已失败的任务不会因多等 60 秒而继续。
- 建议把两种任务顺序写成能主动控制先后的 Core 回归测试。覆盖预览后、切片登记前、释放前出现占用，以及用户主动任务、取消、失败和再次尝试。逐一断言媒体状态、两个采样、切片文件和任务错误。保留正常自动准备开启的桌面路径。
- 修复方向待确认。推荐独立化期间推迟同素材新自动任务，并在写入前处理已有冲突。另一个方案是统一提交切片登记与媒体释放，失败整体回滚，涉及文件与数据库恢复，改动较大。两者都要保留对其他任务的占用检查。只关掉测试中的自动准备会漏掉实际问题。

## Agent 会话实验

[连接线程](../../core/ottosmasher/core/agent_link.py) 先发 hello，再登记到 peers，最后通知会话变化，以保证客户端先收到握手。[测试](../../core/tests/integration/test_agent_link.py) 在握手后先查列表，之后才等事件。在隔离进程中让发送成功的线程暂时停在登记之前，真实本机连接收到 peer ID 后查询为空，放行并等登记通知后查到 `agent / s-1`。这验证了时序窗口。建议先将测试改为以对应会话事件为准，并保持握手先于广播。若需要握手返回即对其他连接可见，需单独明确接口约定。

## 已处理或待观察

| 场景 | 处理和边界 |
|---|---|
| L62 原素材 1,500 行滚动，**3/77** | Windows 一次大滚动未见末行。10 月本地也有展开计时失败，断言不同。改分段滚轮并保存位置（`70ad27cf`），最后一次失败之后另有 38 条成功记录。按既有决定不反复刷测，复发再看 `scroll-state`。 |
| 台词搜索焦点 **1/82**，相接台词拖动 **2/22**，声库音高读数 **2/7** | v0.4.0 搜索同提交一过一败，另两项在 main 和标签都失败。等待可见、固定视口、滚动后测量（`84a271c6`）后[云端通过](https://github.com/Axolyz/OttoSmasher/actions/runs/51082232923)。焦点和几何误差分开查。 |
| OP/ED 删除后 Esc **1/81**、命令面板、关闭应用 | OP/ED 删除按钮消失后等待弹窗恢复焦点。10 月命令面板全量偶发，关闭后台窗口节流（`bb5caf52`）。Windows 切语言和顶栏退出时的 `core-exited` 单独处理（`5f237ecd`）。 |
| 快速检索、试听与播放结束 | 快速任务完成早于登记，补取完成状态并去重（`d1681805`）。L48 卡拍不到 0.2 秒，改为记录播放条变化。L53 命中试听播完按钮复位见 `7bd63731`。 |
| 拉平预估、文件和排序 | [10 月记录](STATUS-archive-2026-10.md) 有拉平预估期待 `in-job` 却得到 `ok`，当前测试隔离自动测音高。自检读取半写文件改为原子写（`e6da1b1a`），同毫秒资产按插入顺序（`ca0347e3`）。 |
| Core 退出崩溃、阻塞 | L39 原生退出崩溃见 `6dfa8b76`。Windows 测试持续读 stdout 避免管道写满（`5158b926`）。分离测试取消占位任务再退出（`effbef0b`）。 |

**另列的稳定错误。** Windows `search` 的 9 条失败里，早期 6 条卡在检索返回阶段，同期 `pseudo` 也有 4 条，进程通信修复见 `5ae9bf95`。0.4.2 的 3 条都卡在同一重叠命中右键。该版 Core 的备份刷盘也在三次尝试稳定失败，两处修复在 `b545d15f`，Windows 尚未验证。早期路径、平台、命令入口、声库调用 `tools/uv`、打包工具和缺依赖问题也不归为偶发。开发时界面改版导致的旧文案与尺寸断言、单次无详情的本地失败不能用来推算偶发率。

## 下次保留的证据

先在隔离库固定触发顺序。失败时保存最近的任务 ID、关联对象、提交和结束时刻、状态、错误及冲突任务详情。界面操作再附焦点、视口、滚动位置、最后一次请求和响应。排查只跑相关文件，首轮证据留存后再定向重跑。Windows 云端先核对 L67 的错误码与冲突 ID，实机优先验证实际屏幕缩放下的焦点、滚动、拖选和文件占用。无需接入日常工作区。

## Windows 桌面失败日志索引

同一文件多次出现表示多个用例失败。链接按当时的运行和任务编号保留，旧日志可能随保留期过期。

| 月日（UTC） | 分支或标签及提交 | 失败文件（省略 .spec.ts） |
|---|---|---|
| 12-23 | [v0.4.2 · d5fc5ce6 重跑](https://github.com/Axolyz/OttoSmasher/actions/runs/51247532443/job/158307378157) | search |
| 12-23 | [v0.4.2 · d5fc5ce6](https://github.com/Axolyz/OttoSmasher/actions/runs/51247532443/job/158298913573) | independ、search |
| 12-23 | [main · d5fc5ce6](https://github.com/Axolyz/OttoSmasher/actions/runs/51247532249/job/158298905276) | search |
| 12-22 | [v0.4.0 · 267a4c56](https://github.com/Axolyz/OttoSmasher/actions/runs/51079027382/job/157719340619) | line-search、sources、voicebanks |
| 12-22 | [main · 267a4c56](https://github.com/Axolyz/OttoSmasher/actions/runs/51079027004/job/157719558927) | sources、voicebanks |
| 12-15 | [v0.3.0 · 7a20e162](https://github.com/Axolyz/OttoSmasher/actions/runs/49494017621/job/152367377387) | voicebanks × 3 |
| 12-15 | [main · 7a20e162](https://github.com/Axolyz/OttoSmasher/actions/runs/49493999009/job/152367474265) | independ（后取消） |
| 12-15 | [main · a458d7e2](https://github.com/Axolyz/OttoSmasher/actions/runs/49492854008/job/152363532137) | independ（后取消） |
| 12-08 | [main · b58daaa5](https://github.com/Axolyz/OttoSmasher/actions/runs/48073059159/job/147500726791) | bounds（后取消） |
| 11-15 | [v0.2.0 · 66a0f663](https://github.com/Axolyz/OttoSmasher/actions/runs/43716080032/job/132817800308) | independ |
| 11-15 | [v0.2.0 · 66a0f663](https://github.com/Axolyz/OttoSmasher/actions/runs/43714867747/job/132814089193) | independ |
| 11-15 | [main · 9f73ccde](https://github.com/Axolyz/OttoSmasher/actions/runs/43713552922/job/132810131592) | settings-rules |
| 11-08 | [main · e5d8241f](https://github.com/Axolyz/OttoSmasher/actions/runs/42498171300/job/128784928682) | sources-many |
| 11-08 | [v0.1.8 · 98acf8ca](https://github.com/Axolyz/OttoSmasher/actions/runs/42494911450/job/128775053785) | independ |
| 11-05 | [main · fb92c76a](https://github.com/Axolyz/OttoSmasher/actions/runs/41971882454/job/127062205585) | sources-many |
| 11-05 | [main · a1fae92b](https://github.com/Axolyz/OttoSmasher/actions/runs/41968266671/job/127050252722) | independ、oped |
| 11-04 | [main · 30ba1958](https://github.com/Axolyz/OttoSmasher/actions/runs/41857310528/job/126669297010) | independ |
| 11-04 | [main · 7ac0bb3d](https://github.com/Axolyz/OttoSmasher/actions/runs/41854382802/job/126658908713) | independ |
| 11-04 | [main · dc18bd36](https://github.com/Axolyz/OttoSmasher/actions/runs/41812747152/job/126515950187) | rhythm |
| 11-04 | [main · 7ae3bd89](https://github.com/Axolyz/OttoSmasher/actions/runs/41811324580/job/126511442190) | independ、rhythm（后取消） |
| 11-04 | [main · c005ea5b](https://github.com/Axolyz/OttoSmasher/actions/runs/41802318570/job/126480821629) | english、shell |
| 11-04 | [main · f0a03a68](https://github.com/Axolyz/OttoSmasher/actions/runs/41798014424/job/126466656369) | sources-many |
| 11-03 | [main · 784582fe](https://github.com/Axolyz/OttoSmasher/actions/runs/41681069686/job/126074530128) | independ |
| 11-03 | [main · 679a0ed3](https://github.com/Axolyz/OttoSmasher/actions/runs/41677316578/job/126061315961) | rhythm |
| 11-03 | [main · d8e2b10d](https://github.com/Axolyz/OttoSmasher/actions/runs/41673781179/job/126048802597) | settings-rules |
| 11-03 | [win-ci · 3a372689](https://github.com/Axolyz/OttoSmasher/actions/runs/41657859140/job/125992896216) | search |
| 11-03 | [win-ci · 3a372689](https://github.com/Axolyz/OttoSmasher/actions/runs/41657852522/job/125992866535) | pseudo、search |
| 11-03 | [win-ci · 15389e42](https://github.com/Axolyz/OttoSmasher/actions/runs/41656791065/job/125989138473) | search |
| 11-03 | [win-ci · 020283c6](https://github.com/Axolyz/OttoSmasher/actions/runs/41653841644/job/125978783510) | pseudo、search |
| 11-03 | [win-ci · 368d6bd7](https://github.com/Axolyz/OttoSmasher/actions/runs/41651872079/job/125971850992) | pseudo、search |
| 11-03 | [win-ci · 569fda4f](https://github.com/Axolyz/OttoSmasher/actions/runs/41649460965/job/125963472474) | agent-panel、dragout、independ、pseudo、search、separation、shell × 2 |
