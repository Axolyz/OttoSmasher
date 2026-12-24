# PyMSS Studio 分离
> 迁移草稿，验收前沿用原开发依据。

Studio 管理模型、依赖、硬件和推理环境。OttoSmasher 固定本次输入，调用用户选择的入口，核验、登记声部和时间映射。这样可按素材换模型，也避免发布包捆入含 CUDA 的整套推理环境。不得安装依赖、修改 Studio 环境、自动换入口或模型。

## 输入和结果归属

整片和选区使用同一份本地已装且受支持的模型列表。人声模型看是否含 vocals；三轨模型要同时有对白（speech、dialogue、dialog 之一）、music 和音效（effects、effect、sfx 之一）。可用其他模型，选择实际声部子集或取全部。能力比较忽略大小写，保存时保留原名。默认模型消失就提示重新选择。

每次提交都实际运行，即便上次同一输入和模型成功。已有结果由用户明确选择复用或删除。不依赖字幕、采样分析或指定默认人声轨。[服务](../../core/ottosmasher/core/separation.py)固定参考声音资产、局部范围、实际文件起止帧和快照、环境模式、模型与统计签名、声部、设备及编号。设备可选 auto、CPU、CUDA、MPS，auto 交 Studio 决定。重试保留原模型和声部，按当前配置新建任务。

**是否建采样取决于结果覆盖范围。** 将输入映射裁到分离区间，完整覆盖且未变速的结果逐声部登记整轨，不自动建采样、不设默认轨。显式批量设置人声轨另行操作。局部结果每段每声部自动建一个加工采样，名称由建议名和声部组成，携带提交的本地标签。结果可试听、拖出和另存。

角色按[可编辑别名表](../../core/ottosmasher/domain/default_rules.json)预填，人声含 vocals、dialog、dialogue、speech，音效含 effect、effects、sfx，未知声部留空。不从输入复制角色，不覆盖用户明确移除的角色。原混音和采样仍在使用的音轨不可删；音轨弹窗删单条，存储设置可批量清理闲置轨。删除默认轨不补选。

## 两种接入模式

[发现安装](../../core/ottosmasher/studio/discovery.py)优先用用户指定路径，否则按平台找应用。数据目录默认 `~/.pymss-studio`，模型目录取其 `settings/app.json` 的 modelDir 或数据目录下 models。

- **worker 为默认入口。** 依次在应用的 Contents/Resources、resources、应用目录找 python/worker.py。活动环境优先用数据目录 runtime-envs/active-runtime.json，否则查资源下 python-runtime/runtime-envs。pythonPath 相对该 JSON 解析。设置 Studio 的数据、模型和运行时环境变量，清除 PYTHONPATH、PYTHONHOME，禁用用户 site，启用 UTF-8。
- [worker 协议](../../core/ottosmasher/studio/protocol.py)用 Studio Python 单独启动 worker.py，传命令和 `--payload` JSON 文件，stdin 关闭，stdout 按 UTF-8 逐行收事件，stderr 留日志。list_models 只取 downloaded 为真且 supported 不为假的模型；声部取 configInstruments 或 targetStem，字符串按 /、|、逗号拆。用规范名或别名精确选择。infer 传单一任务 input-0、WAV 输出目录、selectedStems、device，CUDA 传 deviceIds 数组。worker 固定 `download: false`。出现任一 error 事件，即使进程退出码为零也失败。
- **Studio CLI** 查 Contents/MacOS/pymss 或 pymss.exe，独立于 worker 和活动环境文件。[适配器](../../core/ottosmasher/studio/cli.py)从 `list --json` 获取受支持项，核查权重、配置和辅助文件都存在。配置中的 training.instruments 可补全仅列主声部的条目。infer 输出浮点 WAV，CUDA 用 `--device-id`。独立空目录只认本次所选的精确文件名，排除符号链接。
- 两种模式都只提供本地可用项，允许 Studio 推理时自行补文件。模型列表可手工刷新，切换模式后旧请求不能覆盖新缓存。列模型限时 120 秒，推理超时为输入时长的 10 倍加 600 秒。环境、设备、模型不适配或命令失败时给出原因和日志，用户可显式切换。

## 多段输入与完整性

[任务执行](../../core/ottosmasher/jobs/worker.py)按资产选区定位文件，端点换算为文件帧后取整。多段去重，要求同采样率和声道数。段间加入 1 秒静音以减少串音，仅推理一次。记住各段在拼接输入中的起帧和长度，按输出采样率分别换算后切回，静音隔离段不登记。

1. 开始和结束比对版本、接入模式、可执行文件、可用的注册表与模型文件及 worker 活动环境指纹，文件发生变化则拒绝。worker 只认 task_done 的 input-0 输出，CLI 只认独立输出目录。每条路径解析后须在任务输出目录内且是文件，所选声部须齐全。
2. 期望帧数为 round(输入帧数 × 输出采样率 / 输入采样率)，每声部偏差最多 1 帧。多段回切在容许误差内末尾短一帧时补齐到计划长度。不能用补零掩盖整段丢失。
3. 按段编码库内 MP3，存储编码清单、制作参数和输入映射，终点适配实长。各段、声部、关联采样同一事务登记，有失败回滚并清理已搬入的库文件。任务成功清除中间文件，失败留证据。取消只结束对应进程树。

用[模拟 Studio](../../core/tests/unit/test_separation.py)查列表缓存、入口冻结、输出缺失、超时和取消；[批量轨道](../../core/tests/integration/test_batch_tracks.py)验证默认人声操作。真实 Studio 的设备兼容、音质和 Windows 路径仍要在目标环境用小批素材验证，不能从模拟协议通过推断。
