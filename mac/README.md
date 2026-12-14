# 薯薯桌面版（shushu-desktop）

薯薯全能通的桌面版：多平台账号的登录态管理与 MCP，内嵌真 Chromium（Electron）。从 Swift Mac 版（`apps/shushu-quannengtong/ShushuMac`）移植而来，功能对齐，另外加了「AI 租用浏览器页面」。

当前平台：小红书、抖音、闲鱼、视频号、网易小蜜蜂、最右、Threads、微博、今日头条、微信公众号、快手、哔哩哔哩、YouTube。

窗口最左是模式栏（⌘1–5）：**账号**（上面这些）、**创作**（视频创作项目：对话、版本、新建、发布）、**运营**（amux 的运营计划）、**定时**（CronBox 的定时任务）、**闲鱼**（客服 IM + 自动回复）。创作和运营都是 amux 的客户端，和手机 App 连的是同一个 `amux serve`。

## 为什么换成 Electron

抖音写操作（发布 / 隐藏 / 删除）会校验登录时绑在浏览器环境里的安全密钥。Swift 版每次操作前清空网页数据、再注入存下的 Cookie，密钥随之丢失，写接口一调就被当成会话被盗用、登录态作废。
桌面版改成**每个账号一个持久的浏览器分区**（Electron `persist:` partition）：网页平台的登录、检测、打开页面、发布都在这个分区里，从不清数据、不注入 Cookie，平台看到的始终是同一个浏览器。内嵌的是真 Chromium，Playwright / Puppeteer / CDP 都能直接连。网易小蜜蜂 / 最右没有网页登录，改用本机保存的协议凭据直连（见下文）。

## 运行

```bash
bun install
node node_modules/electron/install.js   # bun 不跑 electron 的 postinstall，第一次要手动下载 Electron
bun run build:native                    # 编译微信登录用的微信授权自动确认助手（可选）
bun run dev                             # 开发（热更新）
bun run build && bun run start          # 构建后运行
bun run typecheck && bun test
```

- 数据：`~/Library/Application Support/shushu-desktop/shushu.sqlite`（账号、检测记录、逐日指标、MCP 调用、配置）；Cookie 和本地存储在各账号的 Electron 分区里；网易小蜜蜂 / 最右的协议凭据在同目录 `credentials/`（0600，不进数据库）。
- MCP：`http://127.0.0.1:8792/mcp`（Swift Mac 版 8791、iOS Debug 8790，错开）。令牌在「MCP 服务」页。
- 调试端口（CDP）：`http://127.0.0.1:9240`，设置里可改。只监听本机、没有密码。
- 运营的选题下拉里另有一组 **日常任务**（`src/shared/routines.ts`、`src/main/routines.ts`、`src/renderer/src/ops/RoutineView.tsx`）：全占科技公众号、搬小书（公众号 + 微博）、全占说补发快手。每个分概览（每一步的定时、上次结果、下次时间，今天的产出，「需要你处理」）、执行记录（CronBox 的运行和输出）、计划（待写队列按一天一篇排日期；补发快手是还剩几条、几天补完）、数据（全占科技每篇 2h / 24h / 72h 阅读等；搬小书的已发、微博、每天微博回复挑了几条发了几条；补发快手的已补和失败）。只读：CronBox 本机服务（`script_path` 是相对 `base_dir` 的，失败记成 `failure`）、`~/.local/state/pocket-wx/{queue.json,stats.jsonl}`、`~/.local/state/bxs-wx/{queue.json,weibo-replies.json}` 和项目里的 `replies/*.md`、`~/.config/amux/creation/*.json`（挑法和 `opc/hub/scripts/xhs-backfill.mjs` 一样）。设计：`docs/superpowers/specs/2026-12-11-ops-routine-topics-design.md`。
- 创作 / 运营模式要本机（或能访问到的机器）跑着 `amux serve`，默认连 `http://127.0.0.1:8787`，地址和令牌在「设置 → amux」里改，「测试连接」能确认连没连上；改了立刻按新地址重连。连不上时创作的列表顶上显示「连不上 amux（地址）」和「重试」，断线后也会自动重连。账号模式不依赖 amux。
- 关掉主窗口后留在菜单栏（「薯」），定时检测和 MCP 继续工作。
- 另一台电脑（「设置 → 另一台电脑」）：开「接收」后在 Tailscale 地址 `:8793` 上收另一台电脑推来的视频号登录（`POST /link/session`），也给它发 App 更新（`GET /link/updates/*`），都要令牌。另一台电脑填「推送到」后，本机视频号登录或续登录成功就把登录推过去，对方认出是同一个号才收。用在家人的视频号：放在登着她微信的那台电脑上续登录。
- 发新版本：`scripts/release.sh`（工作区要干净），版本号 `0.1.<提交数>`，zip 和 `latest-mac.yml` 拷进 `updates/`；开着接收端或填了「推送到」的薯薯每 4 小时检查一次，下好了等没活在跑时重启装上。

