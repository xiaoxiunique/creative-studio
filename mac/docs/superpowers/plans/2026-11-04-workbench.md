# 薯薯桌面版：账号 + 创作 + 编程 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 薯薯桌面版左边加一列模式栏（账号 / 创作 / 编程），创作和编程两个模式作为 amux 的客户端，和手机 App 看同一份数据。

**Architecture:** 渲染进程按模式分目录（`workbench/`、`creation/`、`coding/`），现在的界面原样成为「账号」模式。amux 的 HTTP 请求和文件上传走主进程（`src/main/amux.ts`，IPC `amux:*`），WebSocket 和媒体地址由渲染进程直连。不依赖界面的规则（时间线、格式化、平台规则、会话分组、终端消息）写成纯函数，照搬手机 App 的规则并用 `bun test` 覆盖。

**Tech Stack:** Electron 45 + electron-vite、React 19、TypeScript、bun test、xterm.js（`@xterm/xterm` + `@xterm/addon-fit`）。

**Spec:** `docs/superpowers/specs/2026-11-04-workbench-design.md`

## Global Constraints

- 工作目录：`qzapps/apps/shushu-desktop/.worktrees/workbench`，分支 `feat/workbench`；不碰主工作树里别人未提交的改动。
- 包管理用 bun（`bun add`），不换 lockfile。
- 服务端（amux，`opc/hub`）这一版不改；只用 spec「用到的 amux 接口」表里的接口。
- 账号模式的行为一点不变：现有 `MainWindow` 的内容和 IPC 不改语义。
- 界面风格用 `src/renderer/src/styles.css` 的变量，浅色 / 深色跟随系统。
- 每个任务结束：`bun run typecheck` 和 `bun test` 都通过。
- 提交信息照仓库习惯：`feat: 中文说明` / `fix: …` / `test: …`，不加任何 AI 署名行。
- 手机 App 是规则的出处，路径前缀 `APP=~/projects/devs/opensource/xiaoxiunique/opc/app/apps/apple/iOS`；amux 字段以 `HUB=~/projects/devs/opensource/xiaoxiunique/opc/hub/src/serve` 为准。

## Review Focus

1. **中文输入法回车**：拼音组字时按回车是选词，不能把消息发出去（创作输入框、编程发送框都是）——Task 5 / Task 9 各有测试。
2. **amux 没开 / 中途断开**：启动时 amux 没在跑、或 `launchctl kickstart` 重启，各模式显示「连不上 amux」和重试，WebSocket 自动重连，账号模式不受影响——Task 3、Task 8 测重连退避。
3. **大视频上传**：拖一个几百 MB 的视频进来，主进程流式上传、界面显示进度、不把文件读进内存——Task 1 测流式（按块计数）。
4. **会话没了**：正看着的终端，对应会话被关掉 / 睡着，终端显示「会话已结束」而不是卡住，列表也跟着变——Task 9 测 `exit` / `error` 消息的处理。
5. **粘贴多行**：往发送框粘贴多行文字整段发出（不按行拆成多次回车）；往终端粘贴走 xterm 的 bracketed paste——Task 9 测发送体。

---

### Task 1: 主进程的 amux 桥（设置、HTTP 转发、上传）和 CSP

**Files:**
- Create: `src/main/amux.ts`
- Modify: `src/shared/types.ts`（`Settings` 加字段）、`src/main/settings.ts`（默认值）、`src/main/index.ts`（注册 IPC）、`src/preload/index.ts`（暴露 `pathForFile`）、`src/renderer/index.html`（CSP）
- Test: `test/amux.test.ts`

