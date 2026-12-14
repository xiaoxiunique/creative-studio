# 创作 / 运营 统一修复计划（功能 + 样式）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 2026-11-12 review 出来的 创作、运营 两个模块的功能问题和样式问题一次修完：不再发错版本、不再丢重做要求，界面状态说得清楚，两个模块用同一套样式。

**Architecture:** 两个仓库。后端是 amux 的运营逻辑（`opc/hub/src/serve/ops/`，Rust，测试写在文件里），桌面端是 薯薯（`qzapps/apps/shushu-desktop`，Electron + React，纯逻辑放 `rules.ts` / `board.ts`，用 `bun test` 测）。纯逻辑先写测试，界面改动靠截图核对。

**Tech Stack:** Rust（axum、tokio、serde）、TypeScript + React 19、Tailwind v4 + shadcn（base）、react-markdown + remark-gfm（已装）、bun test。

**Spec:** 没有单独的设计文档，依据是本会话里的三份 review：功能（创作）、功能（运营）、样式。问题编号在下面的「问题清单」里，每个任务都标了它关闭哪几条。

## Global Constraints

- 文案一律中文；不给用户看英文、内部编号（`p-20261105-1335`）或原始秒数（`734.1s`）。
- 提交信息：短的祈使句，Conventional Commits 风格（`fix(ops): …`、`feat(creation): …`）。**不加 `Co-Authored-By` 或任何 AI 署名。**
- 只改任务涉及的代码，不顺手重排或格式化无关代码。`opc/hub` 只对改过的文件跑 `rustfmt --edition 2021 --check <files>`。
- 另有会话也在改这两个仓库：只暂存自己的文件和改动块。
- amux 只用 `launchctl kickstart -k gui/$(id -u)/dev.hcg.amux.serve` 重启，而且要等当天最后一条发完（21:45 那条），先确认没有在做的视频、没有在发的帖子。装 amux 用 `cargo install --path hub`。
- 薯薯重装前确认没有在发布；照 `/tmp/shushu-build` 的方式打包（不带代理环境变量），再 `ditto` 到 `/Applications/薯薯桌面版.app`。
- JS 用 `bun` / `bunx`，不换 lockfile。

## 问题清单（编号用于对照）

**功能**
- F1 重做被 amux 重启打断后，条目退回旧版本；自动发布开着时旧版本会被确认发出，重做要求丢失。
- F2 关「自动发布」会把所有已确认条目退回待确认，没有提示。
- F3 创作的「定稿」（`finalVersion`）和运营确认的版本对不上：尼斯湖版本条在第 1 版上打 ✓，运营确认的是第 3 版。
- F4 发布失败不会自动重试，薯薯短暂连不上也一样。
- F5 每次重做都把整份 brief 当成用户的话再贴一遍。
- F6 「⚠ 服务重启了…[重试]」在之后成功了也一直挂着。
- F7 进度文字直接显示 bp 的英文原话，比如 "Waiting for the scheduled check."。
- F8 「今天的方向」在冒号处被截断，下面的依据没显示。
- F9 今天列表按原排期位次编号，出现两个「4.」。
- F10 已出版本、还没发出去的条目，界面上不能重做。
- F11 详情抽屉看不到确认的是哪一版；切到别的标签时抽屉不关。
- F12 卡片上时间重复两次；生成失败的条目进度条显示「待发」。
- F13 「疑似限流」卡片不能点开，也没有任何操作。
- F14 项目列表副标题重复标题。
- F15 抽屉 / 发布卡片的本地编辑状态不会跟着服务端更新。

