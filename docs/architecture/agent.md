# Core 命令与外部调用

## 从意图到命令

用户控制创作策略。应用暴露可组合的资料读取、检索、计算、编辑和交接。先读工作区、会话和当前上下文，区分静态证据与人正在操作的页面。用户改变上下文后放弃过时请求。

2026-12-23 所有者确认。Agent 能「随时主动读取当前上下文」，按语境主动操作采样库和原片、试听和展示结果。人继续操作时放弃过时请求。临时候选可按推荐顺序展示，长期保留用标签。暂不接管卡拍、拉平等未提交编辑。

- **接口按收益重构**（2026-12-22，所有者“推广到整个项目，按实际收益决定是否重构”）。可以直接换掉重复的 Core 和 CLI 契约，同时迁移应用、脚本、命令目录与双语说明。保留用户资料、已有工程引用及迁移备份，遵循[升级要求](../development/migration.md)。

## 传输与权限

- CLI 按 `--workspace`、`OTTO_WORKSPACE`、同版本类型唯一运行工作区选择连接。多个同类工作区并存时要求显式指定。读取端点时核对登记路径，防止复制出来的端点连回原库。设置页的 Agent 开场白带当前库绝对路径。

- Core 在 `serve`（即应用里真正运行）时开本机端点（`core/agent_link.py`，标准库 `multiprocessing.connection`）：macOS 套接字放系统临时目录
  `otto-<工作区哈希>.sock`（避开 104 字节路径上限），Windows 命名管道 `\\.\pipe\ottosmasher-<哈希>`；地址、pid、随机密钥写 `Data/agent-endpoint.json`（0600），关闭时删除。
  `--no-agent-link` 不开端点。一个工作区仍然只有一个 Core（工作区锁不变）；应用没开时命令行报 `app-not-running`，不另起无界面 Core。
- 消息与 stdio 相同（msgpack 的 req / res / evt），握手先发 `hello` 声明 actor（kind 为 agent 或 script，另有 session）；**这个连接上的所有请求按握手的来源记**（`core/actor.py`），消息里的 `actor` 不理。
- 请求进 Core 主线程的同一个队列串行处理，响应回到该连接；**事件广播给 stdio 与所有连接**。外部连接的请求不带请求标记，界面把它们的改动当作“别处的改动”（P8，底部“资料已更新”）。
- 外部连接调用 ui / app / dev 类命令 → `agent-command-forbidden`；参数里有没声明的键 → `bad-request`（严格模式下界面也一样）。[命令校验](../../core/ottosmasher/api/registry.py)复用固定的字段类型，逐项检查批量参数。严格模式还会检查每条返回记录。

按[命令目录](../api/commands.json)的 danger 判断总是或有条件需要确认的命令，例如删资料、改作品目录、独立化并删除来源、存储清理。外部连接能通过受控的 desktop.context 和 desktop.action 请求界面上下文和动作，不能绕过 Core 直接调用 ui / app / dev。

- 默认情况下，外部连接调用危险命令 → Core 发 `agent.confirm`（命令、参数、影响预览、会话、秒数）→ 外壳弹确认框 → `agent.confirmReply`（ui 类，只有应用能调）。
  同意才执行；拒绝 → `agent-confirm-declined`；缺省 120 秒没人回答 → `agent-confirm-timeout`（`OTTO_AGENT_CONFIRM_SECONDS` 可改，0 = 不限时）；提问的连接断了 → 作废；这两种都记进“错过的请求”（`agent.missed`，本次运行内，最多 50 条）。
  提问时记下可取得的影响预览，只有 sources.delete、samples.delete、samples.independ 另记对象版本。涉及删除原素材或释放媒体的，还要核对音轨和待删采样。删除原素材记录时也核对台词、音效提示、区段标签和 OP/ED 的版本。部分清理命令有预览，部分操作（如 assets.delete）没有，预览失败也可能继续询问。放行时重算已记录的依据，不同则带新预览重新问（`{"reasked": true}`）。设置 `agent.skip_confirm`（默认关）打开后普通请求直接执行，永久删除文件和删除升级备份仍要确认；这一项在 `settings.HUMAN_ONLY` 里，只有用户来源能改或撤销（否则 `setting-human-only`）。等待期间不占主线程；`agent.confirmClosed` 让其他窗口撤下框。

