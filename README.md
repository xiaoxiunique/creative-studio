<h1 align="center">
  <img src="assets/readme/logo.png" width="128" alt="拍板应用图标"><br>
  拍板
</h1>

<p align="center"><strong>Agent 负责做，人负责拍板。</strong><br>在 Mac 上做片、管理账号和排期，用 iPhone 随时审片、提修改、看数据。</p>

<p align="center"><a href="TRIAL.md"><strong>→ Trial 作答：当 Agent 能做完整部作品，人还需要什么</strong></a></p>

<p align="center"><a href="https://r2.bunjs.dev/paiban/paiban-promo-v005.mp4"><img src="https://r2.bunjs.dev/paiban/paiban-promo-v005-cover.png" width="720" alt="点击播放拍板 90 秒演示视频"></a><br>▶ 90 秒演示视频（点击播放）</p>

Coding Agent 已经能自己写稿、做片、发布，制作不再是难点。剩下三件事只能人来做：**定方向**（做什么题材、发到哪、要不要自动发），**指出哪里不对**（具体到哪一版的哪一秒），**决定发不发**。拍板把这三件事做成界面，其余交给 Agent。

## 先做一条片子

在「创作」点 **「新项目」**，写下要做的内容，附上素材。Agent 写稿、找素材、做片并检查画面。做过的项目可以用搜索和标签找回来。

比如，一部十多分钟的片子里，古书右边多了一条色卡。停在第 376.5 秒，点 **「引用此刻」**，再说一句「把右边的色卡裁掉」。意见会带上第 2 版的画面和时间。第 3 版做好后，打开 **「只看改动」** 复查第六段。在 Mac 上点对话里的引用，再点「版本对比」，就能看到第 2 版和第 3 版的对应画面。段落变长或缩短时，拍板会按同一段的相对进度对齐，找不到对应段就按原来的秒数定位。从「待我处理」打开对比也会保留当前播放位置。

| 引用画面，说明要改哪里 | 两版同步播放，核对修改 |
|---|---|
| ![引用第 2 版 376.5 秒，输入裁掉色卡的修改意见](assets/readme/creation.png) | ![同一秒的第 2 版和第 3 版，右侧色卡已经裁掉](assets/readme/compare.png) |

手动创建的项目，**定稿和发布是两步**。选定满意的版本后，可以先留着。需要发布时，再选账号、核对文案并确认。

## 把日更交给运营计划

1. 在 Mac「运营」点 **「新选题」**，选一个已有项目作为模板，设好题材、发布账号、每天几条和发布时间。也可以让「运营助手」帮你调整计划。
2. 打开 **运营时钟**，Agent 就会按计划选题和做片。时钟默认关闭。新选题默认等你确认才发。打开「自动发布」后，成片到点直接发。关闭后，已确认但尚未开始发布的作品会退回待确认。
3. 进入「创作」的 **「待我处理」**，按组查看成片待确认、发布待核对和制作失败的条目。Mac 上用 J / K 切换。可以提修改，也可以点「核对发布」，逐个平台检查版本、文案、账号和时间。若另一端已处理或版本、账号、排期发生变化，重新核对后再决定。

![Mac 待我处理，左侧保留创作项目与标签，右侧显示成片和本版改动](assets/readme/review.png)

「运营」里的 **「排期」** 可以逐周查看，历史记录在「已发」。**「概览」** 显示累计播放、粉丝、30 天净增、近 7 天播放、30 天播放中位数、7 天收藏率和热门作品。柱状图和折线图共用刻度，Mac 悬停或用方向键选一天，iPhone 点按同一天，就能对照不同平台。

![全占说在抖音、视频号和快手的账号数据、近七天趋势与热门作品](assets/readme/ops.png)

运营图表按作品发布日期汇总公开作品的累计播放量。演示使用独立环境，项目对话和排期是示例。概览取自 12 月 15 日的公开作品快照，平台返回的作品范围和采集时间与下方七周统计不同。

## 手机上随时做片

Mac 在家里跑着，iPhone 通过 Tailscale 连回来，制作照样在 Mac 上。路上想到一个题，掏出手机写一句就开工。Agent 做完，在手机上看片、指着某一秒提修改、核对发布、看数据，不用回到电脑前。

