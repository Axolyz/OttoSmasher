# OttoSmasher 开发规则

OttoSmasher 是音 MAD 与人力演唱素材工作台，包含 Electron、Python Core 与命令行 `otto`。macOS、Windows 已发布。维护期优先保护已有资料、稳定创作流程、修复可复现的问题。兼容起点为 0.2.0 的数据库结构 0018。项目私有位置和禁区见本地 `AGENTS.local.md`。

## 1. 接手与判断

- 开工读本文件、本地 `STATUS.md` 与 `AGENTS.local.md`（若有），运行 `git status`。保护已有改动，不 reset、不覆盖。先确认请求涉及哪个构建或发布版本。
- 首次接手看[产品分工](docs/product.md)与[开发导航](docs/README.md)。按问题选功能文档，再查它指向的实现、测试和必要的[共用机制](docs/architecture/overview.md)。运行看[隔离环境](docs/development/setup.md)，任务选择看[未结事项](docs/ROADMAP.md)。
- 现行依据依次为所有者最新明确答复、现行产品与功能设计及共用规则。代码和测试说明当前实现，界面现状看应用。存在实际冲突时列出双方证据和影响，不把实现偏差写成产品决定。真实歧义请所有者裁决，其他无关工作照常继续。
- 先弄清对象、时钟、输入、约束、失败与恢复语义。建议合并前逐项写清各状态回答什么问题。建议改算法前先说明当前候选、过滤、排序和取用路径。区分能复现的缺陷、待核实风险、设计取舍与个人偏好。路线图上有条目、代码相似或名称接近都不足以证明需要重构。
- 只有追溯原始决定、实验或回归时才查[旧编号对照](docs/history/maintenance-migration.md)。原始规格、旧决定与旧架构均为历史，不补充现行规则。新引用用文件相对路径与主题小节。历史正文与原始规格保持原样。

## 2. 修改与收工

- 已定事项、恢复明确设计的修复、保持可见结果和兼容性的内部调整直接做。改变页面职责、交互意图、业务规则、默认处理、失败语义、算法结果、基线参数或定型技术，先提议并等所有者确认。说明涉及的现行主题、真实场景和问题、方案与推荐、收益、对其他流程和数据的影响、验证及回退方式。整体界面调整先确认布局和交互规则。
- 改动同步到真正受影响的主题。记录新的重要决定、日期与理由，直接取代过时规则。跨功能机制只维护一处。修复未改变设计时无需重复记账。用户能感知的变化同步[用户指南](docs/user/README.md)、README 和相关内置说明，遵守[写作与命令约定](docs/architecture/agent.md)。
- 修改开发文档运行 `tools/uv run python tools/check_docs.py`。发布前核对升级、用户文案、版本与验证范围。重大重构、新会话误判或专项审查使用仓库级 [docs-audit](.agents/skills/docs-audit/SKILL.md)。日常不用全面审计。
- 长期未结事项加到 ROADMAP §3，解决后移除。更新本地 STATUS，只保留当前工作、未提交、待决定与下一步，控制在一屏。完成说明写入中文 Git 提交。

## 3. 提交与授权

- 每件事做完、验证过就在本地提交；**只提交与这件事相关的改动**。提交说明用中文，写清做了什么、为什么、怎么验证的。
- **可以随时推任何分支（包括 `main`），不用逐次问**（所有者 2026-11-03）；不用 `--all` / `--mirror` / `--tags`，标签只在发布时推这一版的。
- **构建发布包、发 GitHub Release 也一样：所有者明确说要构建 / 要发布才做**；发布由开发者用 `gh` 完成，按[发布指南](docs/development/release.md)执行。
- git 提交身份只在本仓库本地配置（`git config user.name/user.email`，不用 `--global`）。

## 4. 环境隔离（全部在项目内）