## 结构

```
src/shared/        主进程与界面共用：平台信息、状态规则（只看有没有失效）、类型
src/main/
  accounts/store   账号状态唯一来源：检测、定时、通知、落库
  browser/         分区（UA、Cookie）、隐藏后台页 + 排队 + 页面租用、窗口工具
  platforms/       xhs（隐藏签名页 + Node 请求）、douyin（后台页里发 XHR / Playwright 发布）、xianyu（mtop + 客服 IM）、channels、
                   weibo / threads / kuaishou / bilibili（Cookie 纯协议）、youtube（Studio 内部接口 + Studio 网页发布）、xiaomifeng（URS 短信登录 + 加密协议）、zuiyou（凭据 + 加密协议）、toutiao（后台页里发接口，页面 SDK 签名）
  platforms/xianyu/im.ts  官方 IM 窗口、注入桥、自动回复 / bp 调度
  platforms/xianyu/bp.ts  回复引擎：每个买家一个 `bp --rpc` 会话
  login.ts         登录窗口（网页登录 / 粘贴 Cookie / 粘贴协议凭据，能用微信登录的平台启动微信授权助手）
  accountBrowser   用账号分区打开平台页面
  mcp/             JSON-RPC 服务、工具、写前确认
  amux.ts          amux 的 HTTP / 上传转发（`amux:*` IPC），地址和令牌取自设置
src/renderer/      React 界面：主窗口、登录 / 平台页工具栏、确认小窗
  src/workbench/   模式栏（账号 / 创作 / 运营 / 定时 / 闲鱼）、amux 地址设置的纯函数
  src/creation/    创作模式：项目列表、对话、版本详情、新建、发布（`/api/creation/*`）
  src/XianyuMode.tsx 左侧「闲鱼」模式：账号切换，左栏客服窗口、右栏自动回复设置
  src/XianyuIm.tsx 闲鱼客服的状态卡和自动回复设置（规则、bp）
  src/amuxSocket   连 amux 的 WebSocket，断线退避重连
native/            微信授权自动确认助手（Swift 命令行）
resources/xhs/     小红书签名脚本（sign.js / crypto-js / login-guard，同 iOS）
resources/kuaishou/ 快手创作者中心 __NS_sig3 签名 VM（Electron 自带 Node 调用）
```

## 新增平台怎么登录

- **用电脑上的微信登录**：视频号、快手、微博、今日头条、微信公众号都能点「微信快捷登录」，登录窗口同时启动授权助手（`native/wechat-auth-clicker.swift`），自动点微信弹出的「<应用名> 申请使用」的「允许」；这几个平台掉线后也会用同样的办法自动续登录（`platforms/*/renew.ts`，策略在 `channels/renewPolicy.ts`：视频号提前续，其它的掉线了才续）。
  - 快手：创作者中心没有微信登录，登录窗口直接打开主站的 `/thirdPart/wechat`（应用名「快手」），回到主站后再去 `cp.kuaishou.com`，创作者中心凭主站登录态自动登录。
  - 微博：打开整页的 `passport.weibo.com/sso/signin`，点底部「微信登录」（地址带一次性 state，只能从这里点过去；应用名「微博平台」）。
  - 今日头条：登录页勾选协议后点「微信登录」（应用名「今日头条」）。这个微信要先在头条号的账号设置里绑定过，没绑定会跳到绑手机号（注册）页，登录窗口会提示。
  - 微信公众号：首页登录框里就有「微信快捷登录」（应用名「微信公众平台」）；一个微信管着几个号时会弹「选择账号登录」，在登录窗口里点要加的那个（自动续登录时按账号名点）。账号 id 是公众号的数字 id（`fake_id`）。
- **网页登录**：微博、今日头条、Threads、快手、哔哩哔哩在登录窗口里直接登录。今日头条打开 `mp.toutiao.com`，没登录会跳 `auth/page/login`，用今日头条 App 扫码登录头条号，以 `.toutiao.com` 上的 `sessionid` 为登录态；快手登录的是创作者中心 `cp.kuaishou.com`；B 站打开创作中心，没登录会跳 passport，以 `SESSDATA` 为登录态；微博的 `SUB` 常写在 `.sina.com.cn`，登录轮询会同时看 `weibo.com` / `sina.com.cn` / `weibo.cn`。
- **YouTube**：默认网页登录（打开 `studio.youtube.com`，没登录跳 Google 登录，登录后以 youtube.com 上的 `SAPISID` 为登录态）。Google 常拒绝内嵌浏览器登录（「此浏览器或应用可能不安全」），这时切到「粘贴 Cookie」：在平时用的 Chrome 里登录 youtube.com，用 Cookie-Editor 等扩展在 youtube.com 页面导出 JSON（或 Header String）整段粘贴。粘贴 Cookie 对所有网页平台都认 `name=value; …` 串和扩展导出的 JSON 数组（JSON 只留平台自己的域，YouTube 另收 `.google.com`）。一个 Google 账号下有多个频道时，认的是 Studio 当前选中的频道，账号 id 是 `youtube:<频道 id>`。
- **小蜜蜂手机号登录**：登录窗口默认「手机号登录」，走 URS 协议：发短信验证码 → 验证码登录 → `update-urs-token` → `profile`，全程不需要网页。MCP 对应 `xiaomifeng_send_login_code` / `xiaomifeng_login_code`。
- **协议凭据**：小蜜蜂也可以粘贴现有 SDK 导出的 `state.json`；最右没有网页登录，登录窗口默认「粘贴凭据」：
  - 小蜜蜂：`uv run --with cryptography python3 tools/netease.py import-device --output state.json`（需要已 root 的安卓设备），或 `login-code` 验证码登录后落盘。
  - 最右：`uv run --with cryptography python3 tools/zuiyou.py import` / `login` 生成 `zuiyou_account.json`。App 会在 token 过期时用 `passwd` 自动 `renew`。
  - MCP 也可以用 `import_cookie`（`cookie` 参数传整段 JSON）导入，不需要开窗口。

## 闲鱼客服 IM 与自动回复

左侧模式栏 → **闲鱼**（⌘5）→ 选中账号。左栏是客服窗口（打开 / 刷新 / 关闭，收到、自动回复、未读会话、待发计数），右栏是自动回复设置；改动点「保存」才生效，已打开的窗口立刻用新设置。

- **商品管理**：闲鱼模式顶部有「客服 / 商品」两个页签。「商品」里按 **在售 / 已卖出 / 已下架** 列出全部商品（`xianyuIm:manageItems`），每行有封面、标题、商品 ID、价格、状态和资料状态；在售可以「下架」（`xianyuIm:delist` → `mtop.taobao.idle.item.downshelf`），已下架点「去网页上架」打开官方商品页。重新上架没有 mtop 接口，不做假按钮。**无忧卖-售卖中**的商品接口会返回 `FAIL_BIZ_BAD_REQUEST / DOWN_SHELF_FAIL`，这时行上标「无忧卖-售卖中」，提示去闲鱼 App 的「无忧卖 → 售卖中」改库存或结束推广，不再反复点接口。下架成功后会把商品元数据写进本地快照（`xianyu_off_shelf_v1:<accountId>`）：闲鱼商品列表接口不返回已下架商品，靠这份快照让「已下架」页签仍能查到；旧缓存里曾在售、现在接口不返回的商品也会自动补一份快照；接口重新返回该商品时以接口状态为准。商品资料仍然只对在售商品开放。
- **后台运行**：开着自动回复的账号，薯薯启动时（以及保存设置时）在后台隐藏打开客服，不用开着窗口。点窗口的关闭按钮或「收到后台」只是隐藏，自动回复照常；「停止」或退出薯薯才真关。页面关了后台节流（`setBackgroundThrottling(false)`），隐藏时照样每秒扫消息。
- **保活**：有客服窗口开着时 `powerSaveBlocker.start("prevent-app-suspension")`，系统别把 App 挂起；渲染进程崩溃 / 无响应 / 主文档加载失败自动重载；`state()` 连续 3 次读不到或 30 秒没成功也重载；页面报离线，恢复后重载。官方页面自己的 WebSocket 每 15 秒发一次 `/!` 心跳（实测 15.0 秒），不另造一套协议。
- **加载**：用账号自己的 `persist:` 分区打开 `https://www.goofish.com/im?appEntrance=web&id=<uid>`；登录态和检测 / 发布共用，不重新登录、不写 Cookie。
- **注入**：主进程 `executeJavaScript` 注入 `window.__shushuXianyuIM`（`src/main/platforms/xianyu/imInject.ts`，文件头写了页面结构）。买家气泡是 `message-text-left`、我方是 `message-text-right`。新消息按列表末尾的增量认（`src/shared/xianyu-tail.ts`）：往上翻加载历史、React 重绘都不会把旧消息当新的；换会话先等列表稳定再记基线。
- **只读得到正打开的会话**：页面只渲染一个会话。开着自动回复、没有待发回复、窗口 20 秒没人操作时，主进程每 4 秒最多点开一个有未读角标的会话，回它末尾那几条未读。你在窗口里点、打字时它不动。
- **规则**：`src/shared/xianyu-reply.ts` 的 `planXianyuReply`，顺序是系统消息 → 首次（这个会话里我方还没说过话）→ bp；兜底只在 bp 答不上来时发。回复时段外、命中的规则还在冷却里时什么都不发，也不改问 bp。配置存在本机 `kv` 的 `xianyu_im:config:<accountId>`，默认关闭。
- **发送**：只发给收到消息的那个会话：发之前核对顶栏，切走了就不发（记在「上次错误」）；输入框里有人没发出去的字也不发。按「发 送」按钮后等输入框清空才算发出。
- **保险**（`XianyuReplyGuard`）：10 分钟内自己发过的话又被读成买家消息时当回声忽略；一个会话 2 分钟内最多自动回 6 条。
- **bp 回复**（`src/main/platforms/xianyu/bp.ts`）：规则答不上来的交给 bp（bypass）的 `bp --rpc`，不直连任何 LLM 接口。每个买家一个 bp 会话，记得聊过什么；闲 10 分钟关进程，会话 id 记在 `kv`（`xianyu_bp_session:<账号>:<买家哈希>`），下次 `--resume` 接上。启动参数 `--rpc --no-tools --system-file <userData>/xianyu-bp/<账号>/system.md --model <模型>`：不给工具，只会说话；系统提示 = 固定的卖家口吻规则 + 通用资料 + **这个会话所问商品**的资料（`buildBpSystem`；会话页里的商品链接 `item?id=` 给出商品 ID，会话的键也带上商品 ID，同一个买家问两个商品是两个 bp 会话）。**没写资料的商品不交给 bp**，直接走兜底规则，状态里记进 `missingItems`，设置页把它标红排最前。商品列表（`items.ts`，`mtop.idle.web.xyh.item.list`，只列在售；已卖出 / 已下架不用配资料）在 kv 缓存 6 小时，点刷新才重读。问 bp 时带上页面上它还没看过的聊天（被本地规则回掉的、你手动回的；`src/shared/xianyu-context.ts`，最多 20 条，格式「（前面的聊天）… （买家现在发来）…」），「bp 看到哪了」记在 `kv` 的 `xianyu_bp_seen:<账号>:<买家哈希>`。bp 觉得不用回（「好的」「谢谢」）时输出 `[不回复]`，就不发。同一个买家同时只问一次，答的时候新来的话攒着，答完合在一起再问。bp 报错 / 超时（默认 60 秒）时发兜底规则。模型从 `bp models` 选，默认 `go3/deepseek-v4.1-flash`；改了设置会重启这个账号的 bp 进程。bp 按 `~/.cargo/bin`、`~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 找（从 Finder 打开拿不到终端的 PATH）。旧版「LLM 回复」的开关和模式会迁成 bp 的；只有一份「客服资料」（`prompt`）的那版整份迁成通用资料。
- **bp 验证**（2026-12-10）：`test/xianyu-bp.test.ts` 用假的 bp（`test/fixtures/fake-bp.ts`）测参数、同一买家同一会话、重启后 `--resume`、`[不回复]`、报错和超时。真实应用里把页面 `send` 换成桩、临时开 bp：「能便宜点吗」4.7 秒回了按资料的话，bp 答的时候进来的「手机能用吗」排队后接着回，追问「刚才问的价格」答得上；测完配置恢复、bp 进程已关。
- **验证**（2026-12-10，本机 `xianyu:1875335843`）：真实页面上注入后历史消息不产生事件；合成的买家消息、我方消息、往上翻、整表重绘分别产生 1 / 0 / 0 / 0 个事件；未读角标能识别并点开。把页面的 `send` 换成桩、临时开自动回复验证了「兜底 → 回给当前会话」「回声不回」「会话对不上不发」，没有向真实买家发消息，测完配置已恢复。
- **后台验证**（同日）：保存「开着自动回复、规则全关」的配置后客服在后台打开并注入；隐藏时页面计时器每秒 10 次没被节流，合成消息照样收到；关闭按钮只隐藏；重启薯薯后自动在后台打开；「停止」后页面关掉。测完配置已恢复。
- **历史回放**（同日）：读了这个号 8 个会话切成 12 个问答，用 bp 重新回、和当时的回复对比，按结果补全了客服资料（已存进设置，bp 开关没动）。真实应用里验证：「在吗」被规则回掉后问「会掉会员吗」，bp 收到的消息里带着前面那段聊天，回「不会，用的不是你的账号」；测试留下的 bp 会话和 kv 记录已删。
- **客服页掉登录**：账号分区和客服页共用。以前主进程调闲鱼接口（账号检测、读商品列表）会把接口换发的所有 Cookie 写回分区，还把 `.taobao.com` 的改成 `.goofish.com`；风控或换发时下来的登录 Cookie 会把网页的登录态弄坏，客服页右上角变成「登录」、会话列表空了，自动回复等于停了（2026-12-10 读商品列表时撞上过，同时留下风控标记 `x5sec`；重启薯薯从库里恢复 Cookie 后又好了）。现在 `call()` 只把签名 token（`_m_h5_tk`、`_m_h5_tk_enc`）写回，别的只在日志里记名字（`tokenSetCookies`）。另外注入桥的 `state().loggedOut` 认出没登录（页面加载时会闪一下「登录」，连续 15 秒才算）：状态卡标红「没登录，已停」并给「重新登录」；有了比「发现没登录」更晚的登录成功记录就马上刷新客服页，没有就每 10 分钟兜底刷新一次。
- **答不上来、卖家亲自回、规格**（2026-12-11）：那天 bp 对资料外的问题一律回「我确认一下」，对同一个买家敷衍了 4 次；卖家亲自回了它也照样插嘴；资料只写了 199，就漏了 29.9 的规格。现在资料里没有的 bp 输出 `[问卖家]`：不回买家，薯薯弹系统通知（点开调出客服窗口），买家那边只先回一句「稍等，我看下」，同一个会话 30 分钟一次（`XianyuReplyGuard.takeStall`）。注入桥把我方新出现的消息也报上来（`direction: "out"`），不是自动回复刚发的（回声）就当卖家亲自回了，这个会话自动回复停 30 分钟（`noteManual` / `isPaused`），排着的回复和 bp 答案也不发。商品资料加了规格（`specs`：名称、价格、说明），系统提示按规格列出，提醒 bp 先分清买家问的是哪个规格；只写规格不写文字也算写了资料。真实 bp 验证：「需要同时开着吗」「两台电脑」「29.9 和 199 区别」按资料答，「能开发票吗」「额度都用完怎么办」「能便宜吗」给 `[问卖家]`，「好的谢谢」不回。
- **Fork 同款**（「商品」页右上角）：贴分享文案 / 链接 / 商品 ID → 读公开详情（`mtop.taobao.idle.pc.detail`，`src/shared/xianyu-fork.ts`）→ 改标题（可让 bp 改写）、描述、规格名、每档价格（默认按中介设置加价）→ 确认后图片下载并传到自己号（只去元数据、缩到 1600，不做躲查重的处理）→ 推类目 → `mtop.idle.pc.idleitem.publish`。读到时按「共享 / 破解 / 永久 / 资源 / 网盘 / 概不退」这类词标黄提醒（只提醒不拦）。
- **中介（转卖虚拟商品）**（「中介」tab，`platforms/xianyu/broker*.ts`、`src/shared/broker.ts`，设计 `docs/superpowers/specs/2026-12-11-xianyu-broker-design.md`）：fork 发布后记下「我的商品 ↔ 原商品 / 原卖家」和每档规格的对应（迁移 v3–v5）。每档一个货源方式：转单（默认，没货）、可重复发（一份内容发给所有人）、库存（一码一用，粘贴导入）。每 60 秒读卖出订单（`sold.get`；19 位订单号按字符串读，`parseMtopJson`）：可重复发 / 库存直接在「我的商品 + 买家」会话里发 → 虚拟发货（`consign.dummy`）；转单排队，同一原卖家一次一单 → 在买货号上打开和原卖家的会话（`im?itemId=&peerUserId=`）记基线 → 待办「去付款」→ 原卖家在基线之后发来的第一条文字原样转给买家并发货，卡片 / 系统消息进待办，付款 15 分钟没货提醒并回买家一句。bp 答不上来时，中介商品的问题原样转问原卖家（同一原卖家一次一个、30 分钟超时），回复用你的口吻转述给买家并追加进商品资料「问过原卖家的」。转单第一次收到的东西在待办里分类：能重复发 / 一次性 / 不确定；没标成可重复发的内容绝不发给第二个买家。客服 IM 认会话角色：商品不是自己的会话（找原卖家）不自动回复。买货号可以是卖货号自己或另一个闲鱼号（另一个号的客服页以买家身份后台开着）。只读接口 `GET /xianyu/broker?accountId=`（MCP 令牌，发出去的码不出本机）留给以后口袋工坊的手机工作台。
- bp 偶尔在 `--no-tools` 下还吐工具调用标记（DSML）：一律当失败，绝不当回复发出去。
- **按商品验证**（同日）：真实应用里写了资料的商品（1088617066010）交给 bp，系统提示文件里有通用资料和这个商品、没有别的商品；把它的资料清空后同一个问题改发兜底规则、`missingItems` 记下它、设置页标红。测完配置恢复，测试 bp 会话已删。
- **限制**：DOM 结构是看官方页面写的，改版可能要改 `imInject.ts`；只有图片的消息不回。

## 新增平台的 MCP 工具

| 平台 | 工具 |
|---|---|
| 微博 | `weibo_list_posts` / `weibo_publish` / `weibo_delete_post` |
| 今日头条 | `toutiao_list_posts` / `toutiao_publish` |
| 微信公众号 | `wechat_mp_list_posts` / `wechat_mp_publish` |
| Threads | `threads_list_posts` / `threads_publish` / `threads_delete_post` / `threads_search` |
| 快手 | `kuaishou_list_posts` / `kuaishou_publish` |
| 哔哩哔哩 | `bilibili_list_posts` / `bilibili_publish` |
| YouTube | `youtube_list_posts` / `youtube_publish` |
| 网易小蜜蜂 | `xiaomifeng_send_login_code` / `xiaomifeng_login_code` / `xiaomifeng_list_posts` / `xiaomifeng_feed` / `xiaomifeng_search` / `xiaomifeng_publish` / `xiaomifeng_comments` / `xiaomifeng_comment` / `xiaomifeng_like_note` |
| 最右 | `zuiyou_list_posts` / `zuiyou_feed` / `zuiyou_search` / `zuiyou_publish` / `zuiyou_set_visibility` / `zuiyou_delete_post` |

快手发布走创作者中心协议：预上传 → 二进制上传 → `finish`（`__NS_sig3`）→ `submit`；签名 VM 在 `resources/kuaishou/`，用 Electron 自带 Node 跑，不需要额外安装。微博目前只支持纯文字；小蜜蜂图文发布依赖 NOS 上传链；最右支持文字 / 单图 / 视频。头条（mp.toutiao.com）的认人、文章列表和发布都在账号后台页里发请求，页面风控 SDK（secsdk）自动补 `msToken` / `a_bogus`；发布走 `POST /mp/agw/article/publish`（`save=1` 发布、`save=0` 存草稿），标题 2–30 字，正文可以是 HTML 或纯文本，封面可选（jpg / png / webp，≤10MB），提交后要过审核。公众号（mp.weixin.qq.com）的认人、发表记录、存草稿都在账号后台页里带 token 发接口：封面 `filetransfer` 上传 → `cropimage` 裁 2.35:1 和 1:1 → `operate_appmsg sub=create`（其余表单字段的默认值在 `platforms/wechat_mp/draftFields.ts`）；发表没有能直接调的接口，要在编辑页点「发表」，最后一步「微信验证」必须管理员用手机微信扫码，所以 `wechat_mp_publish` 发表时会把后台页亮出来、发通知，等人扫码（最多 10 分钟）。B 站投稿走网页投稿协议：`preupload` → upos 分片上传 → 封面（`/x/vu/web/cover/up`，可选）→ `/x/vu/web/add/v3`（csrf 取 `bili_jct`），支持仅自己可见（`is_only_self`）和定时（2 小时后、15 天内）；标签至少 1 个，分区默认 21（生活 · 日常），投稿后要过审核。YouTube 认人和列视频走 Studio 内部接口（`studio.youtube.com/youtubei/v1/creator/get_creator_channels`、`list_creator_videos`，`SAPISIDHASH` 鉴权，配置从 Studio 页面的 `ytcfg` 读）；发视频在账号后台页里按 Studio 网页操作（上传框 → 标题 / 说明 / 标签 → 不是面向儿童 → 公开范围，默认公开 → 等文件传完 → 发布），选择器写在 `platforms/youtube/publish.ts` 开头，Studio 改版先看那里。

## 和 Swift Mac 版的对应

| Swift Mac 版 | 桌面版 |
|---|---|
| 平台列表 + 账号 tabs、概览 / 需要处理、账号详情（状态说明、数据卡片、30 天趋势） | 同（React） |
| 登录窗口：WebView 登录 / 粘贴 Cookie；视频号 OCR 点「允许」 | 同；新登录用新分区，重新登录沿用账号分区；授权助手是 `native/` 下的命令行 |
| 打开平台页面（注入 Cookie、关窗写回） | 直接用账号分区，不用注入 / 写回 |
| 定时检测（间隔、未检测立即测、出错 10 分钟重试）、通知、菜单栏 | 同 |
| MCP：公共 + 小红书 / 抖音 / 闲鱼 / 视频号工具，平台端点、令牌、启用开关、写前确认、调用记录 | 同（工具名不变）；另加 `open_account_page`、`browser_acquire_page` / `browser_release_page` / `browser_list_pages` / `browser_show_page` |
| 抖音：自签 a_bogus + guard、CSRF 页、写操作凭证抓取、从 devchrome 同步 Cookie | 都不要了：请求在账号后台页里发，页面 SDK 自己签；发布用 Playwright 驱动后台页 |
| 小红书：隐藏签名页 + 带签名头直连 | 同 |
| 闲鱼：mtop md5 签名、令牌换发写回 | 同，换发的 Cookie 写回分区 |

## 账号的浏览器页面

每个账号可能同时开着三种页面，都在它自己的浏览器环境里，账号详情的「浏览器页面」卡片能看到，并能显示 / 隐藏 / 关闭；概览里标「n 个页面」：

- **后台页**：检测、平台工具、抖音发布在这里跑，同一账号排队执行；空闲 10 分钟自动关。显示出来后点窗口关闭只是隐藏，不打断正在跑的任务。
- **平台页面窗口**：「打开 xx 页面」或 MCP `open_account_page` 打开，给人看、让人完成身份验证。
- **AI 租用的页面**：MCP `browser_acquire_page` 租的独立页面，可以在卡片里显示或收回。

## AI 怎么知道用法

MCP `initialize` 返回 `instructions`（Claude Code 等客户端会自动读），内容在 `src/shared/guide.ts`：先 `list_accounts` 看状态，失效用 `open_login`、需验证用 `open_account_page`，优先用现成平台工具，做不到再租页面用 Playwright / Puppeteer / CDP 自己操作，同一账号写操作排队。另有 `get_usage_guide` 工具返回同一份说明；MCP 页「给 AI 的使用说明」可以复制给不读 `instructions` 的 AI。

## 多个 AI 同时操作

`browser_acquire_page` 在账号分区里开一个独立隐藏页，返回 `cdpUrl` 和 `targetId`：

```js
const browser = await chromium.connectOverCDP(cdpUrl);           // Playwright
// 在 browser.contexts() 的页面里，用 newCDPSession(page) → Target.getTargetInfo 找 targetId
const pptr = await puppeteer.connect({ browserURL: cdpUrl });      // Puppeteer：browser.targets() 里找 targetId
```

不要自己新开页面（不在账号环境里）。不同账号可以并行；同一账号的写操作请排队。用完 `browser_release_page`。
