# 第 01 课 · 从双击图标到工作台出现

[课程导航](../README.md)　/　全景　/　01　　[术语表](../glossary.md)　·　[启动顺序演示](startup.html)

上次退出时，你停在采样库，开着浅色主题。今天重新打开软件，窗口已经出现，顶上还写着「正在启动核心服务…」。

**既然后台还没准备好，这行字是谁画出来的？** 先猜一下。再想想，谁知道你上次用的是浅色主题？

本课依据 0.4.7 开发树。先走最常见的一条路，假设应用已经完全退出，上次的工作区还在，目录检查通过。读完，你应该能解释两件事为什么可以先后发生，也能指出恢复主题时该查哪几处代码。

## 1　先认清三个分工

在电脑上，你打开了一个应用。操作系统可以同时运行好几份各自有内存的程序，每一份叫一个**进程**。今天只看与启动最相关的三个。箭头表示谁能把消息交给谁，不表示启动先后。

```mermaid
flowchart TB
    UI["渲染进程 · React<br/>画页面，接收点击，显示状态"]
    Main["Electron 主进程<br/>选工作区，开窗口，启动和联系 Core"]
    Core["Python Core 进程<br/>判断业务规则，读写资料，安排任务"]
    DB[("工作区里的 SQLite 数据库<br/>采样、标注、界面偏好等记录")]
    Files["媒体文件<br/>库内音频、外部原素材等"]
    UI <-->|经 preload 提供的接口| Main
    Main <-->|本机进程之间的消息| Core
    Core <-->|查询与保存| DB
    Core -->|按需读取| Files
```

**从屏幕往下读。** React 负责画出你看到的页面。页面通过 `window.otto` 上开放的接口找主进程，主进程负责和 Python Core 联系。Core 就是这次要认识的本地后端。走完这条路不需要把请求发到互联网。

**从磁盘往上读。** 应用退出后，这几个进程的内存都会消失。下次还能找回主题，是因为软件把偏好写进了工作区里的数据库。SQLite 是 Core 用来读写这个数据库的程序库。图中下方两项是磁盘上的资料。

以后遇到[播放、后台分析和检索](../../architecture/processes.md)，我们再把播放器、任务进程和检索进程加进图里。这张图只追踪启动和读取资料的主路。

## 2　双击之后，谁先开始？

**第一步，主进程确定要打开哪一套资料。** 工作区是一个目录，里面可以有许多项目。主进程优先采用明确指定的工作区，否则查上次成功打开的目录。先找到目录，才知道该从哪一个数据库恢复偏好。历史目录打不开时会请用户选择，详见[工作区与文件](../../architecture/storage.md)。

**第二步，主进程安排两件可以同时推进的事。** 打开 [main.ts](../../../app/main/main.ts)，搜 `app.whenReady()`，看靠近末尾的几行。

```ts
    core = makeCore(paths.workspace);
    connectCore(core);
    core.start();
  }
  createWindow();
```

先只看两个动词。主进程先调用 `start()` 启动 Python，接着执行 `createWindow()` 创建窗口。这里的 `core` 是主进程里负责联络 Python 的 [CoreClient](../../../app/main/core-client.ts)。看它的 `start()` 会找到 `spawn`，意思是让操作系统启动另一个进程。

**调用顺序确定，完成顺序可以变化。** 主进程发起启动后没有停下来等 Python 报告成功。这就是一个异步操作。上面那行单独的右花括号也有意义，下一节会用到它。

| 窗口这边 | Python 那边 |
| --- | --- |
| 主进程建立窗口，加载页面。 | [Python 入口](../../../core/ottosmasher/__main__.py)调用 `core.open()`。 |
| [预加载脚本](../../../app/preload/preload.ts)开放一组接口，React 开始画界面。 | [Core.open](../../../core/ottosmasher/core/server.py)取得工作区锁，打开数据库，按需升级，准备各项服务。 |
| 窗口收到 `ready-to-show` 时可以显示。 | `Core.serve` 发出 `core.ready`，主进程记下 `ready`，并通知页面。 |

每一列从上往下读。同一行左右两项没有互相等候的约定。工作区锁用来防止两个 Core 同时接管同一套资料。

## 3　窗口出现的三种情形

用浏览器打开[交互演示](startup.html)，先试「页面先监听」，再试「Core 先就绪」。每走一步，留意主进程知道什么、页面又知道什么。演示按实际分支简化，不连接工作区，也不代表实测耗时。

