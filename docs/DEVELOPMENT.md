# 开发与维护

[隔离环境与启动](development/setup.md) · [测试](development/testing.md) · [升级与恢复](development/migration.md) · [发布](development/release.md) · [故障排查](development/troubleshooting.md)

> **存档 · 重构前的接手与发布说明**。以下正文仅供追溯，含已失效的规则、命令与版本描述。维护请从[现行开发文档](README.md)进入，旧编号见[迁移对照](history/maintenance-migration.md)。

<details>
<summary>展开迁移前原文（仅供追溯）</summary>

# 从源码运行、开发与测试

给开发者看的；普通用户看 [README](../README.md) 和 [用户说明](user/README.md)。

- 开发规则与**文档地图**：[AGENTS.md](../AGENTS.md)（先读它：每份文档回答什么、什么时候查）
- 架构：[ARCHITECTURE.md](ARCHITECTURE.md)；现行决定（含界面规则）：[DECISIONS.md](DECISIONS.md)；路线图与未结事项：[ROADMAP.md](ROADMAP.md)
- 原始需求规格：[spec/](spec/README.md)（文档与代码里“规格 xx §y”“R4.4”“S11.3”指它）；过程记录：[history/](history/README.md)

日常改动和验证结果记在提交说明里。需要长期维护的决定更新 DECISIONS，接口和进程关系更新 ARCHITECTURE，未结事项更新 ROADMAP；字幕与说话人方法的经验追加到现有 [研究记录](history/retiming-and-speakers-research.md)。

## 接手 0.3.0 开发版