## 来源与撤回

- 编辑、任务、新建的原素材 / 音轨 / 采样 / 测量都记来源（agent / script + 会话，迁移 0004）。`edits.history` 按来源列编辑；`edits.undoSession` 从新到旧撤回一个会话的编辑，
  遇到之后又被改过的那条就停下报告（不跳过，免得撤出半套）。`edits.undoOne` 撤指定的一条（它改过的东西之后没被再改过才行；`edits.history` 的 `undoable`）。
  新建的采样和音轨不走编辑通道，不在撤回范围内（[确认策略](#传输与权限)取决于命令、选项和用户设置）。

## 维护契约

[server.py](../../core/ottosmasher/core/server.py) 的 _register 记录作用类别、层级、参数、返回和英文摘要。[类型](../../core/ottosmasher/api/types.py)、事件、错误码及参数必须与[生成目录](../../core/ottosmasher/api/catalog.py)同步。前端根据命令推断类型，错误文案补齐中英日。生成和目录测试见[测试指南](../development/testing.md)。

音频渲染统一用 audio.render，交付用 audio.export 或 video.export。通过 target.kind 区分采样、命中等对象，只可使用各命令定义的联合分支。请对照目录验证参数，勿用旧命令名。

- 命令目录每条带 `layer`：`library` 业务命令（资料库里的对象、编辑、撤销、任务登记）；`primitive` 原始能力（只算、不改资料库，像 git 的 plumbing）。
  `otto commands --layer primitive` 列出。原始能力：`speech.align`（日语对齐）、`text.analyze`（读音）、`f0.track`（FCPE 音高）——任务，逐条结果写在任务目录，
  用 `speech.alignResults` / `text.analyzeResults` / `f0.trackResults` 读（命令行 `--wait` 自动读出）；`subtitles.parse`（按当前规则读字幕文件）、`subtitles.ruleTest`、`dictionary.check`、`spectrum.get`。
- 声音输入 `AudioRef`：库里的音轨（从音轨起点计秒，结果另给原片秒）或任意文件（文件秒，`stream` 选音频流），不用先登记（`core/primitives.py`、`jobs/primitives.py`）。
- 判断“要不要开放成原始能力”：没有 agent 时应用自己需要它、已经在维护它；应用不需要的（ASR、OCR、抠图）交给外部工具（如 audio-mcp）。
- 引擎边界：`media`、`lang`、`models`、`domain`、`algo`、`jobs/speech.py`、`jobs/primitives.py` 不引用 `store` / `core`（`core.errors` 除外）/ `api` / `cli`（测试 `test_engine_boundary`），以后要拆成独立包基本只是挪目录。

- 命令行 `otto`（`core/ottosmasher/cli/`；开发期 `tools/otto` / `tools/otto.cmd`；发布包里是 `Contents/Resources/bin/otto`）：`status`、`commands`、`describe`、`errors`、`call`（`--wait` 跟到任务 / 检索 / 视频导出结束）、
  `wait`、`events`、`run`（用应用的 Python 跑 agent 自己的脚本，`LinkClient.from_env()` 取工作区与会话）、`guide`、`session`、`setup`（`skills` / `audio`）。结构化调用返回 JSON，guide 正文使用 Markdown；退出码 0 成功 / 1 业务错误 / 2 用法、连接、参数 / 3 所有者拒绝或超时。导出文件名的固定词取界面同一组文案。
- agent 通过 `otto`／`LinkClient` 经本地端点调用 Otto Core；优先通过宿主将实际音频送入模型，按需接入外部测量工具。Otto 提供音频导出及时间映射，宿主管理音频工具的连接和依赖。
- `LinkClient.from_env()` 优先用 OTTO_WORKSPACE，未设置时复用 CLI 的同种运行实例发现规则；工作区名称和路径由运行实例提供。
- 返回形状沿用命令目录：speech.align 直接返回 JobSummary，separation.submit 的摘要位于 job 字段，sources.prep 的 Prep 定义有八项（语音、字幕、分离、默认人声、默认音效、OP/ED、字幕候选与台词采样）。CLI JSON 中的二进制为 base64，Python 客户端为 bytes。

## 应用内说明书与技能

[应用命令指南](../../core/ottosmasher/cli/guide/reference)跟版本更新，中英文逐节对应。修改命令同时核对提到它的[任务技能](../../core/ottosmasher/cli/guide/skills)。预载范围为 preparing-subtitles 和 finding-op-ed；外部选音偏好、语义选台词方法由用户管理。仓库的 docs-audit 只服务开发者。

- **应用只维护说明书和可编辑技能**（所有者 2026-12-13）。“这一层应该由用户自己决定给 agent 的指导方式”。`otto guide` 跟版本给出应用事实和操作规则，`Agent/skills/` 按任务给做法，均支持中英文。完整移除内置 Playbook 模板、命令和状态字段，旧脚本需调整，旧文件原地保留。用户自行决定如何给出或保存偏好。
- **内置 skill 怎么更新**（所有者 2026-11-04）：第一次用时复制到工作区并记哈希。用户没改过的自动换新版本；改过的不动，新版本放旁边的 `.new`；用户删掉的不补回来。语言在第一次复制时定下。日语界面首次安装用英文，切换界面语言保留已有技能的语言（所有者 2026-12-23）。原因：不确定的流程要常被用户编辑，放在只读的程序目录里改不了，放进工作区又不能靠覆盖来更新。
- **开工前简述方案**（所有者 2026-11-09）：模糊请求先只读了解素材，用普通话合并确认范围、精度、产物和用户可感知的影响；约定内自主执行，有明确要求或偏好时说明后直接做。分离、导入和建采样服从约定范围，不因 skill 支持完整流程而自动扩展。实质扩大范围、额外外部上传时再确认，危险操作沿用应用确认。

- **按任务读取 skill**（所有者 2026-11-04，2026-12-13 更新）。skill 只在任务和它的用途相符时才读，所以用途要写清什么时候不需要，也不按命令提示 skill：相关命令在普通任务里也常用，提示了 agent 容易保险起见都去读。声纹在 `preparing-subtitles` 的说话人引用里按需使用。
- **人声分离的说法**（所有者 2026-11-04，2026-12-19 修订）。可先装 PyMSS Studio 最新稳定版，兼容性有问题时建议试已验证的 v0.1.1，未经实测的版本不标为已验证。教程用 HyperACE v2 示范分离，说明须在 PyMSS Studio 手动下载模型。背景音乐和音效会干扰音素对齐与音高测量，建议先分离。干声可以直接用，单纯截取也不要求分离。

- **字幕相关的流程合成一个 skill**（所有者 2026-11-04）：洗字幕、对轴、标说话人、无字幕打轴是同一个流程的步骤，合成 `preparing-subtitles`，入口讲顺序和只做一步时读什么，细节放 `references/`；`finding-op-ed` 单独放。`skills/standalone/` 是不依赖应用的开源版，用 MIT。
- **无字幕打轴暂不面向用户推荐**（所有者 2026-11-18）：skill 里的实验流程可以保留，但用户说明不介绍它；需要字幕时由用户自行选语音识别工具，说明只讲如何把转写结果导入。
- **内容放在哪**（所有者 2026-11-04）：skill 只放不显而易见的方法，agent 自己就知道的不写。应用事实尽量绑在用到它的地方：优先放命令的返回结果和错误，其次 `otto describe`，再其次说明书主题；对流程特别关键的，skill 里允许留一句提醒作保底。
- **文档写法**（所有者 2026-11-04）：给人看的文档按 Diátaxis 分成教程、操作指南、参考、概念（`docs/user/`），称呼读者用“你”或祈使句，少用加粗开头的列表和“不是 X 而是 Y”这类句式。给 agent 看的文档里“你”指 agent，真人叫“用户”（不叫“所有者”），小节引用名字不用序号。一个事实只放一处，其他地方链接过去；README 主要写给普通用户：语言仿 HiFiShifter，平实陈述；先讲下载和推荐工作流，再讲功能、安装和常见问题，开发内容放在最后并写明普通用户可以跳过。功能部分写“能做到什么、长什么样”，核心功能每项两三句并配图，其余一句带过并链接到操作指南，操作步骤只放在用户说明里。README 只留卖点，次要细节和实现细节删掉；不够好的功能如实说（如“实验功能，效果可能很差”）。用词：skill（不叫“做法”）、实验功能、item、音素对齐、回导；不把通用能力说成只能配 REAPER 或番剧。（2026-11-08 补充：沿用原 skill 和指南的平实语气，直接讲做法与原因，必要条件在相关位置讲清。）修改以原文为底稿，优先增补必要内容和局部修正，保留原有结构与表达。
- **README 和入门教程的翻译**（所有者 2026-12-23）。「确保我的原文都翻译了」。保留中文原文的内容、作者观点、示例和语气。面向其他语言读者的补充说明另加，不能替代原文。入门教程提供[中文](../user/tutorial.md)、[英文](../user/en/tutorial.md)和[日文](../user/ja/tutorial.md)。
- **README 的重点**（所有者 2026-12-19「尽可能保持人味和重点功能」「HiFiShifter 交接也直接不用介绍了」）保留 0.2.2 的原文和实测经验（所有者「没有随版本更新变成硬性错误的话，你就不必改了」），新增内容单独补充，围绕音 MAD 素材工作站介绍。沿用 0.2.2 的三组核心功能截图，另保留活字声库的发音矩阵图，介绍按格检索、试听与收藏。其余新增功能用文字简述，详细配图放用户指南。用户指南保留检索、拼合与导出操作。创作方法交给用户和自己的 agent 决定，撤下对白拼歌教程和对应的任务示例（所有者 2026-12-19「有点限制创作思路」）。作者实测的模型表现保留当时的版本和场景。区分功能所需条件和可选准备，说明跳过会影响什么。

- **说明书不禁止把素材交给云端服务**（交不交由用户决定）；开发时 `fixtures/` 的规则不变。
- 对齐、分离不做独立程序，外部音频登记成原素材即可用。
- **按说话人分组走 skill 的路**：应用不加 `speaker.*` 命令、不分发声纹模型；做法、实测数字和声纹脚本都在 skill `preparing-subtitles` 里，由 agent 在自己的环境里跑。（2026-10-31「按说话人分组走 skill 的路」）

- 交付（所有者 2026-10-30）：仓库托管 `skills/ottosmasher/SKILL.md`——只是入口（怎么找到 otto、先看 `otto guide`），不抄说明书正文，所以不会过期；
  可选，想装时 agent 按自己工具的方式装到**项目级**（不装全局，避免污染别的项目的 skill 列表）。设置 › 命令行与 agent 显示 otto 的位置、手动重装 otto 和「复制给 agent 的开场白」（让 agent 先跑 `otto status`、`otto guide`，不用下载）。
  发布版启动时自动安装 otto（`app/main/otto-link.ts`；macOS 是 `~/.local/bin/otto` 链接，Windows 是 `WindowsApps/otto.cmd` 转发脚本），运行中的应用登记到 `Application Support/OttoSmasher/instances/<pid>.json`（`cli/instances.py` 读；`otto open` 打开应用）。

音频任务先验证宿主能接收实际片段。原生听辨优先，外部测量按需；只测量不能写成听过。快速初选可用已就绪部分，声称查全前按任务核对文字、节奏、音高或声学覆盖。明确需要下载的工具、大小、放置位置和外发影响。保留用户自行选择服务的权利。操作与写作要求同样适用于应用入口 skill、README 和用户指南。

[端点](../../core/ottosmasher/core/agent_link.py) · [目录测试](../../core/tests/unit/test_api_catalog.py) · [命令测试](../../core/tests/unit/test_agent_commands.py) · [CLI 集成](../../core/tests/integration/test_cli.py)