**Interfaces:**
- Produces（shared）：`Settings` 新增 `amuxUrl: string`（默认 `"http://127.0.0.1:8787"`）、`amuxToken: string`（默认 `""`）。
- Produces（main，纯函数，导出供测试）：
  - `amuxHttpUrl(base: string, path: string, token: string): string`——`path` 以 `/` 开头；base 末尾的 `/` 去掉；token 非空时加 `?token=`（已有 query 用 `&`）。
  - `amuxWsUrl(base: string, path: string, query: Record<string, string>, token: string): string`——`http→ws`、`https→wss`。
  - `contentTypeFor(file: string): string`——按扩展名：mp4 `video/mp4`、mov `video/quicktime`、m4v `video/x-m4v`、png `image/png`、jpg/jpeg `image/jpeg`、heic `image/heic`、gif `image/gif`、webp `image/webp`，其他 `application/octet-stream`。
- Produces（IPC，渲染进程用 `invoke`）：
  - `amux:config` → `{ httpBase: string; wsBase: string; token: string }`
  - `amux:request(method: string, path: string, body?: unknown)` → `{ ok: boolean; status: number; data: unknown; error?: string }`（网络错误时 `status: 0`、`error` 是一句人话，不抛异常）
  - `amux:upload(id: string, localPath: string)` → `{ ok: boolean; path?: string; error?: string }`；上传中向发起窗口推 `amux:uploadProgress`，载荷 `{ id: string; sent: number; total: number }`
- Produces（preload）：`window.shushu.pathForFile(file: File): string`（Electron `webUtils.getPathForFile`）。

- [ ] **Step 1: 写测试 `test/amux.test.ts`**

```ts
import { describe, expect, test } from "bun:test";
import { amuxHttpUrl, amuxWsUrl, contentTypeFor, countingStream } from "../src/main/amux";

describe("amux 地址", () => {
  test("拼 HTTP 地址，带令牌", () => {
    expect(amuxHttpUrl("http://127.0.0.1:8787/", "/api/creation/projects", "")).toBe("http://127.0.0.1:8787/api/creation/projects");
    expect(amuxHttpUrl("http://127.0.0.1:8787", "/api/key?paneId=%251", "t")).toBe("http://127.0.0.1:8787/api/key?paneId=%251&token=t");
  });
  test("WebSocket 地址换协议", () => {
    expect(amuxWsUrl("http://127.0.0.1:8787", "/terminal/ws", { paneId: "%7", cols: "80" }, ""))
      .toBe("ws://127.0.0.1:8787/terminal/ws?paneId=%257&cols=80");
    expect(amuxWsUrl("https://mac.ts.net", "/ws", {}, "t")).toBe("wss://mac.ts.net/ws?token=t");
  });
  test("按扩展名定 Content-Type", () => {
    expect(contentTypeFor("/a/b.MP4")).toBe("video/mp4");
    expect(contentTypeFor("x.heic")).toBe("image/heic");
    expect(contentTypeFor("x.bin")).toBe("application/octet-stream");
  });
  test("上传按块计数，不整个读进内存", async () => {
    const seen: number[] = [];
    const chunks = [new Uint8Array(3), new Uint8Array(5)];
    const out = countingStream((async function* () { yield* chunks; })(), (sent) => seen.push(sent));
    for await (const _ of out) { /* drain */ }
    expect(seen).toEqual([3, 8]);
  });
});
```

`countingStream(source: AsyncIterable<Uint8Array>, onSent: (sent: number) => void): AsyncIterable<Uint8Array>` 也从 `amux.ts` 导出：原样转发每块，每块之后回调累计字节数。

- [ ] **Step 2: 跑测试，确认失败**

Run: `bun test test/amux.test.ts`
Expected: FAIL，找不到 `../src/main/amux`

- [ ] **Step 3: 实现 `src/main/amux.ts`，接 IPC、设置、preload、CSP**

HTTP 用 Node 的全局 `fetch`，请求头带 `Authorization: Bearer <token>`（有令牌时）、`content-type: application/json`（有 body 时）；响应先按 JSON 解析，失败就把文本放进 `data`；非 2xx 时 `error` 取响应里的 `error` 字段。上传：`fs.createReadStream` → `countingStream` → `Readable.toWeb` 作为 `fetch` 的 body（`duplex: "half"`），`content-type` 用 `contentTypeFor`，进度经 `event.sender.send("amux:uploadProgress", …)` 推回发起窗口（所以 `amux:upload` 用 `ipcMain.handle` 时要拿到 `event`，不能走 `index.ts` 里丢掉 event 的 `handle` 包装）。设置读 `loadSettings()`，改动走现有 `settings:update`。CSP 改成：`default-src 'self'; img-src * data: blob:; media-src * blob:; connect-src 'self' ws: wss: http: https:; style-src 'self' 'unsafe-inline'; script-src 'self'`。