| 开一个新项目 | 处理待办 | 指着这一秒改 | 核对发布 | 看数据 |
|:-:|:-:|:-:|:-:|:-:|
| ![新建项目：选比例和配音，写一句需求](assets/readme/iphone-new.png) | ![创作首页：搜索、标签和待我处理](assets/readme/iphone-home.png) | ![项目页：引用第 3 版 6.5 秒，写一句修改](assets/readme/iphone.png) | ![核对发布：按平台切换标题和文案](assets/readme/iphone-review.png) | ![运营概览：近 7 天播放和热门作品](assets/readme/iphone-ops.png) |

手机截图用的是 `bun run demo` 里的示例数据。

## 真实结果

拍板是从作者自用的系统整理出来的。作者用它运营历史与时事解说号「全占说」。按作者的记录，选题、制作、发布都按计划自动完成后，**每天基本不花时间**。下表统计 2026 年 10 月 28 日至 12 月 15 日发布的作品和累计播放。粉丝数分别从视频号 11 月 8 日、抖音 11 月 1 日的快照算到 12 月 15 日。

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

数据由作者的另一个账号管理 App「薯薯」从各平台创作者后台只读采集。[制图脚本](scripts/readme-charts.ts) 从本机薯薯的每日快照库读取粉丝数和抖音每日播放量。视频号没有每日播放快照，脚本通过薯薯 MCP 的只读工具 `channels_list_posts` 取每条作品的累计播放量，按作品发布周汇总。仓库不含原始快照，单靠克隆仓库无法复现这些图表。

## 代码结构

| 目录 | 内容 |
|---|---|
| `server/` | Rust 后端，管理创作项目、版本、发布记录和运营计划，通过 MCP 提供运营工具 |
| `mac/` | Electron 桌面端，有创作、账号、运营三个模式。启动时若 8821 端口空闲，会拉起打包的后端 |
| `ios/` | SwiftUI 手机端，有创作、运营、账号三个标签页，扫 Mac 上的二维码配对 |
| `shared/PlatformLogos.xcassets/` | Mac 和 iPhone 共用的 11 个平台 SVG，构建时请保留相对路径。[图标来源](shared/PlatformLogos.md) |
| `server/starter/` | 首次引导时复制进空作品库的起步模板：制作规则和用系统配音、ffmpeg 出片的脚本 |
| `demo/` | `bun run demo` 用的只读样例：3 个原创短片项目、待办和运营数据 |

后端默认监听所有 IPv4 网卡（`0.0.0.0:8821`），方便 iPhone 通过 Tailscale 连接 Mac。Mac 客户端默认连接 `127.0.0.1:8821`。除健康检查 `/api/health` 和网络探测 `/api/network/probe` 外，后端接口都需要令牌。

`engine/`、`spikes/`、`experiments/` 是早期的动效引擎和交互原型，现在的产品不依赖它们。

推送到 main 或提 PR 时，GitHub Actions 跑后端和 Mac 端测试（`.github/workflows/ci.yml`）。iOS 测试和无签名试打包手动触发（`package-check.yml`）。正式安装包在本机用开发者证书签名后发布（`mac/scripts/github-release.sh`）。

## 跑起来

### 第一次打开拍板

