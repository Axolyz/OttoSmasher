# 进程、请求与取消

从 [main.ts](../../app/main/main.ts) 追到 [preload](../../app/preload/preload.ts)、[Core 分派](../../core/ottosmasher/core/server.py) 和 [帧协议](../../core/ottosmasher/core/rpc.py)。Electron 使用 IPC，Core 使用独立的标准输入输出通道。帧头是 4 字节大端长度，正文是 msgpack，最大 64 MiB。req 带 id、命令 m 和参数 p，res 同 id 返回 r 或 e（code、args），evt 带事件 e 和数据 d。Core 复制原始描述符后重定向系统标准流，避免 C 库日志污染和 Windows 子进程继承管道卡死。

| 工作 | 进程 | 说明 |
|---|---|---|
| 界面、波形绘制、检索画布 | 渲染进程 | 只做显示与交互；不做 O(采样数) 的计算 |
| 视频解码、音频输出、范围截停 | mpv 渲染桥（libmpv 原生线程） | 不受界面卡顿影响 |
| 拖出、剪贴板、窗口 | 主进程 | |
| 浏览、标签、编辑、设置、字幕预览 | Core | 写操作串行化到一个写连接 |
| 字幕导入、字幕采样创建、删除原片（含独立化物化） | Core（大批量作为轻量任务） | 原子事务 |
| 语音分析、音高测量与索引、拉平、分离 | 任务进程（模型通道） | 一个批量任务 = 一个进程处理全部条目（避免逐句起进程） |
| 单音指标、派生重建、视频片段导出 | 任务进程（轻量通道） | |
| 节奏、音高检索和单音指标筛选 | 检索进程池 | 交互式；可取消；写成固定结果 |
| 波形峰值、缩略图、频谱 | Core 的后台线程调用 PyAV，帧间检查取消 | 可清理缓存 |
| 命令行 `otto`（agent / 脚本） | 外部进程，经 Core 的本机端点 | 请求进 Core 主线程同一个队列；只在应用开着时可用 |

## 搜索的读写边界

[自动准备](../../core/ottosmasher/core/search_auto.py)启动补齐，资料变化合并 1.5 秒。开启 analysis.auto_prepare 时，对有分析的采样补建语音索引（每任务至多 500 条），对采样范围和默认人声或原混音补 F0（每任务至多 6 段）。按采样或段去重。改段触发后台重测是另一项设置，默认关。手动准备依然可用。

[检索服务](../../core/ottosmasher/core/search.py)校验条件、覆盖与范围快照，分片交给 [spawn 只读池](../../core/ottosmasher/core/search_worker.py)。检索热路径只读准备好的特征，不在查询里解码或跑模型。回主线程写入固定结果，再发完成事件。旧响应按请求代次丢弃，界面按变更范围更新现有行，不把旧列表静默改排。见[标签页](../features/sample-library.md)。

## 终止与恢复

- **任务**：POSIX 上 `start_new_session=True`（独立进程组），Windows 上加入 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 作业对象；
  取消 = `killpg` / `TerminateJobObject`，连带结束 Studio worker 或 CLI，媒体处理随任务进程一起停止；只影响本任务；不用 `kill(pid, 0)` 在 Windows 探活。
- **排队任务**：直接改为已取消，从不启动进程。
- **检索**：每次检索一个取消令牌（共享内存标志），worker 每个采样检查一次。启动通知或协调线程启动失败也归还令牌，并向调用者保留原始错误。每次检索只接收一次完成回调，重复回调不改状态、不写结果。主线程保存前再核对一次，分片已返回、尚在等主线程处理时取消也不写固定结果。超过 2 秒不退出就强制结束该进程池。进程意外退出时保留当次失败，下一次检索重新建池，旧池迟到的回调不影响新池。
- **拖出准备**：Esc/松手/失焦 → 取消；已生成的持久文件保留。
- **结果采纳**：任务进程只写 `Data/Jobs/<id>/` 并返回结果描述；登记与否由 Core 按各项任务的采纳规则决定，取消永远不会留下半成品登记。

## 生命周期与崩溃

- 主进程启动 Core（开发环境用项目 Python，发布版用随包 Python），Core 持有工作区锁；主进程退出或崩溃 → Core 读到 stdin EOF → 取消全部任务（整树）→ 退出。
- 退出应用时若有任务：提示“退出将取消 N 个任务”；确认后取消再退出；重启遗留的未完成任务标为“已中断”，符合条件时可[重试](tasks.md)。
- Core 崩溃：界面显示“核心服务已退出 · 重新启动”；渲染进程崩溃：主进程重建窗口并恢复状态。
- “另开窗口”是主进程开的第二个 BrowserWindow，共享同一个 Core；PlaybackCoordinator 经主进程协调，跨窗口也只有一个声音。

## 权限

页面只加载本地内容，保持 contextIsolation，禁用 nodeIntegration，限制导航与开窗。preload 为加载原生 mpv 扩展而关闭 sandbox，页面只能通过受限接口取得 Core 核对过的播放资源。不要把任意 URL、文件访问或剪贴板写入暴露给页面。外部调用走[本机端点](agent.md)，不启 HTTP 服务。不同工作区各自持锁。

验证取消、只读与准备边界见[检索服务测试](../../core/tests/unit/test_search_service.py)、[准备测试](../../core/tests/unit/test_search_auto.py)、[只读数据库](../../core/tests/unit/test_db_readonly.py)。