- [ ] **Step 4: 跑测试，确认通过**

Run: `bun test test/amux.test.ts && bun run typecheck`
Expected: 4 pass；typecheck 无输出

- [ ] **Step 5: 提交**

```bash
git add src/main/amux.ts src/shared/types.ts src/main/settings.ts src/main/index.ts src/preload/index.ts src/renderer/index.html test/amux.test.ts
git commit -m "feat: 主进程转发 amux 请求和上传文件（创作 / 编程模式的基础）"
```

---

### Task 2: 模式栏，现有界面成为「账号」

**Files:**
- Create: `src/renderer/src/workbench/Workbench.tsx`、`src/renderer/src/workbench/modes.ts`
- Modify: `src/renderer/src/main.tsx`（主窗口渲染 `Workbench`）、`src/renderer/src/styles.css`
- Test: `test/workbench.test.ts`

**Interfaces:**
- Produces：`type Mode = "accounts" | "creation" | "coding"`；`MODES: { id: Mode; label: string; key: "1" | "2" | "3" }[]`（顺序 账号 / 创作 / 编程）；`modeForShortcut(e: { metaKey: boolean; ctrlKey: boolean; key: string }): Mode | null`（只认 ⌘，不认 Ctrl）；`loadMode(): Mode` / `saveMode(m: Mode)`（`localStorage` 键 `workbench.mode`，读到非法值回落 `"accounts"`）。
- Produces：`<Workbench state route navigate creation={ReactNode} coding={ReactNode} badges={{ creation: number; coding: number }}>`——账号模式渲染原来的 `MainWindow`；Task 5 / Task 9 往里填创作、编程。

- [ ] **Step 1: 写测试**

```ts
test("⌘1/2/3 切模式，Ctrl 和别的键不算", () => {
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "2" })).toBe("creation");
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "3" })).toBe("coding");
  expect(modeForShortcut({ metaKey: false, ctrlKey: true, key: "1" })).toBeNull();
  expect(modeForShortcut({ metaKey: true, ctrlKey: false, key: "4" })).toBeNull();
});
test("记住的模式不认识就回到账号", () => {
  localStorage.setItem("workbench.mode", "ops");
  expect(loadMode()).toBe("accounts");
});
```

（bun 测试里没有 `localStorage` 时，在测试文件顶部给 `globalThis.localStorage` 装一个 Map 实现。）

- [ ] **Step 2: 跑测试，确认失败** — Run: `bun test test/workbench.test.ts`，Expected: FAIL（模块不存在）
- [ ] **Step 3: 实现**：模式栏 64px 宽、在窗口最左（交通灯下方留 38px，和 `.sidebar` 一样可拖动窗口）；切换时其他模式**保持挂载**（`display:none`），这样终端和创作的 WebSocket 不因切换断开；徽标数从 `badges` 来，0 不显示。
- [ ] **Step 4: 跑测试和类型检查** — Expected: 通过；`bun run dev` 打开后账号模式和原来一样（手动看一眼侧栏、总览、MCP 页）。
- [ ] **Step 5: 提交** — `git commit -m "feat: 左侧模式栏（账号 / 创作 / 编程，⌘1–3），原界面成为账号模式"`

---

### Task 3: 创作的数据层（类型、客户端、事件、状态）

**Files:**
- Create: `src/renderer/src/creation/types.ts`、`client.ts`、`reducer.ts`、`useCreation.ts`、`src/renderer/src/amuxSocket.ts`
- Test: `test/creation-reducer.test.ts`、`test/amux-socket.test.ts`

