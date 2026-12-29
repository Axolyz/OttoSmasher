# 按风险选择验证

先单元和合成，再按需小批真实资料。开发提交只跑相关的端到端文件。正式升版前才跑全量 e2e。以下命令按改动范围选用。

```bash
tools/uv run python -m pytest core/tests                 # Core 单元与进程级测试
tools/npm test                                        # 前端单元测试（vitest）
tools/npm run typecheck                               # TypeScript 类型检查
tools/npm run i18n:check                              # 源码里没有写死的中日文、文案键齐全
tools/npm run e2e -- e2e/search.spec.ts                                     # Playwright 驱动真实 Electron（临时工作区、静音输出；默认看不见窗口，不抢前台、不挡鼠标，要看窗口设 OTTO_E2E_FOREGROUND=1）
```

- 真实素材（第三方版权内容，不复制进仓库、不进 Git，见 AGENTS §5）：设 `OTTO_FIXTURES=<素材目录>` 再跑
  pytest 或 `e2e/real-*.spec.ts`；需要模型的测试另要 `dev-workspace/Models`。
- YY1-01 的节奏、检索、拉平和视频交接测试可用 `OTTO_YY1_EPISODE` 直接指向原片绝对路径。未指定时仍从 `OTTO_FIXTURES/episodes/YY1-01` 查找。用 `OTTO_REAL_OUT` 指定独立的对照输出目录，默认写到 `.cache/compare` 下的对应子目录。拉平用例只另存新成品，旧参考在 `OTTO_FIXTURES/reference/YY1-01_flatten` 原地对照。
- [S4 拉平数值对照](../../core/tests/integration/test_real_flatten.py)沿用生成参考时的对齐窗口，前后各扩 0.65 秒。只在该测试的临时工作区设置。[现行默认容差](../features/speech-analysis.md)为 0，句尾元音边界可能不同，核对新库时要另记实际处理区间和音高。
- 遇到 `test_range_equals_full_decode[m4a-indexed]` 失败，先记下生成斜坡素材的 `ffmpeg -version`。对照 [L89](../ROADMAP.md) 核对区间长度、偏移和幅值差。macOS arm64 上若已有仓库内的 9.0.1，可单次运行 `PATH="$PWD/third_party/media-tools/macos-arm64/bin:$PATH" tools/uv run python -m pytest core/tests/unit/test_decode.py`。两次结果分别记录，保留逐样本相等断言。
- `OTTO_STRICT_API=1`：Core 核对每个命令的返回值与命令目录一致。
- Core 命令改了之后：`tools/uv run python -m ottosmasher.api.catalog` 重新生成 `docs/api/commands.json` 与 `app/renderer/api/generated.ts`。
- 3 万条合成库的性能测试先运行 `tools/uv run python tools/synth_library.py`。默认写入 `.cache/perf/ws`。生成器在同级临时目录建库，成功后**替换整个目标子目录**。新旧库会同时占用空间，目标只用专门的测试目录，不能经过符号链接。再运行 `OTTO_PERF_WS=.cache/perf/ws tools/uv run python -m pytest core/tests/perf -s`。默认每项 3 轮，核对检索覆盖和各轮命中数，分别记录各查询首轮和后续轮次的中位数。各查询共用进程池。可用 `OTTO_PERF_RUNS` 指定轮数、`OTTO_PERF_OUT` 将报告写到单独目录（默认 `.cache/perf`）。
- 只检查合成工具和列表接口时，运行 `tools/uv run python -m pytest core/tests/perf/test_synth_library.py`。它用 3 条采样建临时库，通过严格类型检查读取原片列表、音频流和采样页，无需预建大库。

| 改动 | 选择用例并核对 |
|---|---|
| 原片、字幕与改轴 | test_sources、test_subtitle_import、test_subtitle_quality、test_translations、test_subtitle_candidates，核对原片时钟、来源和自动与人工的区别 |
| 音素与节奏 | test_speech_service、test_rhythm_algo、test_stretch、test_speech_search，区分可读、合并、量化、候选、变速与排序 |
| 标签页与发音 | test_search_service、test_sample_filter、test_voice_library、e2e/search.spec.ts，检查范围继承、筛选、切换和重启 |
| 媒体与交接 | test_decode、test_handoff、test_ot1、test_video_export、test_materials，区分定位、编码、文件内容、来源证据及下游实收 |
| 任务与资料 | test_edits、test_scheduler、test_db、test_storage、test_workspace_ops，检查取消、失败、并发、恢复和旧版本迁移 |
| 文档与契约 | tools/uv run python tools/check_docs.py；Core 命令另跑 test_api_catalog、test_cli_guide、i18n:check 和 typecheck |