| 你看到什么 | 这能说明什么 | 还不能确定什么 |
| --- | --- | --- |
| 首次启动发布版，显示欢迎页 | 没有指定目录也没有历史工作区时，窗口可以先让你选目录 | 你会打开哪套资料。此时还没为它启动常驻 Core |
| 「正在启动核心服务…」 | 页面已经能画出[状态横幅](../../../app/renderer/shell/CoreBanner.tsx)，页面当前状态为 `starting` | Core 是还在准备，还是就绪消息尚未到达页面 |
| 启动横幅消失，页面开始恢复 | 工作台得到了 `ready` 状态 | 具体列表是否已读完、某个模型是否可用 |

回看上节的大括号。`core.start()` 在 `if (!welcoming)` 里面，`createWindow()` 在外面。欢迎页正好证明了创建窗口和启动 Core 可以分开。[渲染入口](../../../app/renderer/main.tsx)里的 `Startup` 根据有没有欢迎路径选择 `Welcome` 或 `App`。源码开发版一般直接进开发工作区。

## 4　页面怎么知道可以读库了？

打开 [App.tsx](../../../app/renderer/shell/App.tsx)，搜 `core.status()`。这是今天最值得读懂的两行。

```ts
void window.otto.core.status().then(st.setCore);
return window.otto.core.onStatus(st.setCore);
```

页面最初把状态设为 `starting`，可以在 [store.ts](../../../app/renderer/state/store.ts) 搜 `core: { state:`。两个调用都把结果交给 `st.setCore`，它会更新页面记住的 Core 状态。区别在于各自回答的问题。

| 调用 | 问的是什么 | 什么情况下靠它 |
| --- | --- | --- |
| `status()` | 主进程现在记着什么状态？ | 如果 Core 早已就绪，页面错过了先前的通知，仍能主动查到 `ready` |
| `onStatus(...)` | 以后状态变化时能告诉我吗？ | 如果第一次查到 `starting`，之后能收到变为 `ready` 或失败的消息 |

`.then(...)` 表示拿到答复后再执行括号里的函数。开头的 `void` 表示这里不等待结果，所以下一行可以立即登记监听。第二行返回的是取消监听的函数，React 会在清理这段逻辑时调用它。

有个容易看错的细节。**这次状态查询问的是主进程。** 搜 [main.ts](../../../app/main/main.ts) 的 `ipcMain.handle("core:status"`，它直接读 `core.status`。即使 Python 正忙着打开数据库，主进程也可以回答「启动中」。

## 5　跟着浅色主题走一次来回

在同一份 [App.tsx](../../../app/renderer/shell/App.tsx) 里继续搜 `coreState !== "ready"`。没就绪就先返回，就绪后这段逻辑才会继续。现在看两个从页面发给 Core 的请求。

1. `core.hello` 询问当前工作区、数据库版本、有没有上次中断的任务等。它与 Core 主动发出的 `core.ready` 通知方向相反。
2. `ui.get` 带上 `{ page: "shell" }`，意思是取回整个工作台外层的偏好。两个请求都发出后，页面用 `Promise.all` 等两份答复到齐。

再去 [server.py](../../../core/ottosmasher/core/server.py) 搜 `def _ui_get`。先看一句查询里的三个词，`FROM ui_state` 指出存放偏好的表，`WHERE` 后面指定窗口和页面，`SELECT key, value` 取出设置名和对应值。

假设取回的其中一项是 `theme = "light"`。回到 React，搜 `st.setTheme`，会看到页面只接受 `light` 或 `dark`。之后它把主题写到网页根元素的 `dataset.theme` 上，样式随之改变。

这就回答了开头的问题。**前端能先画出启动提示。想恢复上次的主题，还要等 Core 打开相应工作区，查回偏好，再由前端应用它。**

### 课堂追问　终端能直接敲命令，页面为什么要用 call？

看同一个动作「列出原素材」。在终端输入 `otto call sources.list`，命令解释器会运行 `otto` 程序，把后面的词交给它。写在 [React 页面](../../../app/renderer/voices/ScopeFields.tsx)里则是 `call("sources.list")`。两边都有代码负责把命令名送到正在运行的 Core。

| 从哪里发出 | 谁负责传话 | 结果交给谁 |
| --- | --- | --- |
| 页面 | [前端的 call](../../../app/renderer/api/core.ts) 经预加载脚本和 Electron 主进程发送请求 | 页面拿到原素材列表，可以用来画选项 |
| 终端 | [命令行客户端](../../../core/ottosmasher/cli/client.py) 连接 Core 开放的本机接口 | 命令行程序把结果输出到终端 |