**样式**
- S1 Markdown 只在「编程」里渲染，创作和运营的回复里显示原始 `**`、反引号和链接。
- S2 `styles.css` 里同一个样式写了两遍（第 254–292 行和第 530 行附近的气泡、卡片、输入框），前一份已经不起作用。
- S3 用户气泡两个模块不一样：创作是浅灰底，运营是品牌蓝。
- S4 写死了 Tailwind 调色板颜色（`emerald` / `amber` / `sky` / `red` / `stone`），深色模式下会坏。
- S5 字号有 12 种，圆角各处不一样；11–11.5px 的浅灰字对比度大约只有 2.6:1。
- S6 运营聊天打开时停在最上面；输入框浮在页面中间，盖住下面的消息。
- S7 「自动发布」开关和「定位」在同一屏出现两次；顶部副标题露出内部编号；本周排期用等宽字体、没有图例、空着的日子什么都不显示；今天列表的封面是灰色占位块；时长显示成原始秒数；播放器下面显示完整时间戳。

## 默认的决定（用户可改，执行前确认）

- D1（对应 F2）：保留「关掉自动发布就退回待确认」的行为，但关之前弹确认框，写明会退回几条；「设置」页去掉重复的开关。
- D2（对应 F4）：只自动重试「还没开始上传就失败」的情况（薯薯没在运行、连不上），每 10 分钟一次，最多 2 次。上传途中失败的仍然手动重试，避免重复发出。
- D3（对应 S3）：两个模块的用户气泡都用浅灰底（`var(--soft)`）黑字。

## Review Focus

- 重做以后、新视频出来之前 amux 重启：旧版本不能被重新标成「待确认」或「已确认」，状态要显示「重做排队中」（Task 2）。
- 运营项目没有 `opsDay.confirmedVersion` 的普通项目：定稿标记仍按 `finalVersion` 显示，不能全部消失（Task 5）。
- 自动重试之前平台其实已经发出去了：只有「没开始上传」的失败会被重试，上传中途的失败不会（Task 3）。
- 第一个 create 回合之后，同一个项目又来了一个确实不同的新 create：只是收起显示，原文要能展开看到（Task 6）。
- 深色模式：本周排期、今天列表、气泡、状态色在深色下都要看得清（Task 9 截图核对）。

---

## Part A · amux 后端（`/Users/not/projects/devs/opensource/xiaoxiunique/opc/hub`）

全部做完后一次安装；只在当天最后一条发完后重启。

### Task 1: 「今天的方向」不再截断（F8）

**Files:**
- Modify: `src/serve/ops/board.rs:11-37`（`direction`）
- Test: 同文件的 `#[cfg(test)] mod tests`（没有就新建）

**Interfaces:**
- Produces: `direction(root, plan)` 返回的 `text`：冒号后面那句加下面的列表，用 `\n` 连起来。

- [ ] **Step 1: 写失败的测试** `direction_keeps_the_list_under_a_line_ending_in_a_colon`：journal 写 `今天的方向：三类每天各 1 条。依据：\n- 国际局势中位 2190\n- 真假之谜收藏率最高\n\n## 别的`，断言 `text == "三类每天各 1 条。依据：\n国际局势中位 2190\n真假之谜收藏率最高"`。再写一条 `direction_on_one_line_stays_one_line`：`今天的方向：只做历史` → `"只做历史"`。
- [ ] **Step 2: 运行** `cargo test direction_` → 第一条失败（只拿到冒号前那句），第二条通过。
- [ ] **Step 3: 改 `direction`**：把收集下面各行的那段抽成闭包。`after` 为空时，结果就是下面那几行。`after` 以 `：` 或 `:` 结尾、且下面有行时，结果是 `after + "\n" + 下面那几行`。其他情况照旧，返回 `after`。
- [ ] **Step 4: 运行** `cargo test direction_` → 两条都通过。
- [ ] **Step 5: 提交** `fix(ops): 今天的方向 keeps the list under a line ending in a colon`

### Task 2: 重做被重启打断时不会退回旧版本（F1）

**Files:**
- Modify: `src/serve/ops/mod.rs`（`Item` 加字段，`Item::planned` 补上）
- Modify: `src/serve/ops/days.rs:368-399`（`settle_stale`）、`:410-498`（`make_video_for`）、`:604-623`（`redo_item`）
- Test: `days.rs` 的 tests