- **Python 一律用 `tools/uv`**（例如 `tools/uv sync`）：托管 Python 装到 `.uv-python/`、缓存放 `.uv-cache/`、环境放 `.venv/`，并禁止往 `~/.local/bin` 写可执行链接。
  直接用系统的 `uv` 会写到用户目录。不改全局 Python/shell 配置，不做全局安装（不用 `pip install --user`、`brew install`、`npm -g`）。
- **Node 一律用 `tools/npm`**（例如 `tools/npm install`、`tools/npm run build`）：npm 缓存、Electron 二进制、node-gyp 头文件、Playwright 浏览器都放在仓库内 `.cache/`。
  npm 11 只运行 `package.json` 的 `allowScripts` 里批准过的安装脚本（目前是 electron、esbuild）。
- 原生扩展、pydomino 扩展、第三方二进制（libmpv 等）的拉取与编译见 [准备环境](docs/development/setup.md)；都固定版本、校验 SHA-256（`tools/third_party.json`），产物在 `third_party/`（不进 Git）。
  开发需要的依赖可以直接装（所有者 2026-10-05），仍然只装在项目内。
- Core 通过自建 PyAV 调用 LGPL FFmpeg，伸缩用 Signalsmith 原生扩展（[准备环境](docs/development/setup.md)）。独立 ffmpeg / ffprobe 仅供测试、生成图标及外部脚本使用。

## 5. 不进 Git 的东西

- 媒体文件、模型权重、第三方源码与二进制、环境（.venv 等）、生成物、数据库与缓存、凭据、本地的 `STATUS*.md` 和 `AGENTS.local.md`。
- **测试素材（`fixtures/`、所有者的原片）是第三方版权内容**：原地引用（环境变量 `OTTO_FIXTURES`），**不复制进仓库，不进 Git**。
  单元测试用合成数据复刻同样的模式；需要对照真实素材时只记文件名、行号与 SHA-256。
- **开发时可以把真实素材发给在线服务**（ASR/LLM、云端机器、远程调试用的电脑等）：所有者 2026-11-03 撤销了原来“不上传任何在线服务”的禁令。真实素材测试不放云端（合成测试覆盖了逻辑，传输不划算）：平时在 Mac 上跑，Windows 首发前在所有者的电脑上跑一次（开发者判断，所有者 2026-11-03 同意）。
  应用给用户的 agent 说明书里同样**不写**禁止外发的规定，用户的数据由用户自己决定（[外部调用](docs/architecture/agent.md)）。

## 6. 验证纪律

- 所有者在 Codex 做音频任务时优先用 GPT 原生听辨。先确认本会话能接收实际音频，audio-mcp 只按需辅助测量。缺少音频输入时继续确定性检查，明确哪些片段尚未听过。
- 先单元测试和合成测试，再用真实素材小批验证；**不全库跑模型**。怎么跑见 [测试指南](docs/development/testing.md)。
- 提交前跑和改动相关的测试，e2e 只跑相关的文件；动到 Core 命令、文案、界面时跑对应的目录检查、`i18n:check`、typecheck。
- **全量 e2e 只在正式更新版本号之前跑**（所有者 2026-11-04），一般提交不跑，汇报里说明跑了哪些就行。
- “运行成功”不等于“质量好”；没有实测证据不宣称可用；“provider 可用”不等于“实测通过”。
- **Windows 上没实测的功能一律标“未验证”**：云端测过的（合成素材）可以说云端通过；真实素材、DirectML、PyMSS Studio、声音、REAPER 要在实机上验过才算；发布说明里如实写没验证的部分。
- 界面自动化或人工点击只补充自动化证明不了的东西；验证够了就停。

## 7. 和所有者沟通

- 用中文、平白的话；少用术语，必须用时顺带解释。
- 要所有者拍板时：给两三个选项，各自的代价说清楚，写明推荐哪个、为什么。所有者常常成批地简短回答。
- 汇报说清：做了什么、怎么验证的、结果如何、还有什么没做或不确定；最后给一份能照着检查的清单（在哪看、该看到什么）。
- 所有者的原话是决定的依据：记进对应主题时保留日期和原话要点。

