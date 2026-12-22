# 第三方组件与许可

OttoSmasher 自有程序源码、脚本和测试采用 [MIT](../LICENSE)。第三方组件、模型、品牌和外来资料保留原有权利。已发布的 GPL 版本保留原许可。

本清单对应 2026-12-22 开发版。两端发布脚本将原许可放入资源目录 licenses/，部分 Python 许可保留在相应包目录。开发及测试用的独立 FFmpeg 命令行工具不随应用分发。

## 一、随应用分发

### 界面（Electron 与前端）

| 组件 | 版本 | 许可 |
|---|---|---|
| Electron（含 Chromium、Node.js） | 44.6.0 | MIT（Chromium 各部分的许可见 Electron 自带的 `LICENSES.chromium.html`） |
| React / React DOM | 19.3.0 | MIT |
| React Aria Components | 1.21.1 | Apache-2.0 |
| zustand | 5.0.15 | MIT |
| lucide-react（图标） | 1.52.0 | ISC 及部分图标 MIT |
| @msgpack/msgpack | 3.1.3 | ISC |

### 播放

| 组件 | 版本 | 许可 |
|---|---|---|
| libmpv（macOS arm64：`tools/build_libmpv_macos.sh` 从官方源码编译，mpv + FFmpeg n9.0.2 + dav1d、libplacebo、libass、FreeType、HarfBuzz、FriBidi 静态并入，只开 LGPL，不含编码器） | mpv 8ca245f2 | LGPL-2.1-or-later（FFmpeg、mpv）；dav1d 是 BSD-2-Clause；libplacebo 是 LGPL-2.1-or-later；libass 是 ISC；FreeType 是 FTL；HarfBuzz 是 MIT；FriBidi 是 LGPL-2.1-or-later |
| libmpv（Windows x64：zhongfly/mpv-winbuild 的 LGPL 包，存在本仓库的 third-party-1） | mpv 8ca245f2 | 上游声明 mpv LGPL-2.1+，静态并入 LGPLv3 FFmpeg，详细构建见 zhongfly/mpv-winbuild 和 shinchiro/mpv-winbuild-cmake，完整依赖仍待复核 |
| mpv 客户端 API 头文件 | mpv 8ca245f2 | ISC |

### Core（Python）

| 组件 | 版本 | 许可 |
|---|---|---|
| Python（python-build-standalone） | 3.12 | PSF-2.0 |
| NumPy | 2.5.3 | BSD-3-Clause 等 |
| SciPy | 1.18.1 | BSD-3-Clause |
| ONNX Runtime（Windows 用 onnxruntime-directml 1.24.4；它自带的遥测上传由本应用关掉：`ORT_DISABLE_TELEMETRY=1`） | 1.30.0 | MIT |
| pyopenjtalk-plus（含 OpenJTalk、HTS Engine 与系统辞典） | 0.4.1.post9 | MIT，OpenJTalk / HTS Engine / 辞典见各自 BSD 等声明，Mei 音色 CC BY 3.0 |
| SudachiPy / SudachiDict-core（tsqyomi 的分词） | 0.7.0 / 20260723.1 | Apache-2.0 |
| tokenizers | 0.22.2 | Apache-2.0 |
| huggingface_hub、hf-xet（tsqyomi 的依赖；本应用不用它下载任何东西） | 1.33.0 / 1.7.0 | Apache-2.0 |
| msgspec | 0.22.0 | BSD-3-Clause |
| regex | 2026.9.29 | Apache-2.0 AND CNRI-Python |
| protobuf、flatbuffers（ONNX Runtime 的依赖） | 7.36.2 / 25.12.19 | BSD-3-Clause / Apache-2.0 |
| PyYAML（读取分离模型的声部配置） | 6.0.3 | MIT |
| pydantic、httpx、anyio 等间接依赖 | 见 `uv.lock` | MIT / BSD / Apache-2.0 / MPL-2.0（certifi、tqdm） |
| pydomino 的 Viterbi 解码（从源码编译成本机扩展） | @4930396 | MIT |

NumPy、SciPy 的数值库还包含 BSD 等条款及带 GCC Runtime Library Exception 3.1 的运行库，Mac libquadmath 按 LGPL-2.1+ 管理。Windows 的 DirectML.dll 适用微软 DirectML 软件条款。其再分发权与 ONNX Runtime 自身许可分开。

