# 拾帧 Mac 桌面版

拾帧的 Mac 客户端：多平台账号登录态管理与 MCP、AI 创作、运营计划，内嵌真 Chromium（Electron）。创作和运营连 App 自带的拾帧后端 `resources/bin/shizhen-server`（默认 `http://127.0.0.1:8821`，配置在 `~/.config/shizhen`）。

当前平台：小红书、抖音、视频号、网易小蜜蜂、最右、Threads、微博、今日头条、微信公众号、快手、哔哩哔哩、YouTube。

窗口最左是模式栏（⌘1–3）：**账号**、**创作**（视频创作项目：对话、版本、新建、发布）、**运营**（amux 的运营计划和日常任务）。

## 运行

```bash
bun install
node node_modules/electron/install.js   # bun 不跑 electron 的 postinstall，第一次要手动下载 Electron
bun run build:native                    # 编译 Swift 助手并构建拾帧后端到 resources/bin（可选）
bun run dev                             # 开发（热更新）
bun run build && bun run start          # 构建后运行
bun run typecheck && bun test
```

- 数据：`~/Library/Application Support/shizhen-mac/shizhen.sqlite`（账号、检测记录、逐日指标、MCP 调用、配置）；Cookie 和本地存储在各账号的 Electron 分区 `Partitions/` 里；网易小蜜蜂 / 最右的协议凭据在同目录 `credentials/`（0600，不进数据库）。
- MCP：`http://127.0.0.1:8811/mcp`。令牌在「MCP 服务」页。
- 调试端口（CDP）：`http://127.0.0.1:9251`，设置里可改。只监听本机、没有密码。
- 另一台电脑（「设置 → 另一台电脑」）：开「接收」后在 Tailscale 地址 `:8812` 上收另一台电脑推来的视频号登录（`POST /link/session`），也给它发 App 更新（`GET /link/updates/*`），都要令牌。另一台电脑填「推送到」后，本机视频号登录或续登录成功就把登录推过去。更新包放在数据目录的 `updates/`。
- 发新版本：`scripts/release.sh`（工作区要干净），版本号 `0.1.<提交数>`，zip 和 `latest-mac.yml` 拷进 `~/Library/Application Support/shizhen-mac/updates/`。
- 关掉主窗口后留在菜单栏，定时检测和 MCP 继续工作。

## 从薯薯导入

账号页右上角「从薯薯导入」只读打开 `~/Library/Application Support/shushu-desktop/shushu.sqlite`，列出薯薯里拾帧支持的账号；把选中账号的分区复制到本 App 的 `Partitions/`（协议凭据一并复制到 `credentials/`），落库后重新检测。不会修改或删除薯薯的数据；复制时建议先退出薯薯，避免它还在写分区。导入后会自动按新数据目录的端口启动（MCP 8811、link 8812、CDP 9251），不会和正在运行的薯薯（8792 / 8793 / 9240）冲突。

## 创作和运营

- 创作 / 运营模式默认连 App 启动时拉起的本机后端 `resources/bin/shizhen-server`（端口 `8821`，配置目录 `~/.config/shizhen`，令牌 `~/.config/shizhen/token`；端口已有服务就不重复拉起，App 退出时一并停掉）。地址和令牌在「设置 → 拾帧后端」里改，「测试连接」能确认连没连上；改了立刻按新地址重连。断线后也会自动重连。账号模式不依赖后端。
- 运营的选题下拉里另有一组 **日常任务**（`src/shared/routines.ts`、`src/main/routines.ts`、`src/renderer/src/ops/RoutineView.tsx`）：全占科技公众号、搬小书（公众号 + 微博）、全占说补发快手。只读：CronBox 本机服务（`script_path` 是相对 `base_dir` 的，失败记成 `failure`）、`~/.local/state/pocket-wx/{queue.json,stats.jsonl}`、`~/.local/state/bxs-wx/{queue.json,weibo-replies.json}` 和项目里的 `replies/*.md`、`~/.config/shizhen/creation/*.json`。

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
  routines.ts      运营日常任务（只读 CronBox 和项目文件）
src/renderer/      React 界面：主窗口、登录 / 平台页工具栏、确认小窗
  src/workbench/   模式栏（账号 / 创作 / 运营）、amux 地址设置的纯函数
  src/creation/    创作模式：项目列表、对话、版本详情、新建、发布（`/api/creation/*`）
  src/ops/         运营模式：amux 运营计划、日常任务视图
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
