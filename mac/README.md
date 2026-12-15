# 拍板 Mac 桌面版

拍板的 Mac 客户端：多平台账号登录态管理与 MCP、AI 创作、运营计划，内嵌真 Chromium（Electron）。创作和运营连 App 自带的拍板后端 `resources/bin/shizhen-server`（默认 `http://127.0.0.1:8821`，配置在 `~/.config/shizhen`）。

当前平台：小红书、抖音、视频号、网易小蜜蜂、最右、Threads、微博、今日头条、微信公众号、快手、哔哩哔哩、YouTube。

窗口最左是模式栏（⌘1–3），依次为 **创作**、**账号**、**运营**。在「创作」里新建项目，或用搜索和标签找已有项目。「待我处理」汇总需要确认的成片、发布异常和制作失败的项目。

## 运行

```bash
bun install
node node_modules/electron/install.js   # bun 不跑 electron 的 postinstall，第一次要手动下载 Electron
bun run build:native                    # 首次开发或修改原生代码后，编译 Swift 助手和后端到 resources/bin
bun run dev                             # 开发（热更新），不编译后端
bun run build && bun run start          # 构建后运行
bun run typecheck && bun test
```

- 数据：`~/Library/Application Support/shizhen-mac/shizhen.sqlite`（账号、检测记录、逐日指标、MCP 调用、配置）；Cookie 和本地存储在各账号的 Electron 分区 `Partitions/` 里；网易小蜜蜂 / 最右的协议凭据在同目录 `credentials/`（0600，不进数据库）。
- MCP 默认地址为 `http://127.0.0.1:8811/mcp`，访问令牌在「设置 → 给 AI 用」里。
- 调试端口（CDP）：`http://127.0.0.1:9251`，设置里可改。只监听本机、没有密码。
- 关掉主窗口后留在菜单栏，定时检测和 MCP 继续工作。

## 从薯薯导入

账号页右上角「从薯薯导入」只读打开 `~/Library/Application Support/shushu-desktop/shushu.sqlite`，列出薯薯里拍板支持的账号；把选中账号的分区复制到本 App 的 `Partitions/`（协议凭据一并复制到 `credentials/`），落库后重新检测。不会修改或删除薯薯的数据；复制时建议先退出薯薯，避免它还在写分区。导入后会自动按新数据目录的端口启动（MCP 8811、CDP 9251），不会和正在运行的薯薯（8792 / 8793 / 9240）冲突。

## 创作和运营

- 手动项目可以先定稿，再单独选账号发布。计划里的成片可从「待我处理」进入，按 J / K 切换条目。打开「只看改动」只播放新增和修改的段落，引用画面仍使用原视频时间。
- 点「核对发布」可按平台分别看文案、账号和排期。版本或发布目标发生变化后，需要重新核对。发布结果不明时先检查平台记录。
- 「运营」保留概览、排期、已发和计划对话。在概览切换柱状图或折线图，悬停或聚焦图表后按方向键，可对照各平台同一天发布的公开作品累计播放量。
- Mac 和 iPhone 共用 [平台 SVG](../shared/PlatformLogos.md)。构建时需保留 `../shared/PlatformLogos.xcassets` 和 `../server`。发布脚本会检查这些构建输入有无未提交的修改。