**Interfaces:**
- Consumes：Task 1 的 `amux:request`、`amux:config`、`amux:upload`。
- Produces（types，字段名照 amux JSON / `$APP/Creation/Models/CreationModels.swift`）：`CreationProject`、`CreationRun`（`status`: `starting|acking|working|done|replied|interrupting|superseded|failed|interrupted`）、`CreationVersion`、`CreationProjectDetail`（`project` 字段平铺在顶层，另有 `brief`、`versionList`、`publications`、`opsDay`）、`CreationPublication`（`status`: `drafting|drafted|publishing|published|failed|unknown|draftfailed`）、`PublicationEntry`、`PublishAccount`（`platform` 缺省 `"xiaohongshu"`）、`CreationStyle`、`CreationVoice`、`CreationEvent`（`hello|run|ack|publication`）。
- Produces（client，全部经 `amux:request`，失败抛 `AmuxError { status, message }`）：`projects()`、`project(name)`、`messages(name)`（取响应的 `runs`）、`send(name, text, quotes)`→`{ runId, interrupted? }`、`create(request, quotes, spec)`→`{ name, runId }`、`retry(name, runId)`、`setFinal(name, v)`、`styles()`、`voices()`、`publishAccounts()`、`startDraft(name, v, account, request)`、`publicationAction(name, id, action, body)`、`remove(name)`；`mediaUrl(cfg, name, path)` 和 `uploadUrl(cfg, file)`（同步，用 `amux:config` 的结果，token 放 query，路径每段 `encodeURIComponent`）。
- Produces（reducer，照 `$APP/Creation/Services/CreationReducer.swift`）：`applyEvent(state, event): CreationState`、`sortedProjects(projects)`（有进行中的一轮排前，其次 `updatedAt` 新的在前）、`replaceRuns(state, name, fetched)`（保留已流式收到的 `ack`）。
- Produces（socket）：`connectSocket(url: () => Promise<string>, onMessage, onStatus): () => void`——断开后按 1s、2s、4s…最多 30s 退避重连，连上后退避归零；`nextDelay(attempt: number): number` 导出测试。
- Produces（hook）：`useCreation()` → `{ connection: "connecting"|"live"|"offline"; projects; runs(name); detail(name); refresh(); load(name); send…; publish… }`；`run` 事件结束（非 active、非 superseded）时刷新项目列表（同手机）。

- [ ] **Step 1: 写测试**——把 `$APP/../iOSTests/CreationReducerTests.swift` 和 `CreationDecodingTests.swift` 的用例照搬成 TS（解码用例改成对类型守卫 / 缺省值的断言），至少包括：

```ts
test("hello 之后有进行中一轮的项目排最前，其余按 updatedAt", () => {
  const s = applyEvent(empty, { type: "hello", projects: [p("a", "2026-11-04T01:00:00Z"), p("b", "2026-11-04T03:00:00Z"), p("c", "2026-11-04T02:00:00Z", working)] });
  expect(s.projects.map((x) => x.name)).toEqual(["c", "b", "a"]);
});
test("ack 只追加到 starting/acking 的那一轮", () => { /* acking 累加 delta；done 的不变 */ });
test("重连退避 1,2,4…封顶 30 秒", () => {
  expect([0, 1, 2, 5, 9].map(nextDelay)).toEqual([1000, 2000, 4000, 30000, 30000]);
});
```

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 实现**（hook 在 `connection` 为 `offline` 时由视图显示「连不上 amux（地址）」+「重试」，重试即立刻重连并 `refresh()`）
- [ ] **Step 4: 跑测试和类型检查，确认通过**
- [ ] **Step 5: 提交** — `git commit -m "feat: 创作模式的数据层（amux 接口、实时事件、断线重连）"`

---

### Task 4: 创作的规则（时间线、格式化、平台、发布意图、附件）

**Files:**
- Create: `src/renderer/src/creation/rules.ts`
- Test: `test/creation-rules.test.ts`

