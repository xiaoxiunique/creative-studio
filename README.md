<h1 align="center">
  <img src="assets/readme/logo.png" width="128" alt="拍板应用图标"><br>
  拍板
</h1>

<p align="center"><strong>Agent 负责做，人负责拍板。</strong><br>一个人运营内容账号的工作台：Mac 上执行，iPhone 上随时看和改。</p>

![拍板的运营概览：全占说在抖音、视频号、快手的播放和涨粉](assets/readme/ops.png)

## 它解决什么问题

Coding Agent 已经能自己写稿、做片、发布，制作不再是难点。难的是三件只能人来做的事：**定方向**（做什么题材、发到哪、要不要自动发）、**指出哪里不对**（具体到哪一版的哪一秒），**决定发不发**。拍板把这三件事做成界面，其余交给 Agent。

## 怎么用

1. **定计划**：在「运营」里新建一个选题计划：题材方向、每天几条、发哪些平台、要不要自动发布。也可以直接跟「运营助手」（Claude 或 Codex）说，让它改计划。
2. **Agent 干活**：打开运营时钟后，Agent 按计划选题、写稿、做片；开了自动发布就按时发出去。人不用守着。
3. **想改时拍板**：在「创作」里停在某一秒点「引用此刻」，说一句哪里不对，Agent 出新版；两版同步对比，满意了定稿。手机上也能做同样的事。

| 创作：指着某一秒提修改 | 版本对比：两版同步播放 |
|---|---|
| ![创作页，标出本版改动的片段](assets/readme/creation.png) | ![两版停在同一时刻对比](assets/readme/compare.png) |

<details>
<summary>iPhone 上审片</summary>
<p align="center"><img src="assets/readme/iphone.png" width="280" alt="iPhone 审片页，可以逐帧移动、引用当前画面"></p>
</details>

## 真实结果

拍板是从作者自用的系统整理出来的。作者用它运营历史与时事解说号「全占说」，选题、制作、发布都按计划自动完成，**每天基本不花时间**。10 月 28 日到 12 月 15 日：

| | 视频号 | 抖音 |
|---|---|---|
| 发布 | 236 条 | 181 条 |
| 播放 | 约 319 万 | 约 155 万 |
| 粉丝 | 659 → 12,852 | 37 → 3,465 |

![全占说的粉丝增长](assets/readme/growth-followers.svg)

**视频号**：236 条里 75 条播放过万、5 条过十万，单条中位数 4,634。每周发布的作品播放从 11 月初的几万涨到 11 月底的近 90 万。

![全占说视频号每周发布作品的播放](assets/readme/growth-channels.svg)

**抖音**：日均播放从自动化之前的 171 次涨到之后的 39,808 次，5 秒完播率从 40%–50% 升到 75%–83%。

![全占说在抖音的每日播放，11 月 7 日开始自动化](assets/readme/growth-views.svg)

「看懂世界的一分钟」「儿童英语对话」两个号也在用同一套系统测新题材：开一个新号，就是新建一个运营计划。

数据来自各平台创作者后台的只读接口，图由 [scripts/readme-charts.ts](scripts/readme-charts.ts) 生成。视频号后台没有每日播放，所以按作品的发布周汇总。

## 代码结构

| 目录 | 内容 |
|---|---|
| `server/` | Rust 后端（`127.0.0.1:8821`）：创作项目、版本、发布记录、运营计划。制作时调用 Claude Code、Codex 等 Agent；运营能力通过 MCP 开放给 Agent |
| `mac/` | Electron 桌面端：创作、账号、运营三个模式，启动时自动带起后端 |
| `ios/` | SwiftUI 手机端：创作、运营、账号三个 tab，扫 Mac 上的二维码配对 |

`engine/`、`spikes/`、`experiments/` 是早期的动效引擎和交互原型，现在的产品不依赖它们。

## 跑起来

需要 macOS、Bun、Rust、Xcode 和 XcodeGen，以及一个已登录的命令行 Agent（Claude Code 或 Codex）。

```sh
# Mac 端（会顺带编译后端）
cd mac
bun install
node node_modules/electron/install.js
bun run dev      # 开发
bun run dist     # 打包到 release/mac-arm64/拍板.app
```

```sh
# 后端测试
cd server && cargo test
```

```sh
# iPhone 端
cd ios && xcodegen generate
xcodebuild -project Shizhen.xcodeproj -scheme Shizhen -destination 'platform=iOS Simulator,name=iPhone 17' test
```

配置在 `~/.config/shizhen/config.toml`：`[creation] root` 指向作品库；`[ops] enabled` 是运营时钟，默认关，打开后才会按计划自动做片和发布。

<details>
<summary>为什么代码里叫 shizhen</summary>

产品早期叫「拾帧」。应用 ID、数据目录、后端程序名和 Xcode 工程沿用了代号 `shizhen`，改它们要迁移已有数据、重新配对手机，所以保留。界面上统一叫「拍板」。
</details>
