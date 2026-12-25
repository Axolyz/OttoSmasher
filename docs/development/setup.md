# 准备开发环境并隔离资料

在仓库根目录运行。新机器先核对 [.python-version](../../.python-version)、[package.json](../../package.json)、[第三方清单](../../tools/third_party.json) 和目标平台构建脚本。Python 只用 tools/uv，Node 包和脚本只用 tools/npm。不要全局安装。

## 准备环境（macOS arm64）

依赖与缓存都装在仓库内。

```bash
tools/uv sync                                         # Python 3.12 与 Core 依赖 → .venv/
tools/npm install                                     # Node 依赖与 Electron → node_modules/
tools/uv run python tools/fetch_third_party.py           # libmpv、mpv 头文件、模型支持文件、pydomino 源码 → third_party/（校验 SHA-256）
bash tools/build_media.sh                              # Windows 仅这一步在 MSYS2 UCRT64 运行
tools/uv run --with setuptools --with 'cython>=3.3,<4' python tools/build_media.py
tools/uv run --with setuptools python tools/build_domino.py   # pydomino 的 Viterbi 解码扩展 → third_party/native/<平台>/
tools/npm run native:build                           # mpv 渲染桥（Electron 原生扩展）
```

macOS 的 ffmpeg / ffprobe 命令只用于合成测试素材、外部脚本和独立验收。libmpv 是编好的压缩包（`tools/third_party.json`），要换版本时改 `tools/build_libmpv_macos.sh`，推送后由云端重新编译（`.github/workflows/build-libmpv.yml`），再把产物传到 Release `third-party-1`。

**模型权重**放在工作区的 `Models/` 下；开发工作区是仓库内的 `dev-workspace/`（不进 Git）。
两种办法：启动后在 设置 → 环境与模型「下载缺少的模型」，或手动按 `core/ottosmasher/models/registry.py` 里的直链下载后放进
`dev-workspace/Models/<子目录>/`。四个文件共约 190 MB。

### Windows（x64）

日常不需要 Windows 电脑：符合触发条件的推送会在 Windows 云端执行检查，纯文档变更跳过（`.github/workflows/windows.yml`）。要在实机上开发时：装 [uv](https://docs.astral.sh/uv/)、Node 26、Git for Windows、Visual Studio 的 C++ 桌面开发组件，在 Git Bash 里执行上面的命令，其中 build_media.sh 使用 MSYS2 UCRT64（工具清单见 .github/workflows/windows.yml）。为测试和生成图标将 third_party/media-tools/ffmpeg/bin 加入 PATH。没有界面的机器用 `tools/uv run python tools/fetch_models.py` 下载模型。

**云端查问题**：`gh run list` / `gh run view <id> --log-failed` 看结果；`gh run download <id> -n e2e-results` 取失败截图（`failure.png`）和 Core、任务日志。卡死时单跑一个测试并导出全部线程的调用栈（写进工作区的 `Data/Logs/hang-dump.log`）：`gh workflow run windows.yml --ref <分支> -f spec=e2e/xxx.spec.ts`。

## 指定隔离库

日常源码运行选用仓库内开发库。启动前确认路径，避免恢复到非预期目录。启动命令会构建前端并打开 Electron。

```bash
OTTO_WORKSPACE="$PWD/dev-workspace" OTTO_DEV=1 tools/npm start
tools/otto --workspace "$PWD/dev-workspace" status
```

需要复现真实资料问题时用 [tools/clone-workspace](../../tools/clone-workspace) 创建 APFS 副本。工具在线备份数据库、移除原实例锁和端点。外部原素材仍是引用，不得移动、覆盖或删除。复制应用内工作区的路径语义见[存储](../architecture/storage.md)。

```bash
tools/clone-workspace review
OTTO_WORKSPACE="$PWD/dev-workspace-clones/review" OTTO_DEV=1 tools/npm start
```

核对工具打印的工作区绝对路径，再从仓库根目录运行它给出的启动命令。旧提示中的 `tools/npm run dev` 也会设置 `OTTO_DEV=1` 并调用同一个 start。开发版绝不直接打开日常工作区。

- **只在身份上区分，行为一样**：源码运行叫 **OttoSmasher Dev**（窗口标题、程序坞角标 “Dev”、界面缓存在 `~/Library/Application Support/OttoSmasher Dev`），
  顶栏在页面标题旁显示当前工作区（两个版本都显示，悬停看完整路径与版本）。两者的其余差别（默认工作区、Python、模型、媒体工具的位置）
  都在 `app/main/main.ts` 与 `app/main/paths.ts` 的“源码运行 / 发布版”分支里；不要在开发版里藏功能、改默认值或让结果只在一边出现。
- **数据分开**：发布版用 `~/Documents/OttoSmasher Workspace`（日常资料），源码运行用 `dev-workspace`（测试数据）。**不要让开发版打开日常工作区**：
  开发版的表结构常常更新，打开就会把它升级，旧的发布版就打不开了。同一个工作区不能被两个 Core 同时打开（工作区锁，后开的报错退出）。

- **切换与测试**：顶栏工作区名可新建、打开或复制。开发版与发布版分别记最近目录。测试用 `OTTO_USER_DATA` 隔开历史与语言设置。用 `OTTO_WORKSPACE` 指定启动工作区可覆盖上次选择。应用内副本会把内部原素材路径改到新目录，外部引用仍共用。
- **`otto`**：仓库里一律用 `tools/otto`，日用版用 `~/.local/bin/otto`。多库同时运行时显式传 `--workspace`。例如 `tools/otto --workspace "$PWD/dev-workspace" status`，接着用同一路径调用。应用内切换后旧连接会断开。

[运行测试](testing.md) · [升级与恢复](migration.md) · [故障定位](troubleshooting.md)