**Interfaces:**
- Produces: `Item.redo_from: Option<String>`（`#[serde(default, skip_serializing_if = "Option::is_none")]`，JSON 里是 `redoFrom`）。它表示「正在重做，要换掉的是这一版」；有新版本进入 Review 时清空。Task 4 的前端会读它。

- [ ] **Step 1: 写失败的测试** `restart_mid_redo_does_not_pass_off_the_old_version`。准备：照 `a_restart_does_not_pass_off_a_short_draft_as_made` 的写法，建一个项目，里面有 `builds/v001`，manifest 是 `{"created":"c","duration":700}`（够长、不是草稿）；条目设成 `Confirmed`，`project` 指向它，`confirmed_version = Some("v001")`。然后调用 `redo_item("qz", id, "补配图")`，把状态改成 `Generating`（模拟重做已经开始），再直接调用 `settle_stale("qz")`。断言：状态是 `Planned`，`confirmed_version` 是 `None`，`redo_from` 是 `Some("v001")`。
- [ ] **Step 2: 运行** `cargo test restart_mid_redo` → 失败，状态变成了 `Review`。
- [ ] **Step 3: 实现。**
  - `redo_item` 里设 `d.redo_from = self.latest_version(d)`，在借用 `st` 之前先算好。
  - `settle_stale` 的判断条件加上 `&& self.latest_version(&d) != d.redo_from`。
  - `make_video_for` 原来「没出新版本」的检查改成：`latest == before_all || (latest.is_some() && latest == day.redo_from)`。
  - 状态写成 `Review` 的两个地方（`settle_stale`、`make_video_for`）同时把 `redo_from` 清掉。
- [ ] **Step 4: 运行** `cargo test restart_mid_redo` 和 `cargo test redo`、`cargo test restart` → 全部通过。
- [ ] **Step 5: 提交** `fix(ops): a redo cut short by a restart goes back to the queue, not to the old version`

### Task 3: 薯薯连不上时自动重试发布（F4，按 D2）

**Files:**
- Modify: `src/serve/ops/mod.rs`（`PlatformPost` 加 `retries`）
- Modify: `src/serve/ops/days.rs:1117-1160`（`post_platform` 的 `up` 失败分支）
- Test: `days.rs` 的 tests

**Interfaces:**
- Produces: `PlatformPost.retries: u32`（`#[serde(default)]`）。

- [ ] **Step 1: 写失败的测试** `shushu_down_retries_twice_then_fails`。准备一条已确认、到点的条目，测试环境里没有配置薯薯（`mgr().shushu()` 返回 `Err`）。
  - 第一次在 `T` 时刻调用 `post_due`：断言这个平台是 `Planned`、`retries == 1`、`due == T+10 分钟`，条目没有变成 `Failed`。
  - 在 `T+10` 和 `T+20` 再各跑一次：断言第三次以后平台是 `Failed`，错误信息里有「薯薯」。
- [ ] **Step 2: 运行** `cargo test shushu_down_retries` → 失败，第一次就变成了 `Failed`。
- [ ] **Step 3: 实现。** 只改 `up` 是 `Err` 的那个分支：`retries < 2` 时把平台写回 `Planned`，`due` 往后推 10 分钟（格式和 `TIME` 一致），`retries += 1`，`error` 记下原因，然后 return，不调 `fail`。其他失败分支不动。
- [ ] **Step 4: 运行** `cargo test shushu_down_retries`，再跑一遍 `cargo test ops` → 全部通过。
- [ ] **Step 5: 提交** `feat(ops): retry a post twice, 10 min apart, when 薯薯 was not reachable before upload`

### Task A-ship: 装好、等时间重启