## 8. 禁区与数据安全

- **不要打开**旧版仓库和交接包存档里的任何东西（位置见 `AGENTS.local.md`）。旧版没有兼容义务，不参考它的表结构、接口、文件布局。
- **不要操作所有者正在使用的应用**（`/Applications` 里的发布版和它的日常工作区）。开发版只用仓库里的 `dev-workspace/`；要用真实资料复现问题，用 `tools/clone-workspace` 克隆一份（[隔离环境](docs/development/setup.md)）。
- 只在本项目目录里写东西（开发工作区、克隆都在仓库里且不进 Git）。
- **发布以后，数据库迁移必须保留已有数据**：新迁移写新文件（`store/migrations/00NN_*.sql`，只增不改旧文件），在所有者真实资料的克隆上验证过再发布；不能“清空重来”。
- PyMSS Studio 按用户选择走 worker 或 Studio 自带的 CLI（[分离](docs/features/separation.md)）。只列本地已装且受支持的模型，允许 Studio 在推理时自行补下载文件。不修改它的环境，不替它装依赖。

## 9. 代码约定

- **技术定型不换**：对齐只用 pydomino；文本前端 pyopenjtalk-plus + tsqyomi；音高 FCPE；拉平 PC-NSF-HiFiGAN；分离调用 PyMSS Studio。其余选择见[架构](docs/architecture/overview.md)。
- **Core 命令**：在 `core/ottosmasher/core/server.py` 的 `_register` 登记（作用类别 + 参数/返回类型 + 一句英文说明 + `layer`），参数与返回写成 `core/ottosmasher/api/types.py` 里的 TypedDict；
  改完运行 `tools/uv run python -m ottosmasher.api.catalog` 重新生成 `docs/api/commands.json` 与 `app/renderer/api/generated.ts`（测试检查是否最新）。
  前端 `call()` 不写类型参数，按命令名推断；不在页面里手写 Core 返回值的接口。新错误码登记到 `core/ottosmasher/core/errors.py` 的 `ERRORS` 并在 zh-CN.json、en.json、ja.json 都加 `error.<码>`。
  给 agent 用的命令同步改说明书（`core/ottosmasher/cli/guide/reference/`，中英各一份）；提到这个命令的 skill 也要改（`guide/skills/{en,zh-CN}/`，测试核对两份逐节对应）。
- 用户可见文案一律走文案资源（`app/renderer/i18n/locales/<lang>.json`，`t(key, 参数)`；只翻译文字，数字日期用统一格式），不在代码里写死中文；加文案要中文、英文、日文一起加（`i18n:check` 核对键和参数）；
  `core/` 的代码（注释和文档字符串以外）不写中日文字面量（`i18n:check` 检查）；Core 错误返回“错误码 + 参数”。
- 每个时间值都要明确所属时钟（原片秒 / 音轨局部时间（秒） / 文件秒 / 采样显示坐标）；换算只走 `domain.mapping` 一处。
- 不静默回退、不静默降级、不静默替换（P6）；未知不是零（P7）。
- 算法按对应功能文档的规则和参数复现，不顺手“优化”；改变结果的想法先写提议。
- **界面控件只从 `app/renderer/components/` 取**（所有者 2026-10-07）：按钮、输入、列表（统一选择规则）、右键菜单、锚定小面板、表格、分段选择、条件块、批量条、进度条、空状态、确认框、工作台等。
  页面里不许手写这类控件（包括原生 `<input type="checkbox">`、自己拼的菜单或弹层）；缺了先补进组件库并加到组件样张页，再在页面里用。界面的统一规则见 [交互约定](docs/architecture/interface.md)。
- 引擎层（`media`、`lang`、`models`、`domain`、`algo`）不引用资料库与 Core 业务服务，仅允许依赖 core.errors（[架构边界](docs/architecture/overview.md)，`test_engine_boundary` 检查）。