安装并登录 [Claude Code](https://code.claude.com/docs/en/setup) 或 [Codex CLI](https://developers.openai.com/codex/cli/)，任选一个就能从制片用到发布。首次打开 Mac 版拍板，跟着引导走三步。

1. **选作品库。** 在系统选择框里新建一个空目录，保存时拍板会写入起步模板。已有作品库就选包含 `projects/` 的那一层，拍板会保留里面的文件。
2. **选默认 Agent。** 选择 Claude Code 或 Codex。还没安装时可以点「安装说明」，装好并登录后点「重新检测」。新项目可以单独选制作工具，后续修改沿用项目的选择。
3. **选是否登录平台。** 点「跳过，进入创作」就能做片。要发布时再去「账号」登录，拍板会自动连接本机 MCP 服务。运营时钟默认关闭。

在「创作」点「新项目」，试试「做一条 20 秒的短片，介绍泉州开元寺」。起步模板用插图和字幕做画面，配音用 macOS 系统语音，最后由 ffmpeg 合成。第一版做完后，暂停、点「引用此刻」，写下修改意见，再用「只看改动」复查。可以在「设置 → 作品库」更换目录和默认 Agent，保存后立即生效。

### 各环节的准备工作

| 环节 | 需要准备什么 |
|---|---|
| 制片和修改 | 作品库和默认 Agent。起步模板还需要 [ffmpeg 和 ffprobe](https://formulae.brew.sh/formula/ffmpeg)，用 Homebrew 可运行 `brew install ffmpeg`。 |
| 新建选题、和运营聊 | 选一个已有项目当模板，选好发布账号。运营时钟关闭时也能主动发消息，默认 Agent 会回复。 |
| 每日选题、排期和做片 | 在配置文件中自行开启 `[ops] enabled = true` 并重启后端。选题和排期用默认 Agent，制作工具可按选题单独指定。 |
| 运营助手 | 可跨计划查看和调整选题。首次默认跟随 Claude Code 或 Codex 的选择，也能在助手里单独切换。 |
| 手动发布 | 在「账号」登录目标平台，在「设置 → 给 AI 用」开启本机 MCP 和对应平台的发布工具。默认 Agent 起草文案，等你核对并确认后才调用发布工具。 |
| 计划发布 | 同样需要平台账号和本机 MCP。时钟开启后，拍板按排期直接调用发布工具。自动发布默认关闭，未开启时请先核对并确认。 |
| 热点雷达 | 开启运营时钟和选题的热点选项。默认 Agent 可以判断热点，已配置 `DEEPSEEK_API_KEY` 时也能直接使用 DeepSeek。 |

### 先看演示（不需要作品库和账号）

只想体验审片、引用、版本对比、待办和核对发布，可在开发环境从仓库根目录运行下面的命令。首次启动会编译后端。演示使用独立的只读示例数据，关闭窗口后重置。

```sh
cd mac && bun install && node node_modules/electron/install.js && bun run demo
```

### 从源码启动 Mac 端

当前原生工具按 Apple 芯片、macOS 14 及以上编译。准备好 Xcode、Rust、Bun 和 Node.js 22.12 及以上版本。下面各组命令都从仓库根目录开始。

```sh
cd mac
bun install
node node_modules/electron/install.js
bun run build:native  # 首次开发或修改后端、起步模板、Swift 助手后执行
bun run dev
```

`dev` 不编译后端。打包时在 `mac/` 运行 `bun run dist`，它会先执行 `build:native`，再生成 `release/mac-arm64/拍板.app`。[打包配置](mac/electron-builder.yml) 指定了作者的签名身份，换机器打包时需按本机证书调整。

<details>
<summary>高级用法：手写配置、接入已有作品库和设置各环节的 Agent</summary>

### 配置作品库和 Agent

后端读取 `~/.config/shizhen/config.toml`。有 `[creation]` 时直接使用已有配置。手动编辑文件后需重启后端。

```toml
[creation]
root = "~/video"  # 换成你的作品库根目录
agent = "codex"   # 或 "claude"
# codex = "/绝对路径/codex"
# claude = "/绝对路径/claude"
```

通过引导配置时，后端连接本机 MCP 用的地址和令牌会跟随「设置 → 给 AI 用」。手动写过的 `shushu_url`、`shushu_token` 保持原样。更换默认 Agent 后，计划的后续对话使用新工具，之前的消息仍可查看。

省略 `agent` 时使用 bp（作者自用的 Agent，没有公开版本），自己手写配置时请填 `codex` 或 `claude`。

[起步模板](server/starter/AGENTS.md) 从项目的 `story.json` 读取分镜。在作品库根目录运行 `./build <项目名> --note "初版"` 即可构建。接入原有制片工具时，拍板会让 Agent 按该库的 `AGENTS.md` 补充 `brief.md`、`project.mjs` 和 `segments/`，执行 `bun run registry` 和 `bun run build <项目名> --note "初版"`。两种方式都从 `projects/<层级>/<项目名>/builds/v001/` 等版本目录读取成片和 `manifest.json`，层级可以是 `demo`、`production` 或 `pipeline`。

</details>

### 验证后端和 iPhone 端

```sh
cd server && cargo test
```

iPhone 端还需要 XcodeGen。真机配对时，两端先连上同一个 Tailscale 网络，再用 iPhone 扫 Mac「设置 → 连接手机」里的二维码。

```sh
cd ios && xcodegen generate
xcodebuild -project Shizhen.xcodeproj -scheme Shizhen -destination 'platform=iOS Simulator,name=iPhone 17' test
```

<details>
<summary>为什么代码里叫 shizhen</summary>

产品早期叫「拾帧」。应用 ID、数据目录、后端程序名和 Xcode 工程沿用了代号 `shizhen`，改它们要迁移已有数据、重新配对手机，所以保留。界面上统一叫「拍板」。
</details>