**Interfaces:**
- Consumes：Task 3 的类型。
- Produces（逐个照搬，出处在括号里）：
  - `chatRows(runs, publications): ChatRow[]`、`builtElsewhere(versions, runs, timeZone?)`、`mergedRuns(runs, built)`、`latestResultId(runs)`、`visibleRuns(runs, limit)`，`PAGE_SIZE = 50`（`$APP/Creation/Views/Chat/ChatLayout.swift`）。`ChatRow` 的 `id` 格式与 Swift 一致（`mine-` / `ack-` / `card-` / `superseded-` / `pub-request-` / `pub-old-` / `pub-live-`）。
  - `versionTitle`、`seconds`、`deltaText`、`etaText`、`took`、`relativeTime`（`$APP/Creation/Models/CreationFormat.swift`）。
  - `PLATFORMS = ["xiaohongshu", "channels", "douyin"]`、`platformLabel`、`platformBadge`、`titleName`、`titleRange`（小红书 1…20、视频号 6…16、抖音 1…30）、`audience(p)`、`platformColor`（`CreationModels.swift` + `$APP/Creation/Views/Publish/PublishCards.swift`）。
  - `publishIntent(text): string | null`（「发 / 发布 / 投」+ 可选「到 / 去 / 个」+ 平台名）。
  - `splitAttachments(text): { text; files: { name; kind: "image" | "video" }[] }`（`CreationComposer.swift` 的 `SentAttachments.split`）、`composeMessage(text, paths): string`（去空白后与路径按 `\n` 连接，空的去掉）。
- [ ] **Step 1: 写测试**——把 Swift 测试逐条翻成 TS：`$APP/../iOSTests/CreationChatTests.swift`（行顺序、只给最新结果操作、分页、电脑上做的版本、耗时、ETA）、`CreationFormatTests.swift`、`PublishInChatTests.swift`（发布意图、平台规则、谁看得见）、`CreationAttachmentTests.swift`（附件拆分）。值一字不改（例如 `took("2026-11-04T06:30:08.001Z", "2026-11-04T06:30:55.195Z") === "耗时 47 秒"`、`publishIntent("学学抖音的剪法") === null`）。
- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 跑测试和类型检查，确认通过**
- [ ] **Step 5: 提交** — `git commit -m "feat: 创作模式的时间线和发布规则（照手机 App）"`

---

### Task 5: 创作界面（项目列表、对话、详情、输入框和素材）

**Files:**
- Create: `src/renderer/src/creation/CreationMode.tsx`、`ProjectList.tsx`、`Chat.tsx`、`Cards.tsx`（进度卡、结果卡、失败卡）、`Details.tsx`、`Composer.tsx`、`src/renderer/src/creation/composing.ts`
- Modify: `src/renderer/src/workbench/Workbench.tsx`（填入创作模式和徽标）、`styles.css`
- Test: `test/creation-composer.test.ts`

**Interfaces:**
- Consumes：Task 3 的 `useCreation`、Task 4 的规则、Task 1 的 `amux:upload` / `pathForFile`。
- Produces（纯函数，测试用）：`shouldSend(e: { key: string; shiftKey: boolean; isComposing: boolean; keyCode: number }): boolean`——回车且不按 Shift、不在组字（`isComposing` 为假且 `keyCode !== 229`）才发。`attachmentKind(file: string): "image" | "video" | null`（不认识的类型不收）。
- 行为：三栏（项目 260px / 对话自适应 / 详情 320px，窗口窄于 1100px 时详情栏收起成按钮）；对话用 `chatRows`，进度卡有阶段、进度条、ETA（`etaText`），结果卡放视频（只有最新结果自动播放，其余显示首帧）；详情栏的大播放器暂停时 ← / → 逐帧（按版本帧率，取不到按 30fps）、改动清单、「继续改 / 满意」；失败卡有「重试」；超过 50 轮显示「查看更早的消息」；拖文件到对话区或点「素材」选文件，每个附件显示缩略图和进度，没传完不能发；发出的消息里的附件按 `splitAttachments` 显示成缩略图；Enter 发送、Shift+Enter 换行。
- [ ] **Step 1: 写测试**

