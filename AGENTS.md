# Repository Guidelines

## 先理解产品

先读 [README](README.md)。拍板的主线是「Agent 负责做，人负责拍板」：人定运营计划、在关键处指着某一版某一秒提修改、对比定稿、决定发不发。设计时先写清用户从哪里进来、看到什么、怎样反悔；不要把规划中的能力写成已上线。界面上的名字是「拍板」，代码和数据目录里的 `shizhen` 是沿用的代号，不要改。

## 目录

- `server/`：Rust 后端 `shizhen-server`（8821）。`src/serve/creation/` 是创作（项目、轮次、版本、发布、`runner.rs` 调 Agent），`src/serve/ops/` 是运营（计划、排期、指标、运营助手 `assistant.rs`、MCP 工具 `tools.rs`），`src/config.rs` 读 `~/.config/shizhen/config.toml`。
- `mac/`：Electron（electron-vite + React + Tailwind/shadcn）。`src/main/` 主进程（账号、浏览器分区、MCP 8811、拉起后端），`src/renderer/src/` 界面：`creation/`、`ops/`、`workbench/`。细节见 `mac/README.md`。
- `ios/`：SwiftUI，XcodeGen 工程（改 `ios/project.yml`，`Shizhen.xcodeproj` 是生成的）。`Shizhen/Creation/`、`Shizhen/Ops/`、`Shizhen/PlatformLogin/`。
- `engine/`、`spikes/`、`experiments/`：早期材料，不是运行中的代码。`docs/` 不进 git。

## 构建与验证

```sh
cd server && cargo test
cd mac && bun install && bun run typecheck && bun test
cd mac && bun run dist          # 含 build:native（编译后端并拷进 resources/bin）
cd ios && xcodegen generate && xcodebuild -project Shizhen.xcodeproj -scheme Shizhen -destination 'platform=iOS Simulator,name=iPhone 17' test
```

推送后 GitHub Actions 只在 Linux 上跑后端和 Mac 端测试（`.github/workflows/ci.yml`）；iOS 测试和无签名试打包可以手动触发 `package-check.yml`，正式签名包仍在本机打，交互改动要在真实 App 里走一遍并截图。

## 安全边界

- 后端连的是真实账号：测试和验证里不要调用发布、回复评论、登录等写操作，用假 runner / 假 MCP。
- 运营时钟（`[ops] enabled`）由用户决定开关，不要替用户打开。
- 不提交令牌、Cookie、密钥、配对链接和私人素材。

## 提交

Conventional Commits 风格的中文短句（`feat(mac): …`、`fix(server): …`、`docs: …`），不加任何 AI 署名。
