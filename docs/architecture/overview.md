# 一次操作经过哪些模块

以采样库的节奏检索为例。界面按[当前标签页](../features/sample-library.md#四种标签页)确定范围，向 Core 提交条件。Core 核对范围、覆盖和查询，后台分片只读已准备的数据。Core 保存排名和命中依据。拖出卡拍时先查[命中是否仍有效、BPM 从哪里取](../features/rhythm-search.md#固定结果与重放)，再追到[声音方案](sound-rendering.md#用同一份方案复现输出)。

| 问题 | 责任与入口 |
|---|---|
| 哪里收集意图、维护选择 | [React 界面](../../app/renderer)，页面用共享控件，所有语言走同一交互逻辑。见[界面约定](interface.md) |
| 谁能访问系统与播放器 | [Electron 主进程](../../app/main/main.ts)管理窗口、工作区、IPC、拖出和 Core 生命周期。[preload](../../app/preload)提供受限桥接。[进程与检索](processes.md) |
| 如何从应用或外部调用 | [命令登记](../../core/ottosmasher/core/server.py)统一分派。[模型准备](../../core/ottosmasher/core/model_setup.py)、[音轨管理](../../core/ottosmasher/core/tracks.py)和[输出](../../core/ottosmasher/core/output.py)由各自的服务处理。参数、返回值、错误与 CLI 权限见[命令与 Agent](agent.md) |
| 数据保存在什么地方 | [数据关系与修改影响](data-model.md#按改动查影响)、[存储与删除](storage.md)。SQLite 单写，测量版本与可重建缓存分开 |
| 谁执行写操作 | [编辑与任务](tasks.md)，Core 检查对象版本和依赖，事务写库，工作进程不自行采纳 |
| 声音时间在哪换算 | [时间映射](time-mapping.md)和[声音渲染](sound-rendering.md)。分析、画面、WAV、下游标记沿用同一份来源依据 |

## 依赖方向

Python 3.12 的引擎层负责纯计算、模型和文件处理。media、lang、models、domain、algo 及 jobs/speech.py、jobs/primitives.py 不引用 store、业务服务、api 或 cli，错误类型 core.errors 是明确的例外。[边界测试](../../core/tests/unit/test_engine_boundary.py)以语法树检查导入。工作区读写与生命周期由外层组装。新增能力先判断能否作为无库计算复用，再决定如何绑定库内对象。

Electron 与 React 统一桌面交互，libmpv 保留复杂格式解码和原生截停，画面进入页面画布，避免原生窗口覆盖菜单。PyAV 连接自建 LGPL FFmpeg，伸缩用 Signalsmith。文本与模型保留日语前端 pyopenjtalk-plus、tsqyomi、pydomino、FCPE、PC-NSF-HiFiGAN 和外部 PyMSS Studio。版本查 [Node 锁](../../package-lock.json)、[Python 锁](../../uv.lock)、[第三方清单](../../tools/third_party.json)，安装见[准备环境](../development/setup.md)。
