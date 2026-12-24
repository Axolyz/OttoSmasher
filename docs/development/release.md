# 双平台构建与发布
> 迁移草稿，验收前沿用原开发依据。

**授权分开处理。** 仅按所有者明确要求构建或发布。推送分支不代表已获发版授权。对外版本查 [Releases](https://github.com/Axolyz/OttoSmasher/releases)，仓库版本、标签、可下载草稿和已发布版本分别核实。

- macOS 14+ Apple 芯片，ad-hoc 签名；Windows 10/11 x64 免安装 ZIP，不签名。两端共同发布。压缩包检查可启动、模型、媒体库、许可、升级保护及随包 CLI。
- 2026-12-23 所有者要求 Release 简洁，列出实际用户变化和每平台一行下载说明，必要时提醒升级风险。校验文件另附，避免重复提交列表与安装教程。对未验证的 Windows 项目写明边界。

两个平台的发布包都由云端构建（macOS 在 macOS 15 上，Windows x64 为正式版），传到同一个 GitHub Release（所有者说要发才发）；除 PyMSS Studio 外模型随包。

GitHub 已于 2026-11-02 停用 macOS 14 runner，现用 macOS 15。打包仍检查二进制的最低系统版本；本轮冒烟不代表在 macOS 14 上实测通过。原生媒体库按 macOS 14 部署目标构建。

**正式升版前**运行 `tools/npm run e2e`，全部通过后才更新版本号。一般提交只跑相关的文件。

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
1. 获得发布授权且全量 e2e 通过后，次版本用 `tools/uv run python tools/package_mac.py --bump-only --bump-minor` 升版本、提交并打本地标签。常规修订去掉 `--bump-minor`。
2. 推 `main`，再**只推这一版的标签**：`git push origin vx.y.z`（不用 `--tags`）。标签会触发 `macos.yml` 和 `windows.yml`，打包和发布包冒烟都通过后，ZIP 和 `.sha256`会进这个标签的 Release 草稿。已经发布的 Release 不会被覆盖。
3. 在 GitHub 草稿的下载说明上方，按本版与上一版标签之间的实际变化写几条用户能感知的更新，必要时提示升级风险。**发之前给所有者过目**。
4. 所有者过目后发布：`gh release edit vx.y.z --draft=false --latest`。

需要核对用户实际下载的版本时，使用 Release 里的 macOS ZIP。

**本地打包替换**经所有者明确要求后，运行 `tools/uv run python tools/package_mac.py --no-bump --no-zip`。用 `OTTO_PACKAGED_E2E=1 tools/npm exec -- playwright test e2e/packaged.spec.ts` 在隔离工作区检查安装包。确认应用已退出，保留旧包备份，替换后用 `codesign --verify --deep --strict /Applications/OttoSmasher.app` 检查签名。记录提交号和备份路径以便区分同版本构建。本地包使用固定媒体工具和本机编译的 mpv 渲染桥、pydomino 扩展，不用于发布。

**版本固定**：Python 版本写在 `.python-version`；工作流里的 uv 版本写在 `setup-uv` 的 `version`，因为同一个 Python 版本在不同 uv 下可能下载到不同的构建；其他 Python 依赖由 `uv.lock` 固定。升级 Python 时这几处一起改，并确认本机 uv 也能下载到这个版本。

Windows 的 native 任务在缓存缺失时编译一次，经原生媒体测试后缓存平台模块、许可和随包源码。core、app 和 package 必须读取相同缓存。缓存键包括 Python 版本、第三方清单、原生源码、构建脚本和工作流。仅升版可复用 main 的缓存。若缓存被清理，重跑整个工作流。普通推送不上传到 Release，版本标签触发两端构建并更新草稿。

**媒体库**。修改源码版本时更新 tools/third_party.json 的固定地址和 SHA，换版本用干净的 third_party/media-build 目录。两端按准备环境中的两步从源码编译，产物和 _domino 放在同一平台目录。不要安装 PyPI 的 av 二进制替代。运行 tools/uv run pytest core/tests/unit/test_native_media.py 核对许可、帧数、声道及无外部程序时的往返。打包前核对 licenses/media-sources/、上游声明和 ROADMAP L93，另做替换兼容动态库的验收。

Windows 还要在所有者的电脑上过一遍真实素材、DirectML、PyMSS Studio、声音和 REAPER（大版本时）；真实素材不放云端（AGENTS §5）。

构建前要有：[准备环境](setup.md)的全部产物（`.venv`、`third_party/`、mpv 渲染桥、pydomino 扩展）、`dev-workspace/Models` 里四个模型（脚本按 SHA-256 核对）、
自建的原生媒体库和第三方许可材料。
包是 ad-hoc 签名、没有公证（没有 Apple 开发者证书），README 写了用户第一次打开的办法。
随包组件与许可见 [THIRD_PARTY.md](../THIRD_PARTY.md)。

自有程序代码、脚本与测试按 [MIT](../../LICENSE)；模型、第三方库、品牌与外来材料各按原许可，旧 GPL 发行版不追改。随包的 PC-NSF-HiFiGAN 需单独标注 CC BY-NC-SA 4.0。变更分发材料核对 [L93](../ROADMAP.md)。

[发布助手](../../tools/release.py) · [Mac 工作流](../../.github/workflows/macos.yml) · [Windows 工作流](../../.github/workflows/windows.yml) · [升级验收](migration.md)

## 随包目录和定位

[macOS](../../tools/package_mac.py) 组装 Electron 主程序和 Helper，逐个签名再签应用，资源在 Contents/Resources。[Windows](../../tools/package_win.py) 放在免安装目录的 resources，入口为 OttoSmasher.exe。不要让两个平台各自升版。

两端资源目录含 app（主进程、preload、界面、文案、mpv 桥和库）、python（随包 Python 和锁定依赖）、third_party（原生媒体、模型支持与扩展）、models（四份权重）、bin（CLI）、licenses。工作区 Models 的同名权重优先。核对[主进程路径](../../app/main/paths.ts)与 [Core 资源](../../core/ottosmasher/resources.py)一致。程序目录按只读处理。发布包冒烟在授权的构建流程中用[隔离测试](../../e2e/packaged.spec.ts)，包括非英文路径、空库、随包模型、原素材登记和 CLI。