**字符串怎么变成函数调用？** 在 [server.py](../../../core/ottosmasher/core/server.py) 搜 `r("sources.list"`。Core 初始化时把这个名字和 Python 函数 `self._sources_list` 登记在一起。再搜 `def dispatch`，看发来的命令如何被分派。下面摘录三行，省略了中间的参数和权限检查。

```python
method = msg.get("m")         # 取出名字，例如 "sources.list"
cmd = self.api.get(method)    # 查到登记项，其中包含处理函数
result = cmd.handler(params)  # 把参数交给这个函数
```

回到主题设置，`"ui.get"` 登记的函数是 `self._ui_get`。两种入口共用命令表，权限各有范围。[外部调用规则](../../architecture/agent.md)规定命令行不能直接调用这类界面命令。判断一条命令能不能在终端执行，还得看它的类别。

### 课堂追问　改名时，前端也得改吗？

先问「改的是哪一层的名字」。`ui.get` 的输入是 `{ page: "shell" }`，前端从答复里读 `v.theme`。下面三种假设都从同一份浅色主题设置出发。

| 后端改动 | 前端收到的对象（节选） | 原来的 `v.theme` |
| --- | --- | --- |
| 多返回一个缩放比例 | `{ theme: "light", zoom: 1.2 }` | 仍是 `"light"` |
| 对外改名，去掉旧字段 | `{ colorTheme: "light" }` | 变成 `undefined`，跳过恢复 |
| 库内改名，读写时转换，保留对外名称 | `{ theme: "light" }` | 仍是 `"light"` |

前后端约定好的输入、输出和行为叫**接口契约**。当前 [Core 的偏好读写函数](../../../core/ottosmasher/core/server.py)直接沿用库里的键名。`theme` 是某行的 `key` 值，表的列名仍叫 `key`。第三种方案需要另外写转换逻辑，并处理已有设置。

## 6　作为维护者，先缩小问题

假设有人报告「软件能打开，但上次的浅色主题丢了」。先把可能性分开，下一步只查能区分它们的证据。

| 观察到的证据 | 下一步去哪里看 |
| --- | --- |
| `core.hello` 返回的工作区和预期不同 | 查主进程选目录的过程，确认读的是哪套资料 |
| 工作区正确，`ui.get` 没返回 `theme` | 查上次切换主题时是否执行了 `ui.set`，以及保存和读取用的窗口、页面是否一致 |
| 返回了 `light`，界面仍是深色 | 查 `setTheme`、根元素的 `data-theme` 和样式，留意之后有没有另一次更新 |

### 推演　启动时谁先写入主题？

在 [store.ts](../../../app/renderer/state/store.ts) 搜 `theme: "dark"`，这是页面的初始值。再回到 [App.tsx](../../../app/renderer/shell/App.tsx)，搜 `dataset.theme`。这里的 `useEffect` 在页面首次渲染后会执行，之后主题变化也会执行。

```tsx
useEffect(() => {
  document.documentElement.dataset.theme = theme;
  if (restored.current) void call("ui.set", { page: "shell", key: "theme", value: theme });
}, [theme]);
```

第一行把当前主题应用到页面，第二行决定是否请求保存。`restored.current` 初始为 `false`，等 `ui.get` 和 `core.hello` 都成功、页面处理完返回的偏好后才设为 `true`。

> [!question] 假如去掉这个条件
> 库里保存的是浅色。假设 Core 已可以接收命令，初始深色的写入先于偏好读取成功执行。接下来 `ui.get` 会读到什么？这个假设用来分析改动风险，实际启动顺序还需验证。

### 复核与回顾

**动手复核**　不用启动软件。打开[进程测试](../../../core/tests/integration/test_core_process.py)，搜 `test_second_core_on_same_workspace_is_refused`。找出两个进程共用的目录，再找第二个进程发出的 `core.fatal` 和错误码 `workspace-locked`。这个测试证明了后端会拒绝第二次接管。横幅长什么样，要另看界面。

**留给你的判断**　有人建议删掉主动查询，只保留状态监听，理由是 Core 每次启动都会发出 `core.ready`。在哪种启动顺序下会出问题？到那一刻，主进程和页面各自以为 Core 是什么状态？

做完预测，再打开[启动演示](startup.html)，勾选「只监听，不主动查询」，分别把前两个场景走到最后。用自己的话说说两次结果为什么不同。

下一课会从今天读过的几个文件出发，学习如何在仓库里找到一个功能的入口和对应测试。　[回到课程导航](../README.md)