- [ ] `cargo check --all-targets && cargo test` → 全部通过。
- [ ] `rustfmt --edition 2021 --check src/serve/ops/board.rs src/serve/ops/days.rs src/serve/ops/mod.rs`。
- [ ] `cargo install --path .`；当天最后一条发完后，确认 `GET /api/creation/projects` 里没有 `run`、没有 `posting` 的条目，再 `launchctl kickstart -k gui/$(id -u)/dev.hcg.amux.serve`。然后 `curl --noproxy '*' 127.0.0.1:8787/api/ops/plans/quanzhanshuo`，看「今天的方向」那段是否完整。

---

## Part B · 桌面端功能（`/Users/not/projects/devs/opensource/qzapps/apps/shushu-desktop`）

### Task 4: 运营看板的纯逻辑（F9、F10、F12、F11、F1 的显示）

**Files:**
- Modify: `src/renderer/src/ops/board.ts`、`src/renderer/src/ops/types.ts`（`OpsItem.redoFrom: string | null`，解析 `o.redoFrom`）、`src/renderer/src/ops/client.ts`（`redo(name, id, why = "")` 把 `why` 带上）
- Test: `test/ops-board.test.ts`

**Interfaces:**
- Produces（`board.ts`）：
  - `stepIndex`：`failed` 并且 `posts` 为空时返回 2。
  - `statusLabel`：`confirmed` 返回 `"已确认"`；`planned` 且有 `redoFrom` 时返回 `"重做排队中"`。
  - `canRedo(item: OpsItem): boolean`：状态是 `failed` / `review` / `confirmed`，并且所有平台都还是 `planned`（和后端 `redo_item` 的条件一致）。
  - `versionLine(item: OpsItem): string`：
    - 已确认、且确认的就是最新版：`"确认的是第 3 版"`。
    - 已确认、但不是最新版：`"确认的是第 1 版（最新是第 3 版）"`。
    - 没确认、有最新版：`"最新是第 3 版"`。
    - 都没有：`""`。
    - 版本号用 `creation/rules.ts` 的 `versionTitle`。

- [ ] **Step 1: 写失败的测试**，每个导出函数一条，用上面的确切字符串；再加一条 `stepIndex` 对生成失败条目返回 2。
- [ ] **Step 2: 运行** `bun test test/ops-board.test.ts` → 新测试失败。
- [ ] **Step 3: 按上面的接口实现。**
- [ ] **Step 4: 运行** `bun test test/ops-board.test.ts` → 通过。
- [ ] **Step 5: 提交** `fix(ops): board labels — 已确认, 重做排队中, version line, redo for unposted items`

### Task 5: 创作的定稿状态和运营一致（F3）

**Files:**
- Modify: `src/renderer/src/creation/rules.ts`（新函数）、`Stage.tsx:136`、`CreationMode.tsx:113,166-168`
- Test: `test/creation-rules.test.ts`

**Interfaces:**
- Produces: `finalState(project: { finalVersion: string | null }, versions: CreationVersion[], opsDay: OpsDayRef | null): { version: string | null; stale: boolean }`。
  - 有 `opsDay`、且 `opsDay.confirmedVersion` 是字符串时，`version` 取它；否则取 `versions` 里 `final` 为真的那一版，再没有就取 `project.finalVersion`。
  - `stale` 表示 `version` 不是 `versions[0]`（最新的一版）。

- [ ] **Step 1: 写失败的测试**：
  - `opsDay.confirmedVersion = "v003"`、`finalVersion = "v001"`、最新 `v003` → `{version: "v003", stale: false}`。
  - 没有 `opsDay`、`finalVersion = "v001"`、最新 `v003` → `{version: "v001", stale: true}`。
  - 都没有 → `{version: null, stale: false}`。
- [ ] **Step 2: 运行** `bun test test/creation-rules.test.ts` → 失败。
- [ ] **Step 3: 实现，并接到界面上。**
  - 版本条只在 `finalState().version` 那一版上打 ✓。
  - 顶部：当前看的就是定稿版时，显示徽章「已定稿」。
  - `stale` 时显示徽章「第 N 版已定稿 · 有更新」，按钮写「定这一版（第 M 版）」。
  - 其他情况的按钮写「满意（第 M 版）」。