```ts
test("组字时回车不发，Shift+回车换行", () => {
  expect(shouldSend({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 13 })).toBe(true);
  expect(shouldSend({ key: "Enter", shiftKey: false, isComposing: true, keyCode: 13 })).toBe(false);
  expect(shouldSend({ key: "Enter", shiftKey: false, isComposing: false, keyCode: 229 })).toBe(false);
  expect(shouldSend({ key: "Enter", shiftKey: true, isComposing: false, keyCode: 13 })).toBe(false);
});
test("只收图片和视频", () => {
  expect(attachmentKind("/x/a.MOV")).toBe("video");
  expect(attachmentKind("/x/a.heic")).toBe("image");
  expect(attachmentKind("/x/a.pdf")).toBeNull();
});
```

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 跑测试和类型检查；`bun run dev` 接真的 amux 手动看**：项目列表和手机一致；点开一个有多版的项目，时间线和手机一致；拖一张图片发一句话，消息里显示缩略图，AI 开始改（进度卡出现）。
- [ ] **Step 5: 提交** — `git commit -m "feat: 创作模式界面（项目、对话、版本详情、拖素材发消息）"`

---

### Task 6: 发布（选账号、改草稿、确认、进度、结果）

**Files:**
- Create: `src/renderer/src/creation/Publish.tsx`（`AccountPicker`、`PublishLiveCard`、`PublishOldDraft`、`PublicationList`）
- Modify: `Chat.tsx`（发布行和「发布」按钮）、`Composer.tsx`（发布意图）
- Test: `test/creation-publish.test.ts`

**Interfaces:**
- Consumes：Task 3 client 的 `publishAccounts`、`startDraft`、`publicationAction`；Task 4 的平台规则、`publishIntent`、`took`、`audience`。
- Produces（纯函数）：`draftProblem(platform, title, desc): string | null`——标题字数（按 Unicode 字符数，trim 后）不在 `titleRange` 内时返回「{标题名}要 a–b 个字」，正文超 1000 字返回「正文太长了（最多 1000 字）」，否则 `null`（与 hub 的 `check_draft_for` 一致）。`publishStateLabel(p): { text: string; tone: "plain"|"ok"|"warn"|"bad" }`（照 `PublishCards.swift` 的状态文案）。
- 行为：每次发布都先弹账号选择（按 `PLATFORMS` 分组，`platform` 参数只列该平台，不可选的显示状态灰掉，没有账号显示「薯薯里还没有 X 账号」）——不记上次账号；草稿卡可改标题 / 正文、字数实时提示、「重写」「换账号」「确认发布」；发布中显示阶段；已发布显示受众、时间、耗时，有链接就能点开；结果不明显示「再核对一次」「确认没发出去」；「也发到…」再开一次选账号。输入框里说「发到抖音」等直接开始（取最新有视频的版本）。
- [ ] **Step 1: 写测试**

```ts
test("草稿字数按平台规则", () => {
  expect(draftProblem("channels", "短标题", "d")).toBe("短标题要 6–16 个字");
  expect(draftProblem("douyin", "字".repeat(30), "d")).toBeNull();
  expect(draftProblem("douyin", "字".repeat(31), "d")).toBe("标题要 1–30 个字");
  expect(draftProblem("xiaohongshu", "好", "字".repeat(1001))).toBe("正文太长了（最多 1000 字）");
});
```

外加 `publishStateLabel` 每个状态各一条（文案取 Swift 原文），并照搬 `$APP/../iOSTests/CreationPublishTests.swift` 里与界面无关的用例。

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 跑测试和类型检查；手动**：选抖音账号发一条（仅自己可见），看到草稿 → 改标题 → 确认 → 阶段 → 已发布 + 耗时；然后用薯薯 MCP 删掉这条测试视频。
- [ ] **Step 5: 提交** — `git commit -m "feat: 在桌面版上发布（每次选账号、改草稿、看进度和耗时）"`

---

### Task 7: 新建项目