先看 [DECISIONS §1](DECISIONS.md#1-产品定位与分工) 的产品分工，再看 [ROADMAP](ROADMAP.md) 区分已实现、待验证和暂缓事项。优先完善能被人直接使用、也能由 Agent 组合调用的工具。新增检索指标要说清单位、缺测、适用对象和是否影响筛选。创作策略留给使用者，不把特定角色或歌曲的处理经验固化成应用流程。

整季检索的用户路径见[字幕候选](user/how-to.md#让字幕自动生成采样候选)。检索、试听和拖出都应接受候选，编辑或提交任务时要区分跟随台词的候选和已保存的范围。回归看 `test_subtitle_candidates.py` 和 `e2e/sources-batch.spec.ts`。

术语“角色声库”已更名为“活字声库”，内部 `voiceLibrary.*` 和已有工作区不改名。

| 改动范围 | 应先核对 | 相关测试 |
|---|---|---|
| 导入、改轴、拆合 | ARCHITECTURE §4.3、§4.5。库内文字、声音上的标注和外部字幕分别维护 | `test_speech_service.py`、`test_subtitle_quality.py` |
| 发音检索、活字声库 | §4.11。先看 `pronunciation.py` 的共享匹配，排序看 `voice_library_filters.py`，收藏和版本看 `voice_library.py`。`VoiceCell` 负责听选，`VoiceRecordingWave` 负责标记 | `test_voice_library.py`、`e2e/voicebanks.spec.ts` |
| 交给下游 | HiFiShifter 用 `voice_handoff.py`。UTAU 直接导出收藏。`voicebanks.*` 仅处理训练语料。两类包共用后台导出与发布目录的处理 | `test_voicebank_export.py`、`test_voicebanks.py`、`test_voice_library.py` |

### 从 0.2.0 起验证升级

兼容起点为结构 0018。合成测试用 `tools/uv run python -m pytest core/tests/unit/test_db.py core/tests/unit/test_storage.py`，覆盖 0018、0020、0026、0028、0029 到最新、备份解包、再打开、失败保护和清理边界。发布前还需在 Windows 上实测回收站、文件占用和低空间失败。

2026-12-22 在 macOS 上用两份真实数据库隔离副本验证 0029 → 0031。主库分别约 604 → 431 MiB、601 → 414 MiB，新建 ZIP 分别约 158、152 MiB。解包并按行号逐行核对原素材、采样、测量、任务、撤销变更、声库条目、音素组、资产存储与声音资产，二次打开不再生成备份。数据有开发历史，只用于验证大库，不代表普通用户的升级路径。

### 从 0.2.2 升级

`store/db.py` 在升级前先将用户数据库备份到 `Data/Backups`。从结构 0020 顺序运行 0021–0026。前两步新增语料项目与角色录音，随后将对齐版本归入独立音素组、回填已知台词关联、保留旧核准记录，最后增加单集质检表。升级不要求重跑模型。旧开发版项目的隐藏和固定区兼容在读取时处理，无需删库或重建收藏。

- 合成回归用 `tools/uv run python -m pytest core/tests/unit/test_db.py core/tests/unit/test_speech_service.py -k 'migration or 0023'`，覆盖直接升级、分步升级、原备份和再次打开。
- 2026-12-13 在 macOS 上对真实开发克隆的 0020 备份再复制后迁移。升级前后对比逐行摘要，113,285 条文本段、18,974 条采样和 27,562 条对齐记录的内容一致。对齐比较 ID、音轨、状态、手修标识和结果，归属键按设计变更。启用的 20,538 条中含 6 条手修。SQLite 快速检查、外键检查、旧备份内容和二次打开均通过。仅验证数据库路径，未验证 Windows 或正式安装包。
- 2026-12-19 在 macOS 两份隔离副本上验证 0026 → 0027。日常库的 113,285 条台词段、18,974 条采样、21,457 个音素组和 2 个筛选器，以及歌唱库的 244 条采样和 244 个音素组均保留。对比 46 张表的逐行摘要，仅迁移记录和采样库活动标签状态发生变化。两个副本都没有旧命中，清除旧结果的行为另用合成数据覆盖。备份对比、快速检查、外键和再次打开通过。
- 新增迁移后用最新克隆重验。需要退回旧版时先退出应用并保全当前工作区，使用升级前的完整工作区副本。自动数据库备份不包含媒体，不要让旧版直接打开升级后的库。

## 准备环境（macOS arm64）

全部装在仓库内（AGENTS.md §4）：不用系统的 `uv` / `npm`，用 `tools/uv`、`tools/npm`，它们把缓存和安装目录设到仓库里。

```bash
tools/uv sync                                         # Python 3.12 与 Core 依赖 → .venv/
tools/npm install                                     # Node 依赖与 Electron → node_modules/
tools/uv run python tools/fetch_third_party.py           # libmpv、mpv 头文件、模型支持文件、pydomino 源码 → third_party/（校验 SHA-256）
bash tools/build_media.sh                              # Windows 仅这一步在 MSYS2 UCRT64 运行
tools/uv run --with setuptools --with 'cython>=3.3,<4' python tools/build_media.py
tools/uv run --with setuptools python tools/build_domino.py   # pydomino 的 Viterbi 解码扩展 → third_party/native/<平台>/
node tools/build-native.mjs                           # mpv 渲染桥（Electron 原生扩展）
```

macOS 的 ffmpeg / ffprobe 命令只用于合成测试素材、外部脚本和独立验收。libmpv 是编好的压缩包（`tools/third_party.json`），要换版本时改 `tools/build_libmpv_macos.sh`，推送后由云端重新编译（`.github/workflows/build-libmpv.yml`），再把产物传到 Release `third-party-1`。

**模型权重**放在工作区的 `Models/` 下；开发工作区是仓库内的 `dev-workspace/`（不进 Git）。
两种办法：启动后在 设置 → 环境与模型「下载缺少的模型」，或手动按 `core/ottosmasher/models/registry.py` 里的直链下载后放进
`dev-workspace/Models/<子目录>/`。四个文件共约 190 MB。

### Windows（x64）

日常不需要 Windows 电脑：推送后云端自动在 Windows 上构建、测试、打包（`.github/workflows/windows.yml`）。要在实机上开发时：装 [uv](https://docs.astral.sh/uv/)、Node 26、Git for Windows、Visual Studio 的 C++ 桌面开发组件，在 Git Bash 里执行上面的命令，其中 build_media.sh 使用 MSYS2 UCRT64（工具清单见 .github/workflows/windows.yml）。为测试和生成图标将 third_party/media-tools/ffmpeg/bin 加入 PATH。没有界面的机器用 `tools/uv run python tools/fetch_models.py` 下载模型。

**云端查问题**：`gh run list` / `gh run view <id> --log-failed` 看结果；`gh run download <id> -n e2e-results` 取失败截图（`failure.png`）和 Core、任务日志。卡死时单跑一个测试并导出全部线程的调用栈（写进工作区的 `Data/Logs/hang-dump.log`）：`gh workflow run windows.yml --ref <分支> -f spec=e2e/xxx.spec.ts`。

## 运行

```bash
OTTO_DEV=1 tools/npm start          # 构建并启动（开发模式：工具页有任务自检与 mpv 探针）
```

也可以在访达里双击仓库根目录的 `start OttoSmasher.command`。

## 测试

```bash
tools/uv run python -m pytest core/tests                 # Core 单元与进程级测试
tools/npm test                                        # 前端单元测试（vitest）
tools/npm run typecheck                               # TypeScript 类型检查
tools/npm run i18n:check                              # 源码里没有写死的中日文、文案键齐全
tools/npm run e2e                                     # Playwright 驱动真实 Electron（临时工作区、静音输出；默认看不见窗口，不抢前台、不挡鼠标，要看窗口设 OTTO_E2E_FOREGROUND=1）
```

- 真实素材（第三方版权内容，不复制进仓库、不进 Git，见 AGENTS §5）：设 `OTTO_FIXTURES=<素材目录>` 再跑
  pytest 或 `e2e/real-*.spec.ts`；需要模型的测试另要 `dev-workspace/Models`。
- `OTTO_STRICT_API=1`：Core 核对每个命令的返回值与命令目录一致。
- Core 命令改了之后：`tools/uv run python -m ottosmasher.api.catalog` 重新生成 `docs/api/commands.json` 与 `app/renderer/api/generated.ts`。
- 3 万条合成库的性能测试：`OTTO_PERF_WS=.cache/perf/ws tools/uv run python -m pytest core/tests/perf -s`。

### Agent 接入相关回归

- CLI 参数、会话、工作区发现及返回结构：`core/tests/integration/test_cli.py`、`core/tests/unit/test_cli_instances.py`、`core/tests/unit/test_cli_guide.py`。
- 模型列表缓存、拉平和缓存读取：`core/tests/unit/test_separation.py`、`core/tests/unit/test_flatten_service.py`、`core/tests/unit/test_acoustic.py`；继续使用 fake_studio 和合成音频。
- 按 `otto guide audio` 分别验证原生音频输入与缺少输入的会话。用带上下文的短片核对实际接收和时间映射。仅测量或导出时不标已听。
- 可选的外部 audio-mcp：用短音频分别试 view、analyze 和任务需要的 transcribe，保存输出及时间映射；调用失败时保留逐项错误。此前合成短 WAV 的 view／analyze 和错误传递已通过，转写及真实字幕完整流程另做内容验证。
- 下次 Windows 回归继续用现有 pytest／fake_studio／Playwright：覆盖 CP1252 与 GBK 环境的 CLI UTF-8 输入输出、中文和日文路径，以及系统区域名称的 skill 语言选择。中文 Windows 还需实机检查启动、导入、分离、导出和 REAPER；更改应用语言或 chcp 不等于中文系统实测。
- Windows 实机复测：在原 agent 宿主确认 JSON 参数、命名管道权限、缩放和实际声音；第三方宿主的 Full Access 接法按各自环境验证。较低能力模型的流程遵循也需通过实际任务观察。

## 发布

两个平台的发布包都由云端构建（macOS 在 macOS 15 上，Windows x64 为正式版），传到同一个 GitHub Release（所有者说要发才发）；除 PyMSS Studio 外模型随包。

GitHub 已于 2026-11-02 停用 macOS 14 runner，现用 macOS 15。打包仍检查二进制的最低系统版本；本轮冒烟不代表在 macOS 14 上实测通过。原生媒体库按 macOS 14 部署目标构建。

**构建前先跑全量 e2e**（所有者 2026-11-04）：`tools/npm run e2e` 全部通过后才更新版本号。一般提交只跑相关的文件。

**版本号**（所有者 2026-10-31）：默认递增修订号，`--bump-minor` 递增次版本号并将修订号归零（`package.json`、`package-lock.json`、`pyproject.toml`、`core/ottosmasher/__init__.py`、`uv.lock` 一起改），
提交“版本 x.y.z（构建）”并打**本地**标签 `vx.y.z`；要求没有未提交的修改（包对应一个提交）。`--no-bump` 按当前版本重新构建。
两端首次创建草稿时使用 `tools/release_notes.md`，后续只上传附件，保留人工编辑的正文。Mac 打包也将模板复制到 `out/release/RELEASE_NOTES.md` 供本地编辑。

**发布助手**（macOS 开发机，需已登录 gh）。运行 `tools/release -i`。Lazygit 可用 `cp -n tools/lazygit.yml "$(git rev-parse --git-path lazygit.yml)"` 配置 F8，已有仓库配置时手动合并 customCommands。按 p 仅预览默认修订版，s 查询，r 继续推送或等待。其他选择显示目标版本并在执行前确认。命令行直接执行，无二次确认。

- `tools/release minor --dry-run` 预览。支持 major/1、minor/2、patch/3（默认）或 `--version 0.5.2`。可用 `--commit "说明"` 在测试前提交全部未忽略改动，测试失败会保留该提交。
- `tools/release 3 --local-retries 2 --cloud-retries 3 --open` 先构建前端并跑全量 Playwright，再升版，一次原子推送 main 和本版标签。按标签和提交跟踪双平台工作流，检查草稿包含两份非空 ZIP、对应校验文件及草稿正文，正文仍是模板时提示补写更新。文件内容和发布文案仍需按下方第 3 步审核。
- macOS 标签构建未分配到托管构建机时，默认分支的 `retry-macos.yml` 在 Linux 上自动串行重排原构建，最多共 21 次尝试（含首次和手动重跑）。推送成功后即可关机，F8 不重复申请。此规则独立于本地重试选项。要停止，请先取消云端「macOS 构建机重试」，再取消排队的 macOS 作业。旧构建可在该工作流手动输入 run ID 接管。
- 默认本地每个失败用例、云端每个平台各额外重试两次。可用 `--retries N`、`--no-retry` 或 `--retry-until-pass`（本地失败重跑全套，云端重跑失败任务，可能持续消耗 CI 额度）。F8 等待构建或读取草稿时若断网，会在 5、10、20、40 秒后重连，之后每 60 秒尝试一次。保持终端打开即可，恢复后继续同步原标签和提交。断网等待不计入构建重试次数和等待时限。云端默认等待 180 分钟，`--timeout 0` 不限时。取消的任务需人工处理。
- `--no-wait` 推送即退出，退出后没有自动重试。用 `tools/release --status` 只读查看，或在升版提交上用 `tools/release --resume` 继续，重试预算重新计算。升版前失败重新运行原命令，已提交的不要再加 `--commit`。助手不会正式发布。测试助手用 `tools/uv run --no-sync python -m pytest tools/test_release.py`。

**手动发到 GitHub**（所有者 2026-10-31：只在所有者明确说要发布时才做）：
1. 获得发布授权且全量 e2e 通过后，0.2.2 → 0.3.0 用 `tools/uv run python tools/package_mac.py --bump-only --bump-minor` 升版本、提交并打本地标签。常规修订去掉 `--bump-minor`。
2. 推 `main`，再**只推这一版的标签**：`git push origin vx.y.z`（不用 `--tags`）。标签会触发 `macos.yml` 和 `windows.yml`，打包和发布包冒烟都通过后，ZIP 和 `.sha256`会进这个标签的 Release 草稿。已经发布的 Release 不会被覆盖。
3. 在 GitHub 草稿的下载说明上方，按本版与上一版标签之间的实际变化写几条用户能感知的更新，必要时提示升级风险。写法见 DECISIONS §14。**发之前给所有者过目**。
4. 所有者过目后发布：`gh release edit vx.y.z --draft=false --latest`。

需要核对用户实际下载的版本时，使用 Release 里的 macOS ZIP。

**本地打包替换**经所有者明确要求后，运行 `tools/uv run python tools/package_mac.py --no-bump --no-zip`。用 `OTTO_PACKAGED_E2E=1 tools/npm exec -- playwright test e2e/packaged.spec.ts` 在隔离工作区检查安装包。确认应用已退出，保留旧包备份，替换后用 `codesign --verify --deep --strict /Applications/OttoSmasher.app` 检查签名。记录提交号和备份路径以便区分同版本构建。本地包使用固定媒体工具和本机编译的 mpv 渲染桥、pydomino 扩展，不用于发布。

**版本固定**：Python 版本写在 `.python-version`；工作流里的 uv 版本写在 `setup-uv` 的 `version`，因为同一个 Python 版本在不同 uv 下可能下载到不同的构建；其他 Python 依赖由 `uv.lock` 固定。升级 Python 时这几处一起改，并确认本机 uv 也能下载到这个版本。

Windows 的 native 任务在缓存缺失时编译一次，经原生媒体测试后缓存平台模块、许可和随包源码。core、app 和 package 必须读取相同缓存。缓存键包括 Python 版本、第三方清单、原生源码、构建脚本和工作流。仅升版可复用 main 的缓存。若缓存被清理，重跑整个工作流。普通推送不上传到 Release，版本标签触发两端构建并更新草稿。

**媒体库**。修改源码版本时更新 tools/third_party.json 的固定地址和 SHA，换版本用干净的 third_party/media-build 目录。两端按上面的两步从源码编译，产物和 _domino 放在同一平台目录。不要安装 PyPI 的 av 二进制替代。运行 tools/uv run pytest core/tests/unit/test_native_media.py 核对许可、帧数、声道及无外部程序时的往返。打包前核对 licenses/media-sources/、上游声明和 ROADMAP L93，另做替换兼容动态库的验收。

Windows 还要在所有者的电脑上过一遍真实素材、DirectML、PyMSS Studio、声音和 REAPER（大版本时）；真实素材不放云端（AGENTS §5）。

构建前要有：上面“准备环境”的全部产物（`.venv`、`third_party/`、mpv 渲染桥、pydomino 扩展）、`dev-workspace/Models` 里四个模型（脚本按 SHA-256 核对）、
自建的原生媒体库和第三方许可材料。
包是 ad-hoc 签名、没有公证（没有 Apple 开发者证书），README 写了用户第一次打开的办法。
布局与原因见 [ARCHITECTURE.md §14](ARCHITECTURE.md)，随包组件与许可见 [THIRD_PARTY.md](THIRD_PARTY.md)。

## 开发版与发布版并存（所有者 2026-10-31）

同一台电脑上既装着发布版日常使用、又在源码里修 bug 时：

- **只在身份上区分，行为一样**：源码运行叫 **OttoSmasher Dev**（窗口标题、程序坞角标 “Dev”、界面缓存在 `~/Library/Application Support/OttoSmasher Dev`），
  顶栏在页面标题旁显示当前工作区（两个版本都显示，悬停看完整路径与版本）。两者的其余差别（默认工作区、Python、模型、媒体工具的位置）
  都在 `app/main/main.ts` 与 `app/main/paths.ts` 的“源码运行 / 发布版”分支里；不要在开发版里藏功能、改默认值或让结果只在一边出现。
- **数据分开**：发布版用 `~/Documents/OttoSmasher Workspace`（日常资料），源码运行用 `dev-workspace`（测试数据）。**不要让开发版打开日常工作区**：
  开发版的表结构常常更新，打开就会把它升级，旧的发布版就打不开了。同一个工作区不能被两个 Core 同时打开（工作区锁，后开的报错退出）。
- **在真实资料上复现 bug**：`tools/clone-workspace [名字]` 把日常工作区 APFS 克隆到 `dev-workspace-clones/<名字>/`（几秒、几乎不占空间；数据库用在线备份，应用开着也一致；
  删掉原实例的 agent 端点与锁），再按它打印的命令用 `OTTO_WORKSPACE=… tools/npm run dev` 启动开发版。用完删掉那个文件夹。
  `--from` 换源、`--to` 换目标（例如 `tools/clone-workspace --from dev-workspace --to ~/Documents/OttoSmasher\ Workspace` 把开发用的工作区整个变成发布版的日常工作区）。
- **切换与测试**：顶栏工作区名可新建、打开或复制。开发版与发布版分别记最近目录。测试用 `OTTO_USER_DATA` 隔开历史与语言设置。用 `OTTO_WORKSPACE` 指定启动工作区可覆盖上次选择。应用内副本会把内部原素材路径改到新目录，外部引用仍共用。
- **`otto`**：仓库里一律用 `tools/otto`，日用版用 `~/.local/bin/otto`。多库同时运行时显式传 `--workspace`。例如 `tools/otto --workspace "$PWD/dev-workspace" status`，接着用同一路径调用。应用内切换后旧连接会断开。
- **流程**：日常遇到 bug → 记下日志（`Data/Logs/`、任务的 `Data/Jobs/<id>/log.txt`、agent 的 `otto session`）→ 克隆工作区、开发版复现、修好、测试 → 提交 → `tools/package_mac.py`（版本加一）
  → 替换“应用程序”里的旧版。新版第一次打开日常工作区会升级数据库，升级前自动备份到 `Data/Backups/`；保留上一版 ZIP 以便换回（换回时连同备份一起恢复）。
- **回退原始对齐结果**：只读逐条 JSON 的旧版需要先恢复 `Data/Jobs/<id>/items/<序号>.json`。新版的 `alignment-results.zip` 每个条目是一个 MessagePack `dict[int, bytes]`，键是结果序号，值是原 JSON 字节。恢复时保持已有 JSON，写回缺少的文件。也可直接还原升级前的完整工作区快照。


</details>
