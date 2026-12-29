# OttoSmasher 开发文档

想从使用者逐步参与维护，可以从[全栈架构与开发实践](learning/README.md)开始。第一课沿着一次启动，追踪窗口和工作区分别在什么时候准备好。

第一次接手先看[产品分工与设计约束](product.md)和[一次操作经过哪些模块](architecture/overview.md)。处理具体问题从下面的现象选入口。主题解释为什么这样设计、哪些输入会影响结果、哪里实现及如何复核。查当前行为时交叉检查代码和测试，有差异时明确指出。

## 按维护问题定位

| 从哪里开始 | 主要判断 | 相关主题 |
|---|---|---|
| [原素材与音轨](features/sources.md) | 扫描、去重、换源、音轨用途、默认轨、释放与删除 | [分离](features/separation.md) |
| [台本与字幕](features/subtitles.md) | 导入、改轴、翻译、说话人、质检、OP/ED | [音素与手修](features/speech-analysis.md) |
| [采样](features/samples.md) | 保存、候选、判定范围、独立化 | [文件归属](architecture/storage.md) |
| [采样库](features/sample-library.md) | 标签、固定结果与临时页、重新搜索和页内筛选 | [检索进程](architecture/processes.md) |
| [语音分析](features/speech-analysis.md) | [已分析却不能卡拍](features/speech-analysis.md#已分析却不能卡拍)，重测会影响谁 | [音块、相对时值与卡拍](features/rhythm.md) |
| [节奏检索](features/rhythm-search.md) | [相对时值怎样匹配拍位](features/rhythm-search.md#按查询反推密度)、偏差、速度和排序 | [普通卡拍](features/rhythm.md) |
| [发音检索](features/pronunciation-search.md) | 逐音条件、过渡和候选 | [活字声库与语料](features/voice-library.md) |
| [音高与单音指标](features/pitch.md) | 测量、搜索、稳定段、未知值 | [拉平](features/flatten.md) |
| [导出与交接](features/export.md) | 拖出、REAPER、画面、视频、反查 | [OT1 协议](protocols/ot1.md) |
| [播放与渲染](architecture/sound-rendering.md) | 试听、缓存与导出不一致，[旧命中怎样重放](features/rhythm-search.md#固定结果与重放) | [时间坐标](architecture/time-mapping.md) |

## 跨功能维护

- 改轨、改字、重测或删除前，先[按改动查影响](architecture/data-model.md#按改动查影响)，再看[哪些测量可以复用](architecture/data-model.md#哪些测量可以复用)、[固定结果取用条件](architecture/data-model.md#取用已有结果)、[编辑与任务](architecture/tasks.md)和[存储与删除](architecture/storage.md)。
- 改页面先看[通用交互](architecture/interface.md)和[术语表](japanese-terminology.md)。改 Core 调用先看[命令与 Agent](architecture/agent.md)和[生成目录](api/commands.json)。
- 开发与交付依次查[隔离环境](development/setup.md)、[相关测试](development/testing.md)、[故障定位](development/troubleshooting.md)、[升级与还原](development/migration.md)、[发布](development/release.md)及[第三方清单](THIRD_PARTY.md)。
- 当前未结事项见[路线图](ROADMAP.md)。操作说明见[用户指南](user/README.md)。应用中的 Agent 任务技能与[开发审查技能](../.agents/skills/docs-audit/SKILL.md)用途不同。

## 查出处

[旧编号对照](history/maintenance-migration.md)保留代码注释到主题的映射。仅在追溯设计取舍和回归调查时查历史。ideas 中的设想没有自动进入产品。