**Files:**
- Create: `src/renderer/src/creation/NewProject.tsx`
- Modify: `ProjectList.tsx`（「＋ 新项目」）
- Test: `test/creation-new.test.ts`

**Interfaces:**
- Consumes：client 的 `styles`、`voices`、`create`；Task 5 的附件上传。
- Produces（纯函数）：`specJson(spec: { style: string | null; ratio: string; voice: string })` → `{ style: style ?? "free", ratio, voice }`；`pickVoice(current, voices)`（当前不在列表里就取第一个，列表空就保留）。比例选项 `["3:4", "9:16", "16:9"]`，默认 `"3:4"`。
- [ ] **Step 1: 写测试**——照 `$APP/../iOSTests/CreationSpecTests.swift` 翻译（`specJson` 默认值、`pickVoice` 三种情况）。
- [ ] **Step 2–4**：失败 → 实现（说要做什么 + 风格卡片带封面 + 比例 + 配音 + 素材，创建后切到新项目）→ 通过；手动建一个项目看到 AI 开始做。
- [ ] **Step 5: 提交** — `git commit -m "feat: 桌面版新建创作项目（风格、比例、配音、素材）"`

---

### Task 8: 编程的数据层（快照、分组）

**Files:**
- Create: `src/renderer/src/coding/types.ts`、`sessions.ts`、`useSessions.ts`
- Test: `test/coding-sessions.test.ts`

**Interfaces:**
- Consumes：Task 3 的 `connectSocket`、Task 1 的 `amux:config` / `amux:request`。
- Produces（types，字段照 `$HUB/server/types.rs` 的 `Pane` 和 `$APP/Models/Pane.swift` 的 `Snapshot`）：`Pane`（`id, session, path, agent?, status: "running"|"waiting"|"idle"|"failed"|"done", title, summary?, activeAt?, updatedAt, …`）、`SleepingSession { session, path, agent, sleptAt? }`、`Snapshot { panes, sleepingSessions? }`；`/ws` 帧 `{ type: "hello" | "snapshot", snapshot }`。
- Produces（纯函数）：`groupSessions(snapshot, now): { waiting: Pane[]; running: Pane[]; idle: Pane[]; sleeping: SleepingSession[] }`——`waiting` 放 status 为 waiting 的；`running` 放 running；其余（idle / done / failed）进 `idle`；组内按 `activeAt ?? updatedAt` 新的在前；`sleeping` 按 `sleptAt` 新的在前。`projectLabel(path, home)`——家目录换成 `~`，只留最后两段（如 `qzapps/shushu-desktop`）。
- Produces（hook）：`useSessions()` → `{ connection; groups; pane(id) }`；徽标数 = `waiting.length`。
- [ ] **Step 1: 写测试**（用一份真实快照裁剪成的样例：一个 waiting、两个 running、一个 done、一个 sleeping；断言分组和顺序；`projectLabel("/Users/not/projects/devs/opensource/qzapps/apps/shushu-desktop", "/Users/not")` 为 `"apps/shushu-desktop"`）
- [ ] **Step 2–4**：失败 → 实现 → 通过
- [ ] **Step 5: 提交** — `git commit -m "feat: 编程模式的数据层（会话快照、按需要你 / 运行中 / 空闲 / 睡着分组）"`

---

### Task 9: 编程界面（会话列表、终端、发送框）

**Files:**
- Create: `src/renderer/src/coding/CodingMode.tsx`、`SessionList.tsx`、`Terminal.tsx`、`SendBar.tsx`、`terminalProtocol.ts`
- Modify: `package.json` / `bun.lock`（`bun add @xterm/xterm @xterm/addon-fit`）、`Workbench.tsx`、`styles.css`
- Test: `test/coding-terminal.test.ts`

