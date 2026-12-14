# 薯薯桌面版：账号 + 创作 + 编程，一个窗口切换

## 为什么做

日常要用的工具散在好几处：薯薯桌面版管账号和 MCP，手机 App 上做视频、发视频、看编程会话，终端里用 amux / tmux 看 agent。手机上发视频、改文案、拖素材都不方便。这一版把「创作」和「编程」也放进薯薯桌面版，左边一列切换，日常的事在一个窗口里做完。

桌面版和手机 App 一样，只是 amux 的客户端：项目、会话、发布记录都在 amux（`amux serve`，默认 `127.0.0.1:8787`）里，手机和电脑看的是同一份，谁先做都行。

## 这一版要做到

1. **框架**：窗口最左边一列模式栏——账号 / 创作 / 编程，`⌘1` `⌘2` `⌘3` 切换；记住上次所在的模式。模式栏图标上显示要处理的数（创作：正在做的项目；编程：在等你的会话）。
2. **账号**：现在的薯薯界面原样搬进「账号」模式（侧栏、总览、平台页、MCP 服务、设置），行为一点不变。
3. **创作**（三栏：项目列表 / 对话 / 详情）
   - 项目列表：正在做的排前面，其余按最近活动；显示封面缩略图、标题、最新版本、最后一句。
   - 对话：和手机一样的时间线——我说的话、AI 的复述、进度卡（阶段 + 进度条 + 预计时间）、结果卡（视频、改了什么、继续改 / 满意）、发布卡；电脑上做的版本（没有对应的一轮对话）也按时间显示成结果卡。
   - 输入框：发消息；把视频 / 图片**拖进来**或点「素材」选文件就上传，发出去带上；「发到小红书 / 视频号 / 抖音」这类话直接开始发布。
   - 发布：每次都先选账号（按平台分组）；AI 写好草稿后在卡片上改标题 / 正文，字数按平台规则提示；确认发布、看进度（合成封面 / 上传并提交 / 核对）、结果和耗时；结果不明时「再核对一次」「确认没发出去」。
   - 详情栏：当前版本的大播放器（可以逐帧看）、分段列表、素材、这一版的发布记录。
   - 新建项目：说要做什么，选风格 / 比例 / 配音（列表来自 amux），可带素材。
4. **编程**（两栏：会话列表 / 会话）
   - 会话列表：按「需要你 / 运行中 / 空闲 / 睡着」分组，显示项目路径、agent、bp 摘要、多久前。
   - 会话：终端视图（就是这个 rmux 会话本身，键盘直接输入），下面一个发送框（走 amux 的发送，忙时排队）和常用键（Esc、↑↓、Enter、Tab）；睡着的会话点一下唤醒。
5. **设置**：amux 地址（默认 `http://127.0.0.1:8787`）和可选的令牌，连不上时各模式顶部有提示和「重试」。

## 这一版不做

编程区的对话视图（解析器已经在 amux 里了，下一版接）、git 改动面板、派活、工具箱、⌘K 全局搜索、分屏 / 网格、运营、系统通知、新建编程会话和过往会话恢复。

## 硬约束

- **还是 Electron**，薯薯现有的账号、后台页、MCP、CDP 端口、定时检测都不变；新代码不能拖慢账号模式。
- **服务端不改**：这一版只用 amux 已有的接口（见下表）。缺什么先记下来，不在这一版里改 amux。
- **HTTP 走主进程**：界面是 `file://` 加载的，amux 不发 CORS 头，所以界面里的 HTTP 请求都经主进程转发（`invoke("amux:request", …)`）。WebSocket 和 `<video>` / `<img>` 的媒体地址直接连 amux（不受 CORS 限制）。
- **上传走主进程**：拖进来的文件由主进程按本机路径流式上传到 amux，不经过界面内存（视频动辄几十 MB）。
- 界面风格跟现在的薯薯一致（`styles.css` 的变量、浅色 / 深色跟随系统）。
- 不提交、不碰仓库里别人未提交的改动；开发在 `feat/workbench` 分支的独立工作树里。

## 用到的 amux 接口

| 用途 | 接口 |
|---|---|
| 创作：项目列表、实时事件 | `GET /api/creation/projects`；`WS /api/creation/ws`（`hello` / `run` / `ack` / `publication`） |
| 创作：项目详情、版本、发布记录 | `GET /api/creation/projects/{name}` |
| 创作：对话 | `GET`/`POST /api/creation/projects/{name}/messages`；`POST …/runs/{id}/retry`；`POST …/versions/{v}/final` |
| 创作：新建 | `POST /api/creation/projects`；`GET /api/creation/styles`、`/voices` |
| 创作：素材上传 | `POST /api/creation/uploads`（返回路径，随消息发出） |
| 创作：媒体 | `GET /api/creation/media/{name}/{path}` |
| 发布 | `GET /api/creation/publish/accounts`；`POST …/versions/{v}/publications`；`POST …/publications/{id}/{redraft\|account\|confirm\|verify\|notposted}` |
| 编程：会话列表、状态 | `WS /ws`（快照：panes、status、summary…） |
| 编程：终端 | `WS /terminal/ws?paneId=&cols=&rows=`；发 `input` / `resize` / `scroll`，收 `ready` / `data` / `exit` / `error` |
| 编程：发送 / 按键 | `POST /api/send`、`/api/key` |
| 编程：唤醒睡着的会话 | `POST /api/sessions/manage`，`{ "action": "wake", "session": … }`（同一个接口的 `go` 就是派活，下一版用） |

请求、事件的字段以 amux 代码（`opc/hub/src/serve/`）和手机 App 的对应实现（`opc/app/apps/apple/iOS/Creation/`、`…/Services/`）为准；手机 App 里已有的规则（时间线怎么排、哪张卡给「发布」按钮、平台字数规则、发布状态文案）照搬，不另起一套。

## 代码怎么放

- `src/main/amux.ts`：amux 地址 / 令牌、HTTP 转发、文件上传；IPC 通道 `amux:*`。
- `src/renderer/src/workbench/`：模式栏和模式切换。
- `src/renderer/src/creation/`：创作模式（数据层 + 各个视图）。
- `src/renderer/src/coding/`：编程模式（会话列表、终端、发送框）。终端用 xterm.js。
- 不依赖界面的逻辑（时间线排序、格式化、终端消息编解码、平台规则）放成纯函数，`bun test` 覆盖。

## 怎么算做完

- `bun run typecheck`、`bun test` 通过；纯逻辑都有测试。
- 接着真的 amux 跑起来：能看项目、发一条消息看到进度和结果、拖一个视频进去发出去、选账号发一条（测试用仅自己可见再删掉）；编程模式能看到会话、在终端里敲字、用发送框发一句。
- 账号模式和现在一模一样（登录、检测、MCP 照常）。

## 留给实现的

具体组件拆分、状态管理方式（现在的薯薯没有状态库，保持 React 自带的就行）、xterm.js 的主题和字体、各个空状态和错误文案的措辞。