- [ ] **Step 4: 运行** `bun test` 和 `bun run typecheck` → 通过。
- [ ] **Step 5: 提交** `fix(creation): one 定稿 — follows the ops-confirmed version; an older 定稿 says a newer one exists`

### Task 6: 创作对话变干净（F5、F6、F7、F14）

**Files:**
- Modify: `src/renderer/src/creation/rules.ts`（`chatRows`、新函数）、`Chat.tsx`（收起的 brief 可以展开）、`Cards.tsx:108`、`Publish.tsx:189`、`Stage.tsx:84`、`ProjectList.tsx:66`
- Test: `test/creation-rules.test.ts`

**Interfaces:**
- Produces:
  - `chatRows` 的行为改动：
    - 同一项目第二个起、`kind === "create"` 的回合，它的 `mine` 行带上 `collapsed: true`；`ChatRow` 的 `mine` 分支加可选字段 `collapsed?: boolean`。
    - `failed` / `interrupted` 的回合，如果后面有 `done` 或 `replied` 的回合，就不再出它的结果行。
  - `stageText(stage: string | null | undefined, fallback: string): string`：有中文字符时返回 `stage`，否则返回 `fallback`。中文判断用 `/[一-鿿]/`。
  - `previewAfterTitle(title: string, preview: string): string`：
    - `preview` 以 `title` 开头时，去掉这段前缀和后面的标点、空白。
    - 去完是空的，返回 `""`，调用方就回落到显示版本信息。

- [ ] **Step 1: 写失败的测试**，每个行为一条：
  - 三个 create 回合，后两个的 `collapsed` 为真。
  - 先 interrupted、后 done → 没有 interrupted 那行。
  - 只有 interrupted → 那行还在。
  - `stageText("Waiting for the scheduled check.", "正在处理")` → `"正在处理"`；`stageText("写片段 3/9", "x")` → `"写片段 3/9"`。
  - `previewAfterTitle("尼斯湖水怪：1934 年", "尼斯湖水怪：1934 年『外科医生照片』…")` → `"『外科医生照片』…"`。
- [ ] **Step 2: 运行** → 失败。
- [ ] **Step 3: 实现，并接到界面上。**
  - `collapsed` 的气泡只显示第一行，后面加「· 同一份说明，重新开始做」和一个「展开」按钮。
  - 三处 `run.stage ?? …` / `p.stage ?? …` 改用 `stageText`。
  - `ProjectList` 的 `subtitle` 用 `previewAfterTitle(p.title, …)`。
- [ ] **Step 4: 运行** `bun test`、`bun run typecheck` → 通过。
- [ ] **Step 5: 提交** `fix(creation): chat — repeated briefs fold, settled failures go, no English stage text, list subtitle skips the title`

### Task 7: 运营界面接线（F2、F10、F11、F13、F15、S6、S7 的一部分）

**Files:**
- Modify: `src/renderer/src/ops/OpsMode.tsx`、`ItemDrawer.tsx`、`TopicSettings.tsx`、`OpsChat.tsx`、`creation/Publish.tsx:94-99`
- 依赖：Task 4 的 `canRedo`、`versionLine`、`client.redo(name, id, why)`

- [ ] **Step 1: `OpsMode.tsx`**
  - 换标签（`setView`）时同时 `setOpen(null)`。
  - 今天列表的编号改成在当天列表里的位置（`k + 1`）。
  - 「疑似限流」每一行做成按钮，点了 `onOpen(l.itemId)`；如果这条在这个平台有 `posts[p].url`，旁边加「在平台打开 ↗」。
  - 顶部副标题去掉模板编号和音色，改成「每天 N 条 · 抖音、视频号」。
  - 当前标签是「设置」时，侧边栏不显示「定位」那一块。