**Interfaces:**
- Consumes：Task 8 的 `useSessions`；`amux:config`；`/api/send`、`/api/key`、`/api/sessions/manage` 经 `amux:request`；Task 5 的 `shouldSend`。
- Produces（`terminalProtocol.ts`，纯函数）：`encodeInput(data: string): string` → `{"type":"input","data":…}`；`encodeResize(cols, rows, pixelWidth, pixelHeight): string`；`encodeScroll(lines: number): string`；`decodeServer(text: string): { kind: "ready" } | { kind: "data"; data: string } | { kind: "exit" } | { kind: "error"; message: string } | null`（不认识的返回 `null`）；`terminalWsQuery(paneId, cols, rows)` → `{ paneId, cols: String(cols), rows: String(rows) }`。
- Produces（发送）：`sendBody(paneId: string, text: string): { paneId: string; text: string; enter: true }`——多行文字原样放在 `text` 里一次发出；`KEYS = ["Escape", "Up", "Down", "Enter", "Tab", "C-c"]`（都在 hub 的允许列表里），按键走 `POST /api/key?paneId=…&key=…`。唤醒：`POST /api/sessions/manage` `{ action: "wake", session }`。
- 行为：左栏分组列表（「需要你」黄色、「运行中」蓝点、「空闲」灰、「睡着」半透明点一下唤醒）；右边终端用 xterm.js + fit，容器尺寸变化时发 `resize`；终端里键盘直接输入（`onData` → `encodeInput`），滚轮发 `scroll`；收到 `exit` / `error` 在终端上方显示「会话已结束」或错误，不再重连；切到别的会话时关掉旧连接再开新的；下面发送框 + 常用键按钮。
- [ ] **Step 1: 写测试**

```ts
test("终端消息编解码", () => {
  expect(JSON.parse(encodeInput("ls\r"))).toEqual({ type: "input", data: "ls\r" });
  expect(JSON.parse(encodeResize(120, 40, 960, 640))).toEqual({ type: "resize", cols: 120, rows: 40, pixelWidth: 960, pixelHeight: 640 });
  expect(decodeServer('{"type":"data","data":"hi"}')).toEqual({ kind: "data", data: "hi" });
  expect(decodeServer('{"type":"exit","exitCode":0,"signal":null}')).toEqual({ kind: "exit" });
  expect(decodeServer('{"type":"error","error":"pane not found"}')).toEqual({ kind: "error", message: "pane not found" });
  expect(decodeServer("not json")).toBeNull();
});
test("多行一次发出", () => {
  expect(sendBody("%7", "第一行\n第二行")).toEqual({ paneId: "%7", text: "第一行\n第二行", enter: true });
});
```

- [ ] **Step 2: 跑测试，确认失败**
- [ ] **Step 3: 实现**
- [ ] **Step 4: 跑测试和类型检查；手动**：列表和手机一致；点开一个运行中的会话，终端画面正确、改窗口大小跟着变；在终端里敲字有回显；发送框发一句中文（组字回车不发）；点一个睡着的会话能唤醒。
- [ ] **Step 5: 提交** — `git commit -m "feat: 编程模式（会话列表、终端视图、发送框）"`

---

### Task 10: amux 设置、连接提示、收尾

**Files:**
- Modify: `src/renderer/src/SettingsPage.tsx`（amux 地址 / 令牌，「测试连接」调 `amux:request("GET", "/api/creation/projects")`）、`Workbench.tsx`（两个模式的连不上提示）、`README.md`（「结构」和「运行」里加创作 / 编程模式、amux 依赖）
- Test: 已有测试全跑

- [ ] **Step 1: 实现设置项和提示**（改地址后创作 / 编程的连接立即用新地址重连）
- [ ] **Step 2: 全量验证**

Run: `bun run typecheck && bun test`
Expected: 通过，0 fail

- [ ] **Step 3: 端到端手动检查**（照 spec「怎么算做完」逐条做）：停掉 amux（`launchctl kickstart -k` 期间）看两个模式出现「连不上」再自动恢复；账号模式：登录窗、全部检测、MCP 页照常。
- [ ] **Step 4: 打包装到 /Applications 试用**（`bun run dist`，退出旧版，`ditto` 覆盖，打开）
- [ ] **Step 5: 提交** — `git commit -m "feat: amux 地址设置和连接提示；README 加创作 / 编程模式"`
