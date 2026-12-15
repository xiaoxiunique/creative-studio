<h1 align="center">
  <img src="assets/readme/logo.png" width="128" alt="拍板应用图标"><br>
  拍板
</h1>

<p align="center"><strong>Agent 负责做，人负责拍板。</strong></p>

拍板是一个人运营内容账号的工作台。你在运营计划里定好选题方向、每天做几条、发到哪些平台、要不要自动发布。打开运营时钟后，Agent 就按计划选题、写稿、做片。想改的时候，指着某一版的某一秒说哪里不对，等新版出来再对比定稿。

## 真实结果

拍板是从作者自用的内部系统整理出来的。作者用它运营历史与时事解说账号「全占说」，选题、制作、发布都按计划自动完成，每天基本不用花时间。

2026 年 10 月 28 日至 12 月 15 日，「全占说」在视频号发了 236 条视频（约 319 万次播放），在抖音发了 181 条（约 155 万次播放），在快手发了 21 条（约 7 万次播放）。

截至 12 月 15 日，视频号粉丝从 11 月 8 日的 **659 人**增至 **12,852 人**，抖音粉丝从 11 月 1 日的 **37 人**增至 **3,465 人**。

![全占说在视频号和抖音的粉丝增长折线图](assets/readme/growth-followers.svg)

抖音账号在 9 月 30 日至 11 月 6 日的 38 天里，日均播放 **171 次**。11 月 7 日开始自动化运营，到 12 月 14 日同样是 38 天，日均播放 **39,808 次**。5 秒完播率从 11 月初的 40%–50% 升至 12 月中旬的 75%–83%。

![全占说在抖音的每日播放量，12 月 10 日达到单日峰值 368,352 次](assets/readme/growth-views.svg)

同一套系统还在测「看懂世界的一分钟」「儿童英语对话」等新题材——开一个新号就是新建一个运营计划。

数据来自各平台创作者后台的只读接口。[绘图脚本](scripts/readme-charts.ts)用薯薯保存的每日账号快照生成两张图。图表和下方运营截图的采集时间不同，播放图按观看日期统计，运营页按作品发布日期汇总。

作品和发布记录在 `~/.config/shizhen/creation`（567 个作品、825 轮制作、577 条发布成功）。

## 看看它

**创作**页用深色标出这一版改过的片段，停在第 5.7 秒点「引用此刻」，就能在右侧对话里说清楚这一帧怎么改。

![全占说的左拉项目第 2 版，播放器下方标出第 1 段和第 5 段有改动](assets/readme/creation.png)

在**版本对比**里，把第 21 版和第 22 版同步拖到第 34.50 秒，按 ← / → 逐帧看画面，切换「听左」和「听右」比较旁白。

![同一时刻的两版画面，左边是讲述者，右边已切到神户街景](assets/readme/compare.png)

在**运营概览**里选中「全占说」，就能并排查看三个平台的累计播放、粉丝数和近 30 天净增粉丝。

![全占说在抖音、视频号和快手的账号数据与近 7 天播放量](assets/readme/ops.png)

## 三端

| 目录 | 是什么 |
|---|---|
| `server/` | Rust 后端 `shizhen-server`（默认 `127.0.0.1:8821`）：创作项目、制作轮次、版本、发布记录、运营计划。制作时调用 Coding Agent（Claude Code、Codex 等）在作品库里干活；运营能力通过 MCP（`/mcp/ops`）开放给 Agent，「运营助手」就是一个用这些工具改计划的 Claude / Codex。 |
| `mac/` | Electron 桌面端，三个模式：**创作**（项目列表、对话、版本条、引用某一刻/某一段提修改、本版改动标注、两版同步对比、停止制作、定稿和发布）、**账号**（多平台登录态，发布和读数据走 App 自带的 MCP `127.0.0.1:8811`）、**运营**（选题计划、排期、已发、播放与涨粉、自动发布开关、运营助手）。启动时自动带起后端。 |
| `ios/` | SwiftUI 手机端，创作 / 运营 / 账号三个 tab：随时发想法和素材、审片、看运营、和运营助手聊。扫 Mac 上的二维码配对（经 Tailscale）。 |

<details>
<summary>在 iPhone 上逐帧找到左拉视频的第 5.7 秒，点「引用」就能提修改。</summary>

<p align="center">
  <img src="assets/readme/iphone.png" width="280" alt="iPhone 审片页停在 0:05.7，底部可逐帧前后移动或引用当前画面">
</p>
</details>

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