单元文件均在 [core/tests/unit](../../core/tests/unit)，按需传完整路径。Playwright 真实启动 Electron，需另查失败日志和截图。CI 云端只用合成素材。

### Agent 接入相关回归

- CLI 参数、会话、工作区发现及返回结构：`core/tests/integration/test_cli.py`、`core/tests/unit/test_cli_instances.py`、`core/tests/unit/test_cli_guide.py`。
- 模型列表缓存、拉平和缓存读取：`core/tests/unit/test_separation.py`、`core/tests/unit/test_flatten_service.py`、`core/tests/unit/test_acoustic.py`；继续使用 fake_studio 和合成音频。
- 按 `otto guide audio` 分别验证原生音频输入与缺少输入的会话。用带上下文的短片核对实际接收和时间映射。仅测量或导出时不标已听。
- 可选的外部 audio-mcp：用短音频分别试 view、analyze 和任务需要的 transcribe，保存输出及时间映射；调用失败时保留逐项错误。此前合成短 WAV 的 view／analyze 和错误传递已通过，转写及真实字幕完整流程另做内容验证。
- 下次 Windows 回归继续用现有 pytest／fake_studio／Playwright：覆盖 CP1252 与 GBK 环境的 CLI UTF-8 输入输出、中文和日文路径，以及系统区域名称的 skill 语言选择。中文 Windows 还需实机检查启动、导入、分离、导出和 REAPER；更改应用语言或 chcp 不等于中文系统实测。
- Windows 实机复测：在原 agent 宿主确认 JSON 参数、命名管道权限、缩放和实际声音；第三方宿主的 Full Access 接法按各自环境验证。较低能力模型的流程遵循也需通过实际任务观察。

## 性能与可观察性

规划参照为 1 万条采样单页摘要低于 3 秒，约 3 万条、每条约 3 秒的常见检索争取 30 秒内完成。属于设计目标，非跨平台实测保证。冷启动、建索引和已准备检索分别计时。原片先播放再补波形，范围截停交给原生引擎，任务列表用轻量摘要，避免把整批结果推到渲染进程。大库手测先用 [合成工具](../../tools/synth_library.py)，需要实声时只抽取小批。

## 证据的适用范围

没有实际素材或音频输入时报告未核验部分。声学质量需要听辨，不用 HTTP 返回值、成功退出或模型可加载代替。Windows 分开写合成、实机、声音与 DAW 的实测状态。性能测试记录平台、数据量、冷热状态和耗时分布，避免把阶段实验数字当成保证。重复失败先保留输入和证据，参照[故障排查](troubleshooting.md)。

## 文档与规则检查

在仓库根运行 `tools/uv run python tools/check_docs.py`。

- **能进来吗？** 三语 README、AGENTS、CLAUDE 和开发审查 Skill 都应直接链接到[开发导航](../README.md)。从导航应能走到产品分工、功能、架构、开发和[全栈教程](../learning/README.md)中的每一篇 Markdown。
- **能查到依据吗？** 检查以上文件和路线图中的 Markdown 行内链接。代码与测试用相对链接指向文件，排障入口尽量直达判断所在小节。历史链接在说明中标明“追溯”。
- **还要人工核对什么？** 脚本检查本地文件、常用标题锚点和旧入口引用。它不解析代码块、裸路径和复杂嵌套链接，不访问网络。链接有效仍需对照实现与测试。自动生成目录和 TypeScript 是否同步由 [API 测试](../../core/tests/unit/test_api_catalog.py)核对。

修改检查器后运行 `tools/uv run python -m pytest tools/test_check_docs.py`。需要独立验证设计判断时使用[开发审查技能](../../.agents/skills/docs-audit/SKILL.md)，不要把预期答案交给受测会话。