- 创作和运营默认连接本机后端 `resources/bin/shizhen-server`（端口 `8821`，配置目录 `~/.config/shizhen`，令牌 `~/.config/shizhen/token`）。端口已有服务时 App 会复用它，退出时只停掉自己启动的后端。可以在「设置 → 高级 → 拍板服务」里修改地址和令牌并测试连接，应用后立即重连。账号模式不依赖后端。作品库和 Agent 的配置见[根目录 README](../README.md#配置作品库和-agent)。

## 结构

```
src/shared/        主进程与界面共用：平台信息、状态规则（只看有没有失效）、类型
src/main/
  accounts/store   账号状态唯一来源：检测、定时、通知、落库
  accounts/import  从薯薯只读列出并复制账号分区
  browser/         分区（UA、Cookie）、隐藏后台页 + 排队 + 页面租用、窗口工具
  platforms/       小红书、抖音、视频号、微博、头条、公众号、Threads、快手、B站、YouTube、小蜜蜂、最右
  login.ts         登录窗口（网页登录 / 粘贴 Cookie / 粘贴协议凭据，能用微信登录的平台启动微信授权助手）
  mcp/             JSON-RPC 服务、工具、写前确认
  backend.ts       拉起 / 停掉 resources/bin/shizhen-server，读配置目录里的令牌
  amux.ts          后端的 HTTP / 上传转发（`amux:*` IPC），地址和令牌取自设置
src/renderer/      React 界面：主窗口、登录 / 平台页工具栏、确认小窗
  src/workbench/   模式栏（创作 / 账号 / 运营）、amux 地址设置的纯函数
  src/creation/    创作模式：项目列表、对话、版本详情、新建、发布（`/api/creation/*`）
  src/ops/         运营模式：运营计划、排期、数据、运营助手
native/            微信授权自动确认助手、锁屏自动解锁（Swift 命令行）
resources/xhs/     小红书签名脚本（sign.js / crypto-js / login-guard）
resources/kuaishou/ 快手创作者中心 __NS_sig3 签名 VM
```

## 新增平台怎么登录

- **用电脑上的微信登录**：视频号、快手、微博、今日头条、微信公众号都能点「微信快捷登录」，登录窗口同时启动授权助手（`native/wechat-auth-clicker.swift`），自动点微信弹出的「<应用名> 申请使用」的「允许」；这几个平台掉线后也会用同样的办法自动续登录（`platforms/*/renew.ts`，策略在 `channels/renewPolicy.ts`：视频号提前续，其它的掉线了才续）。
- **网页登录**：微博、今日头条、Threads、快手、哔哩哔哩、YouTube、小红书、抖音在登录窗口里直接登录；也支持粘贴 Cookie / 从 Chrome 导入。
- **小蜜蜂手机号登录**：登录窗口默认「手机号登录」，走 URS 协议：发短信验证码 → 验证码登录 → `update-urs-token` → `profile`。MCP 对应 `xiaomifeng_send_login_code` / `xiaomifeng_login_code`。
- **协议凭据**：小蜜蜂也可以粘贴 SDK 导出的 `state.json`；最右没有网页登录，登录窗口默认「粘贴凭据」（`zuiyou_account.json`）。MCP 可以用 `import_cookie` 导入。

## 账号的浏览器页面

每个账号有持久的浏览器分区，可能同时开着三种页面：

- **后台页**：检测、平台工具、抖音发布在这里跑，同一账号排队执行；空闲 10 分钟自动关。
- **平台页面窗口**：「打开 xx 页面」或 MCP `open_account_page` 打开，给人看、让人完成身份验证。
- **AI 租用的页面**：MCP `browser_acquire_page` 租的独立页面，可以在「浏览器页面」卡片里显示或收回。

登录、检测、发布都在同一个分区里，从不清数据、不注入 Cookie，平台看到的始终是同一个浏览器。

## MCP

- 公共工具管账号、登录态和页面租用；平台工具在 `/mcp/<平台>` 下过滤，工具名不变。
- `initialize` 返回 `instructions`（`src/shared/guide.ts`），MCP 页有可复制的命令和通用 JSON。
- 写操作默认直接执行；打开「写前确认」后，写工具执行前需要在确认小窗点允许。
- 多个 AI 同时操作：`browser_acquire_page` 在账号分区里开一个独立隐藏页，返回 `cdpUrl` 和 `targetId`，Playwright / Puppeteer 用 `connectOverCDP` 连接；同一账号的写操作请排队，用完 `browser_release_page`。
