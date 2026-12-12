# Repository Guidelines

## 先理解产品

先读 [项目背景](README.md)。拾帧是给创作者日常使用的产品。设计流程先写清「用户从哪里进入、想表达什么、看到什么结果、怎样反悔」。技术日志放在制作过程里，不用模型参数代替创作意图。不要把规划中的能力写成已上线。

## 代码与边界

- `desktop/electron/`：窗口、预加载桥接和服务生命周期（CommonJS，`.cjs`）。开发时只保留一个拾帧客户端，先确认没有未保存输入或运行中的制作任务再重启。
- `desktop/ui/src/`：React + TypeScript。页面在 `views/`，审片组件在 `work/`，共享状态在 `store.tsx`。沿用两空格、单引号，组件用 PascalCase，函数用 camelCase。
- `desktop/server/`：Bun 本机服务。`types.ts` 定义数据，`store.ts` + `db.ts` 负责 SQLite 持久化，`http/routes/` 处理接口，`production/` 管理任务和版本，`media/` 负责剪辑渲染。
- `desktop/tests/`：服务、时间轴、渲染回归。`ios/Shizhen/`：SwiftUI 客户端（`Models/`、`Net/`、`Features/`、`App/`），`ios/ShizhenTests/` 是单元测试；工程配置改 `ios/project.yml`，`Shizhen.xcodeproj` 由 XcodeGen 生成，不手改。
- `assets/` 存放项目资源。原型和 `experiments/`、`spikes/` 不代表运行中的客户端；`docs/` 含产品目标与评审记录，`README` 才是当前事实。

## 制作与数据约束

- Mac 是执行端，手机通过 Tailscale 采集、同步和审片。保留离线补传与去重；不回退到普通局域网，不引入云端渲染。
- `engine/` 复制自 `video`，单向同步：需要上游改进时手动挑选，运行时不依赖外部仓库。
- 制作助手在作品目录按 `engine/AGENTS.md` 工作，可使用 kits 和真机机身，逐镜预览并查看接触表。参考稿可改写，逐句配画时锁定原文。新建项目的场景不绑定成片风格。
- 脚本页直接「制作视频」，审片台按修改范围重做。不要把渲染技术做成单独入口。相关实现见 `work/VideoForm.tsx` 和 `production/motion.ts`。定稿复用草稿源码与配音。
- 重做追加版本，保留旧片、批注和来源。生成版与口播版的编辑能力不同。生成发布包不等于发布。
- 测试用 `freshHome()` 或独立的 `SHIZHEN_HOME`。不要提交口令、配对链接、私人素材、模型密钥或渲染缓存。
- 数据库迁移只在 `server/db.ts` 的列表末尾追加，不修改已发布步骤。备份前退出客户端并复制整个数据目录。

## 构建与验证

在 `desktop/` 执行，使用 Bun，保留现有锁文件：

```sh
bun install && (cd ui && bun install)
(cd ../engine && bun install)
bun run app          # 构建界面并启动 Electron
bun run server       # 只启动 Bun 服务
bun run build:ui     # tsc -b + Vite 打包
(cd ui && bun run lint)          # oxlint，配置在 ui/.oxlintrc.json
bun test                         # 全部回归；动效用例默认 skip
bun test tests/store.test.ts     # 单个文件
bun test tests/store.test.ts -t 'newId'   # 单个用例
TEST_MOTION=1 bun test tests/motion.test.ts
```

测试放在 `desktop/tests/*.test.ts`，按领域命名（`store`、`http`、`production`…）。服务端用 `bun:test`，每个用例前 `freshHome()` 隔离数据目录，外部能力用 `setProductionOverrides`/`setAgentOverride` 替换；iOS 用 Swift Testing（`@Test`、`#expect`），见 `ios/ShizhenTests/StudioTests.swift`。动效集成测试需要本机引擎，使用固定分镜和真实渲染；通过不代表在线模型或付费音色已验证。目前无 CI，交付前本机跑测试与 lint。

在 `ios/` 执行，替换为本机可用的模拟器名称。真机安装见 [iOS 指南](ios/README.md)。

```sh
xcodegen generate
xcodebuild -project Shizhen.xcodeproj -scheme Shizhen -destination 'platform=iOS Simulator,name=iPhone 17' test
```

## 代码风格

- TypeScript 开启 `strict`，ESM，`moduleResolution: "bundler"`；Node 内置模块用 `node:` 前缀；相对导入，无路径别名。两空格缩进、单引号、分号；组件 PascalCase，函数与变量 camelCase，常量 UPPER_SNAKE。
- 服务端接口统一经 `http/router.ts` 的 `route`/`json`/`fail`，业务错误抛 `HttpError`；ID 用 `newId(kind)`；事件用 `events.ts` 的 `emit`。
- UI 不引状态库，用 `store.tsx` 的 Context；普通 CSS，不引 UI 框架。
- Swift 6 严格并发；两空格缩进；错误实现 `LocalizedError` 并给出中文说明。

## 环境与生成文件

- 依赖：Bun、Node.js 22.12+、FFmpeg/ffprobe、ImageMagick、mlx_whisper；iOS 需 Xcode 与 XcodeGen。
- 环境变量：`SHIZHEN_HOME`（数据目录，默认 `~/Library/Application Support/Shizhen`）、`SHIZHEN_PORT`（默认 4410）、`SHIZHEN_FONT`、`SHIZHEN_WHISPER_MODEL`。
- 已生成且被忽略：`desktop/ui/dist/`、`ios/Shizhen.xcodeproj/`、`ios/Shizhen/Info.plist`、`ios/build/`、`shizhen.sqlite*`、`.cache/`、`.superpowers/`。不要手改或提交；同一数据目录不要被多个进程同时写入。

## 提交与交付

沿用 `feat(desktop): …`、`fix(ios): …`、`docs: …` 等简短祈使式主题，不加 AI 署名。提交说明写清用户路径、改动范围、关联问题、实跑命令及未验证项。交互改动在实际客户端走一遍，展示更新后的界面；渲染改动附可复现样片或关键帧。