- [ ] **Step 2: 关「自动发布」前确认**（按 D1）：在侧边栏的开关上，关的时候先弹 `AlertDialog`。标题「关掉自动发布？」，正文「已确认的 N 条会退回待确认，要你再点一次确认才会发。」，按钮「关掉」/「取消」。N 是当前 `confirmed` 条目数，为 0 时不弹框。`TopicSettings.tsx` 里那个重复的开关删掉。
- [ ] **Step 3: `ItemDrawer.tsx`**
  - 标题下面加一行 `versionLine(item)`。
  - `canRedo(item)` 时显示一个「重做的原因」输入框和「重做视频」按钮，调 `client.redo(topic.name, item.id, why)`。
  - `useEffect` 的依赖里加上 `JSON.stringify(item.copy)`（F15）。
- [ ] **Step 4: `Publish.tsx:94-99`**：`useEffect` 的依赖里加上 `p.title`、`p.desc`、`JSON.stringify(p.tags)`（F15）。
- [ ] **Step 5: `OpsChat.tsx`（S6）**
  - 外层改成上下结构：上面是 `flex-1 overflow-y-auto` 的消息区，下面是固定在底部的输入区，不再用 `sticky`。
  - 消息条数或 `busy` 变化时滚到底。
  - 运营的回复用 Task 8 的 `Md` 渲染。
  - 回车发送，Shift+回车换行（和创作一致），输入框下面写提示「Enter 发送，Shift+Enter 换行」。
- [ ] **Step 6: 验证**：`bun run typecheck`、`bun test` 通过。打包装到 App，逐项点一遍：
  - 换标签时抽屉会关；关自动发布会弹框（只点「取消」，不真的关）。
  - 抽屉里有版本那一行；限流条目能点开。
  - 和运营聊打开时停在最新一条，输入框在最底下。
- [ ] **Step 7: 提交** `fix(ops): drawer shows the version and closes on tab switch; confirm before auto-publish off; chat pinned to the latest`

### Task 8: 共用的 Markdown 渲染（S1）

**Files:**
- Create: `src/renderer/src/components/Md.tsx`
- Modify: `src/renderer/src/coding/ChatView.tsx:182`（改用它）、`creation/Cards.tsx`（`AgentBubble`）、`ops/OpsChat.tsx`（Task 7 已经接上）

**Interfaces:**
- Produces: `export function Md({ text, className }: { text: string; className?: string }): JSX.Element`，内部是 `<div className={cn("md", className)}><Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown></div>`；链接用 `target="_blank"`，交给 Electron 用外部浏览器打开（照 ChatView 现在的做法）。

- [ ] **Step 1: 建 `Md.tsx`，把 ChatView 改成用它。** 编程对话的显示不能变：改完截一张编程对话的图，和改之前对比。
- [ ] **Step 2: `AgentBubble` 改用 `Md`。** 确认 `.md` 的样式在 `.cr-bubble` 里也合适：段落间距、列表缩进、行内代码。
- [ ] **Step 3: 验证**：`bun run typecheck`。打开英国脱欧项目，「**要你确认的地方**」要显示成加粗，不再看到星号。
- [ ] **Step 4: 提交** `feat: one Markdown renderer for coding, creation and ops chats`

---

## Part C · 样式统一（桌面端）

### Task 9: 一套样式规范，两个模块都照着改（S2、S3、S4、S5、S7）

**Files:**
- Modify: `src/renderer/src/styles.css`、`src/renderer/src/index.css`、`ops/OpsMode.tsx`、`ops/WeekCalendar.tsx`、`ops/OpsChat.tsx`、`creation/Stage.tsx:111`、`creation/rules.ts`（`seconds`）
- Test: `test/creation-rules.test.ts`（`seconds` 的新格式）