### 原生媒体组件

| 组件 | 固定版本 | 许可 |
|---|---|---|
| Signalsmith Stretch / Linear | 88061fd / 7bb1c8f | MIT，静态编入 _stretch |
| PyAV | 19.1.0 | BSD-3-Clause，源码构建 |
| FFmpeg | 9.0.2 | LGPL-2.1+，动态链接，不启用 GPL、nonfree、外部程序或网络 |
| [LAME](https://lame.sourceforge.io/) | 3.100 | LGPL，MP3 V0 |
| [OpenH264](https://github.com/cisco/openh264) | 2.6.0 | BSD-2-Clause，源码编译，不使用 Cisco 提供的预编译文件或主张其专利许可 |
| dav1d | 1.5.4 | BSD-2-Clause，AV1 解码 |

Windows 还随附 MSYS2 UCRT64 的 zlib、GCC 运行库和 winpthreads，构建时记录包版本并复制安装目录下对应的许可文件，见 licenses/MSYS2/。

本程序使用 FFmpeg 项目的库。FFmpeg、LAME 的对应源码及构建脚本见 licenses/media-sources/，其他源码的固定链接与 SHA-256 见其中的 third_party.json。重建见仓库 docs/DEVELOPMENT.md。允许替换兼容库及为调试修改版本而进行的逆向工程。退出应用后，在副本的 third_party/native/平台/av/ 中替换同 ABI 的动态库。Windows 保留 DLL 名称。macOS 保留动态库名称、安装路径与架构，并按 tools/package_mac.py 的 sign 顺序从内到外重新签名。播放器和 Electron 所用库另计。编解码专利需按用途及地区另行确认。

### 模型权重（随应用分发，所有者 2026-10-30【基线变更】）

四个模型都放在发布包的 `Contents/Resources/models/` 里，构建时按下表的 SHA-256 核对。它们是**单独的数据文件、各按自己的许可分发**，不在自有代码 MIT 授权范围内。

| 模型 | 用途 | 来源（固定修订） | 大小 | 许可 |
|---|---|---|---|---|
| pydomino `phoneme_transition_model.onnx` | 语音对齐 | DwangoMediaVillage/pydomino @4930396 | 20.9 MB | MIT |
| tsqyomi v4 `model.onnx` | 读音预测 | tsukumijima/tsqyomi-models @680596d | 70.7 MB | MIT |
| FCPE `fcpe.onnx` | 音高测量 | ARounder-183/HiFiShifter @6432687 | 41.3 MB | MIT |
| PC-NSF-HiFiGAN `pc_nsf_hifigan.onnx` | 拉平声码器 | ARounder-183/HiFiShifter @6432687（原作 OpenVPI） | 54.0 MB | **CC BY-NC-SA 4.0**：署名、**非商业**、相同方式共享 |


PC-NSF-HiFiGAN 由 [OpenVPI 社区](https://openvpi.github.io/vocoders/) 提供，来自 HiFiShifter 的 ONNX 转换版。分享时保留署名、转换说明和 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) 许可，适用非商业和相同方式共享要求。OpenVPI 允许制作商业作品。商业产品附带或自动下载权重前，核对上游条件，购买或订阅前告知非商业组件身份，提供下载页和署名。许可副本见 licenses/CC-BY-NC-SA-4.0.txt。

### 模型的非权重支持文件

| 文件 | 来源 | 许可 |
|---|---|---|
| tsqyomi v4 的 `tokenizer.json`、`metadata.json` | tsukumijima/tsqyomi-models @680596d | MIT |
| PC-NSF-HiFiGAN 的 `config.json` | ARounder-183/HiFiShifter @6432687 | MIT（HiFiShifter 仓库） |

## 二、不随应用分发

### PyMSS Studio（人声 / 三轨分离）

独立的免费软件（[pymss-project/pymss-studio](https://github.com/pymss-project/pymss-studio)，AGPL-3.0）。
本应用通过独立子进程调用其 Worker 或 CLI，不修改它的环境、不替它下载模型。分离模型由 Studio 管理，各有各的许可。

### 其他

- PyTorch：不需要。
- 测试素材（番剧原素材、字幕、歌曲、派生音轨）：第三方版权内容，只供本地开发使用，不在仓库里，也不随应用分发。
