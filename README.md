# 拍板

**Agent 负责做，人负责拍板。** 拍板是一个人运营内容账号的工作台：在运营计划里定下选题方向、每天几条、发到哪些平台、要不要自动发布，Agent 就按计划选题、写稿、做片、发布；作者只在想改方向时进来，指着某一版、某一秒说哪里不对，对比两版后定稿。

## 真实结果

拍板是从作者自用的内部系统整理出来的。用它运营的「全占说」（历史与时事解说），10-28 到 12-15：

- 视频号 236 条、约 319 万播放；抖音 181 条、约 155 万播放；快手 21 条、约 7 万播放。
- 视频号粉丝 659 → 12,852（11-08 → 12-15）；抖音粉丝 32 → 3,465。
- 抖音日均播放：自动化之前约 170，之后 38 天日均约 4 万；5 秒完播率从 0.4–0.5 升到 0.75–0.83。
- 作者每天基本不花时间：选题、制作、发布都由运营计划自动完成。

同一套系统还在测「看懂世界的一分钟」「儿童英语对话」等新题材——开一个新号就是新建一个运营计划。

数字来自各平台创作者后台的只读接口；作品和发布记录在 `~/.config/shizhen/creation`（567 个作品、825 轮制作、577 条发布成功）。

## 三端

| 目录 | 是什么 |
|---|---|
| `server/` | Rust 后端 `shizhen-server`（默认 `127.0.0.1:8821`）：创作项目、制作轮次、版本、发布记录、运营计划。制作时调用 Coding Agent（Claude Code、Codex 等）在作品库里干活；运营能力通过 MCP（`/mcp/ops`）开放给 Agent，「运营助手」就是一个用这些工具改计划的 Claude / Codex。 |
| `mac/` | Electron 桌面端，三个模式：**创作**（项目列表、对话、版本条、引用某一刻/某一段提修改、本版改动标注、两版同步对比、停止制作、定稿和发布）、**账号**（多平台登录态，发布和读数据走 App 自带的 MCP `127.0.0.1:8811`）、**运营**（选题计划、排期、已发、播放与涨粉、自动发布开关、运营助手）。启动时自动带起后端。 |
| `ios/` | SwiftUI 手机端，创作 / 运营 / 账号三个 tab：随时发想法和素材、审片、看运营、和运营助手聊。扫 Mac 上的二维码配对（经 Tailscale）。 |

另外：`engine/` 是早期复制进来的程序化动效引擎，现在的制作在作品库（`[creation] root`）里进行，不依赖它；`spikes/`、`experiments/` 是早期交互原型，不是运行中的代码；`docs/` 是本地计划和截图（不进 git）。

## 跑起来

需要 macOS、Bun、Rust、Xcode + XcodeGen，以及一个已登录的命令行 Agent（Claude Code 或 Codex）。

```sh
# Mac 端（会顺带编译后端）
cd mac
bun install
node node_modules/electron/install.js
bun run build:native
bun run dev                 # 开发
bun run dist                # 打包，产物在 release/mac-arm64/拍板.app

# 后端单独测试
cd server && cargo test

# 手机端
cd ios && xcodegen generate
xcodebuild -project Shizhen.xcodeproj -scheme Shizhen -destination 'platform=iOS Simulator,name=iPhone 17' test
```

后端配置在 `~/.config/shizhen/config.toml`：`[creation] root` 指向作品库，`[ops] enabled` 控制运营时钟（默认关，打开后才会按计划自动做片和发布）。

## 关于名字

产品早期叫「拾帧」，代号 `shizhen` 沿用在应用 ID（`com.xiaoxiunique.shizhen.*`）、数据目录（`~/.config/shizhen`、`shizhen-mac`）、后端程序名和 Xcode 工程里，改它们要迁移已有数据和重新配对，所以保留。界面上的名字统一是「拍板」。