**规范（确切数值）：**
- 字号：`--text-xs: 11px`（只给角标）、`--text-sm: 12px`、`--text-base: 13px`、`--text-md: 14px`、`--text-lg: 15px`，大标题 20px。正文和说明不小于 12px。
- 圆角：`--r-sm: 6px`（缩略图）、`--r-md: 8px`（小块）、`--r-lg: 12px`（卡片）、`--r-xl: 18px`（输入框）。
- 状态底色：`--fill-ok` / `--fill-warn` / `--fill-bad` / `--fill-info` = `color-mix(in srgb, var(--ok|--warn|--bad|--brand) 12%, transparent)`，边框用同一种颜色的 30%。
- 浅色模式 `--fg-muted` 改成 `rgba(60, 60, 67, 0.72)`，深色改成 `rgba(235, 235, 245, 0.7)`；改完用对比度检查核对 ≥ 4.5:1。
- 卡片统一：`border: 0.5px solid var(--line)`、圆角 `var(--r-lg)`、底色 `var(--panel)`。
- 把 `--soft`、`--edge`、`--fill`、`--fill-strong`、`--faint` 注册进 `index.css` 的 `@theme inline`，让 Tailwind 也能用（`bg-soft` 之类）。

- [ ] **Step 1: 时长格式。** 先写测试：`seconds(734.1) === "12:14"`、`seconds(59.6) === "1:00"`、`seconds(3725) === "1:02:05"`、`seconds(0) === ""`。运行，确认失败；再改 `seconds()`，按四舍五入到整秒，输出 `m:ss`，满一小时输出 `h:mm:ss`；改到 `bun test` 全部通过（旧断言里的 `"895.0s"` 之类一起改掉）。`Stage.tsx:111` 去掉 `current.created`。
- [ ] **Step 2: 删掉 `styles.css` 里作废的那一份。** 气泡、卡片、输入框在第 254–292 行附近的定义删掉，只留第 530 行附近那份生效的，把要保留的属性合进去。改完对比创作页截图，应该完全一样。
- [ ] **Step 3: 规范变量加进 `index.css`**，`cr-*` 里的字号、圆角改用这些变量；11.5px、12.5px、13.5px 这种取值收到最近的一档。
- [ ] **Step 4: 运营的颜色改用变量（S4）。**
  - `WeekCalendar` 的 `TONE` 改成 `--fill-*` 加对应边框。
  - 进度条的 `bg-emerald-500` 改成 `bg-success`，`text-amber-600` 改成警告色变量。
  - 运营的用户气泡改成和创作一样：`bg-soft`、正文色（按 D3）。
- [ ] **Step 5: 本周排期（S7）。**
  - 时间不再用等宽字体，卡片里只出现一次时间。
  - 顶部加一行图例：已发 / 已确认 / 等你确认 / 没发成。
  - 空着的日子显示一个虚线框「还没排」。
- [ ] **Step 6: 今天列表的封面（S7）。** 条目有 `project` 时，用 `creation/client.ts` 的 `project(name)` 拿到 `versionList[0]`，再用 `versionCover` 和 `mediaUrl(cfg, name, path)` 显示真封面；每个项目只请求一次，结果存在组件状态里。没有项目时保留占位块，改成 `var(--soft)` 底加正文色的字。
- [ ] **Step 7: 验证。**
  - `bun run typecheck`、`bun test` 通过。
  - 打包装到 App，浅色、深色各截一套图：创作（对话、舞台、版本条），运营（今天、本周排期、和运营聊、设置、抽屉）。
  - 逐张对照 S2–S7，确认深色模式下排期卡片、气泡、状态色都看得清。
- [ ] **Step 8: 提交** `style: one scale for creation and ops — tokens, status fills, dark-safe colors, durations as 12:14`

---

## 执行顺序和上线

1. Task 4 → 5 → 6 → 8 → 7 → 9：桌面端，随时可以装，避开整点发布前后各 10 分钟。
2. Task 1 → 2 → 3：后端，写完先不重启；当天最后一条发完后，照 Task A-ship 安装、重启。
3. 全部做完，派一个新的 reviewer 看两个仓库的改动（`git diff <起点>..HEAD`），重点看上面的 Review Focus。
