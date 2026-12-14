# 0001 — 端口化改造：PagePort / PartitionPort / SystemPort

- 状态：已在实验副本验证，待评审
- 日期：2026-11-12
- 范围：`apps/shushu-desktop`（实验副本 `/Users/not/.bp/tmp/shushu-desktop-ports`）
- 结论：方向可行，建议评审后进入 Step 2（类型化 IPC 契约 / Host 拆分）

---

## 1. 背景

### 1.1 改造前的问题

`shushu-desktop` 不是“Electron 壳 + 业务服务”，而是“业务代码直接长在 Electron API 上”：

- `src/main` 下 22 个文件直接或间接依赖 `electron`；
- 30 + 5 + 1 个字符串 IPC 通道，`preload` 只暴露 `invoke(channel, ...args)`；
- 账号存储、11 个平台适配器、MCP、调度器、登录、SQLite 全在 Electron 主进程；
- `bun test` 必须 `mock.module("electron")`，否则业务模块加载失败；
- UI 只能在 Electron 窗口里开发，普通 Chrome 打不开；
- 平台适配器直接拿 `WebContents` 调 `executeJavaScript` / `debugger`，测试和复用都得先造一个 Electron。

结果就是：**改业务逻辑要重启整个桌面应用，测业务逻辑要先模拟 Electron。**

### 1.2 本次目标

让业务代码只依赖一组稳定端口，不直接依赖 Electron：

- 定义 `PagePort` / `PartitionPort` / `SystemPort`；
- 把 `accounts/store.ts`、`platforms/**`、`mcp/**` 对 `WebContents`、`WebFrameMain`、`Notification`、`app.getAppPath()` 的直接依赖改成端口调用；
- 删除 `test/setup.ts` 里的 Electron mock，新增 `test/fake-ports.ts`；
- 保持行为不变，不动渲染层、preload、打包配置。

### 1.3 非目标（本次明确不做）

- 不拆 Host 进程；
- 不改 IPC 通道形状（仍然是 `invoke(channel)`）；
- 不改平台业务逻辑、选择器、协议；
- 不改窗口/分区/登录的产品行为；
- 不做打包、签名、自动更新改造。

### 1.4 系统边界：bp / amux / dsh

这个项目里同时出现三个容易混淆的名字，必须先分清，否则“Host 拆分”会被理解成“把 amux 搬进来”或“引入 dsh”。

```text
┌──────────────────────── shushu-desktop ────────────────────────┐
│ Electron Shell                                                 │
│  ├─ 账号模式：本地浏览器分区 + CDP + MCP                        │
│  ├─ 创作模式：amux HTTP / WebSocket ─────────────┐             │
│  └─ 编程模式：amux HTTP / WebSocket ─────────────┤             │
└──────────────────────────────────────────────────┼─────────────┘
                                                   ▼
                                         amux serve（外部进程）
                                         ├─ creation projects
                                         └─ coding sessions / rmux panes
                                              ├─ bp
                                              ├─ Claude Code
                                              └─ Codex
```

| 维度 | bp | amux | dsh（DeepSeek Harness） |
|---|---|---|---|
| 是什么 | 跑在 rmux 窗格里的一种 agent CLI | 独立的会话 / 创作后端，`amux serve` | 前面讨论过的参考架构（薄壳 + Host + Web UI） |
| 谁拥有 | amux 启动和管理；shushu 不启动它 | 外部进程；shushu 只是客户端 | 不在本仓库，也不是依赖 |
| 传输 | 终端输出 → amux → WebSocket / HTTP | HTTP + WebSocket + 上传；默认 `127.0.0.1:8787` | 参考实现里是本地 HTTP/WS + IPC |
| 鉴权 | 无独立鉴权，继承 amux | 设置里的 token（query / Bearer） | 参考实现里是本地 token / cookie |
| 生命周期 | 窗格 / 会话；可被 amux 休眠、唤醒 | 独立服务；断了由 renderer 退避重连 | N/A |
| 与本项目的关系 | 编程模式只解析 `agent`、`/summary`、提问框、终端通知 | 创作 / 编程模式的数据源；`src/main/amux.ts` 只做 IPC 转发 | 只借架构形态，不是运行时组件 |
| 本次 refactor 是否涉及 | 不涉及（纯数据 / 终端解析） | 不搬进 ports；`amux.ts` 保留 | 不引入 |

具体边界：

1. **amux 不是业务模块，是外部服务。**
   `src/main/amux.ts` 的存在原因是 renderer 从 `file://` 加载、amux 不发 CORS 头，所以 HTTP 和上传要经主进程 `amux:*` IPC 转发；WebSocket 和媒体地址由 renderer 直接连。
   本次只把 `amux.ts` 里的 `ipcMain` / `session` 改成延迟取 Electron，**没有**把它放进 `src/ports`。后续 Step 2/3 可以考虑把转发移到 Host，或给 amux 加 CORS/同源代理，但那是独立决策。

2. **bp 不是组件，是 amux 会话里的 agent 值。**
   编程模式只做三件事：把 `Pane.agent` 显示成名字、把 `Pane.summary`（bp 的 `/summary`）放在第二行、从终端最后一屏识别 bp 的提问框。它不启动 bp，也不和 bp 建立协议连接。`projectName` 去掉 `bp_` / `bp-2_` 前缀、`summary` 解析都是纯逻辑，已经在测试里跑。

3. **dsh 不是依赖，是参考架构。**
   Step 3 的“Shell / Host 拆分”借的是 dsh 的形态：Electron 只做窗口、分区、原生；业务服务独立跑本地 HTTP/WS。**但 dsh 的 Host 是应用自己的业务服务，amux 是外部会话服务，两者位置不同。** 拆分后 Host 仍然会把创作/编程请求转发给 amux，不会取代 amux，也不会把 bp 变成应用内组件。
   如果以后要嵌入 dsh，它是“agent 运行时”的候选，和 amux 的编程模式是竞争/互补关系，需要单独 ADR。

常见误读：

- **“amux 就是 Host”** —— 不是。Host 是应用自己的业务服务（store / scheduler / platforms / MCP）；amux 是外部的会话/创作后端，Host 只是它的客户端。
- **“bp 是应用内的 agent”** —— 不是。bp 是 amux 的 rmux 窗格里跑的 CLI，应用只解析它的输出和 `Pane.agent`。
- **“dsh 是依赖”** —— 不是。本仓库没有 dsh 依赖；它只是前面讨论过的参考架构，Step 3 借形态，不引入运行时。

---

## 2. 方案总览

```text
┌───────────────────────────────┐
│ 业务模块                        │
│ accounts/store                 │
│ platforms/**                   │
│ mcp/**                         │
│ （只认 ports）                   │
└───────────────┬───────────────┘
                │ ports()
┌───────────────┴───────────────┐
│ src/ports/                     │
│ PagePort / PartitionPort       │
│ SystemPort / installPorts()    │
└───────────────┬───────────────┘
                │ 生产实现
┌───────────────┴───────────────┐
│ src/main/shell/                │
│ page-port / partition-port     │
│ system-port / install          │
│ electron.ts（延迟加载）          │
└───────────────┬───────────────┘
                │
        Electron / Chromium
```

关键取舍：**先做端口门面（facade），不重写窗口层。**

端口层只覆盖应用内部业务（账号、平台、MCP、页面）；amux 是外部服务，bp 是 amux 里的 agent，两者都不属于端口层。

`PagePort` 包装的就是现有 `src/main/browser/pages.ts` 的公开能力（`withWorker`、`loadPage`、`evaluate`、`waitFor`、`acquirePage`、租约、后台页等）。这样：

- 业务模块不再 import `browser/pages.ts`；
- 窗口、队列、CDP、租约这些 Electron 相关实现原样保留；
- 行为风险最小，后续拆 Host 时再逐步收窄接口。

---

## 3. 接口定义

### 3.1 `src/ports/page.ts`

```ts
export type PageHandle = { readonly __pageHandle: "PageHandle" };

export interface FrameHandle {
  readonly url: string;
  evaluate<T = unknown>(expression: string): Promise<T>;
}

export interface PagePort {
  hidden(partition: string, title: string): PageHandle;
  withWorker<T>(account: Account, body: (page: PageHandle) => Promise<T>): Promise<T>;
  workerTargetId(accountId: string): string | null;

  load(page: PageHandle, url: string, timeoutMs?: number): Promise<void>;
  /** 页面里跑一段 async 函数体（可以 await、return） */
  evaluate<T = unknown>(page: PageHandle, body: string, args?: Record<string, unknown>): Promise<T>;
  /** 页面里求一个表达式（相当于 executeJavaScript） */
  evaluateExpression<T = unknown>(page: PageHandle, expression: string): Promise<T>;
  waitFor(page: PageHandle, expression: string, timeoutMs?: number): Promise<boolean>;
  responsive(page: PageHandle, timeoutMs?: number): Promise<boolean>;
  url(page: PageHandle): string;
  frames(page: PageHandle): FrameHandle[];

  attachDebugger(page: PageHandle, protocol: string): void;
  isDebuggerAttached(page: PageHandle): boolean;
  sendDebuggerCommand<T = unknown>(page: PageHandle, method: string, params?: Record<string, unknown>): Promise<T>;
  onPage(page: PageHandle, event: "render-process-gone", listener: (...args: unknown[]) => void): void;

  setTitle(page: PageHandle, title: string): void;
  show(page: PageHandle): void;
  hide(page: PageHandle): void;
  isVisible(page: PageHandle): boolean;
  destroy(page: PageHandle): void;
  isDestroyed(page: PageHandle): boolean;

  closeWorker(accountId: string): void;
  releaseLeasesOf(accountId: string): void;
  showWorker(accountId: string, visible: boolean): boolean;
  cancelWorker(accountId: string): boolean;
  takeCancelled(accountId: string): boolean;
  workerInfos(): WorkerInfo[];
  acquirePage(account: Account, owner: string, url: string | null, visible: boolean): Promise<PageLease>;
  releasePage(pageId: string): boolean;
  setLeaseVisible(pageId: string, visible: boolean): boolean;
  listLeases(): PageLease[];
  prepareQuit(): void;
  setPagesListener(listener: () => void): void;
}

/** 壳层把 Electron 的 WebContents 交给业务代码时用；业务代码不要自己造。 */
export const asPageHandle = (value: unknown): PageHandle => value as PageHandle;
```

`PageHandle` 对业务代码是不透明的；真正的 `WebContents` 只在 `src/main/shell/page-port.ts` 里转换。

### 3.2 `src/ports/partition.ts`

```ts
export interface Cookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  expirationDate?: number;
  sameSite?: string;
  hostOnly?: boolean;
}

export interface CookieSetDetails {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
}

export interface PartitionPort {
  prepare(partition: string): void;
  cookies(partition: string, filter?: { url?: string }): Promise<Cookie[]>;
  setCookie(partition: string, details: CookieSetDetails): Promise<void>;
  flushCookies(partition: string): Promise<void>;
  clear(partition: string): Promise<void>;
}
```

### 3.3 `src/ports/system.ts`

```ts
export interface WorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SystemPort {
  userDataPath(): string;
  appPath(): string;
  appVersion(): string;
  /** 系统不支持通知时由实现静默忽略 */
  notify(title: string, body: string): void;
  workArea(): WorkArea;
}
```

### 3.4 `src/ports/index.ts`

```ts
export interface Ports {
  page: PagePort;
  partition: PartitionPort;
  system: SystemPort;
}

let installed: Ports | null = null;

export function installPorts(next: Ports): void {
  installed = next;
}

export function ports(): Ports {
  if (!installed) throw new Error("ports 还没安装：主进程应在 bootstrap 里调用 installElectronPorts()，测试应在 setup 里调用 installFakePorts()");
  return installed;
}
```

选择模块级 registry 而不是构造函数注入，原因是：

- 业务模块大量是单例 / 顶层函数，构造注入改动面太大；
- 本次目标是“先切断 import”，不是重做依赖注入；
- 测试只需要在 `test/setup.ts` 里先装 fake，时序可控。

代价是：**必须在任何业务单例求值前安装端口。** 生产入口是 `bootstrap.ts`，测试入口是 `test/setup.ts`（Bun 的 preload）。

---

## 4. 文件变更

### 4.1 新增

| 文件 | 行数 | 作用 |
|---|---:|---|
| `src/ports/page.ts` | 54 | PageHandle / FrameHandle / PagePort |
| `src/ports/partition.ts` | 37 | Cookie / CookieSetDetails / PartitionPort |
| `src/ports/system.ts` | 18 | SystemPort |
| `src/ports/index.ts` | 26 | Ports registry |
| `src/main/shell/electron.ts` | 12 | 运行时取 Electron（纯 Node 测试不加载） |
| `src/main/shell/partition-session.ts` | 22 | 分区 UA / 权限配置 |
| `src/main/shell/partition-port.ts` | 20 | PartitionPort 的 Electron 实现 |
| `src/main/shell/system-port.ts` | 16 | SystemPort 的 Electron 实现 |
| `src/main/shell/page-port.ts` | 69 | PagePort 的 Electron 实现（包装 `browser/pages.ts`） |
| `src/main/shell/install.ts` | 8 | `installElectronPorts()` |
| `test/fake-ports.ts` | 72 | 测试用端口实现 |

### 4.2 修改（24 个文件，+167 / −207）

按类型分：

**业务模块（本次核心）**

- `src/main/accounts/store.ts`
- `src/main/platforms/index.ts`
- `src/main/platforms/channels/adapter.ts`
- `src/main/platforms/channels/publish.ts`
- `src/main/platforms/channels/renew.ts`
- `src/main/platforms/douyin/adapter.ts`
- `src/main/platforms/douyin/publish.ts`
- `src/main/platforms/kuaishou/sig3.ts`
- `src/main/platforms/xhs/publish.ts`
- `src/main/platforms/xhs/signer.ts`
- `src/main/platforms/youtube/publish.ts`
- `src/main/platforms/credentials.ts`
- `src/main/mcp/server.ts`
- `src/main/mcp/confirm.ts`
- `src/main/mcp/tools.ts`

**支撑模块（为了让测试不加载 Electron）**

- `src/main/bootstrap.ts`
- `src/main/db.ts`
- `src/main/browser/partition.ts`
- `src/main/browser/pages.ts`
- `src/main/browser/windows.ts`
- `src/main/login.ts`
- `src/main/wechatClicker.ts`
- `src/main/amux.ts`

**测试**

- `test/setup.ts`（删除 Electron mock）

统计：`ports().` 调用点 72 处；`src/main/{accounts,platforms,mcp}` 的 `from "electron"` 为 0。

---

## 5. 关键实现

### 5.1 安装顺序

`src/main/bootstrap.ts`：

```ts
import { app } from "electron";
import { installElectronPorts } from "./shell/install";

// 第一个导入：数据目录跟着应用名走，要在任何模块读 userData（打开数据库）之前定下来
app.setName("shushu-desktop");
// 业务模块只认 ports；必须在 store 等单例模块求值前装好
installElectronPorts();
```

`index.ts` 的第一条 import 是 `./bootstrap`，所以 ESM 求值顺序是：

1. `bootstrap` 的依赖（含 `shell/install`）；
2. `bootstrap` 函数体：`app.setName` + `installElectronPorts`；
3. 后续 `store` 等单例求值。

`store` 的字段初始化会调用 `loadSettings()` → `kvGet()` → `database()` → `SystemPort.userDataPath()`，此时端口已就绪。

### 5.2 延迟加载 Electron

`src/main/shell/electron.ts`：

```ts
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let cached: typeof import("electron") | null = null;

export function electron(): typeof import("electron") {
  if (!cached) cached = require("electron") as typeof import("electron");
  return cached;
}
```

这和项目里 `platforms/credentials.ts` 已有的写法一致。效果：

- `browser/pages.ts` / `browser/windows.ts` / `amux.ts` 可以在纯 Node 测试里被加载；
- 真正调用窗口/剪贴板/IPC 时再取 Electron；
- `browser/pages.ts`、`browser/windows.ts`、`login.ts`、`accountBrowser.ts` 仍然保留 `import type`，但运行时不再静态 `require("electron")`。

### 5.3 分区拆分

改造前 `browser/partition.ts` 同时做两件事：

1. 纯逻辑：域名表、Cookie 解析、Cookie header、导入目标；
2. Electron：`session.fromPartition`、UA、权限、`cookies.get/set/flushStore`、`clearStorageData`、`clearCache`。

改造后：

- `browser/partition.ts`：保留纯逻辑；所有 session 操作走 `ports().partition`；
- `shell/partition-session.ts`：`preparePartition()` / `sessionFor()`，负责 UA 和权限；
- `shell/partition-port.ts`：实现 `PartitionPort`；
- `pages.ts` / `windows.ts` 创建窗口前调用 `preparePartition()`。

`clearPartition()` 仍然是 `clearStorageData()` + `clearCache()`，顺序未变。

### 5.4 PagePort 是现有 pages.ts 的门面

`shell/page-port.ts` 逐项委托：

| PagePort | 原实现 |
|---|---|
| `hidden()` | `hiddenWindow(...).webContents` |
| `withWorker()` | `pages.withWorker()` |
| `load()` | `pages.loadPage()` |
| `evaluate()` | `pages.evaluate()` |
| `evaluateExpression()` | `contents.executeJavaScript(expr, true)` |
| `waitFor()` | `pages.waitFor()` |
| `responsive()` | `pages.responsive()` |
| `url()` | `contents.getURL()` |
| `frames()` | `contents.mainFrame.framesInSubtree` |
| `attachDebugger()` / `isDebuggerAttached()` / `sendDebuggerCommand()` | `contents.debugger.*` |
| `setTitle/show/hide/isVisible/destroy/isDestroyed` | `BrowserWindow.fromWebContents(contents)` |
| `closeWorker/releaseLeasesOf/...` | `pages.*` |

这里有一个刻意的行为对齐：`frames().evaluate()` 调 `frame.executeJavaScript(expression)`，**不传** `userGesture=true`，和改造前 `channels/renew.ts` 的写法一致；`evaluateExpression()` 传 `true`，和改造前 `executeJavaScript(..., true)` 的调用点一致。

### 5.5 通知语义

改造前：

```ts
if (Notification.isSupported()) new Notification({ title, body }).show();
```

改造后：

```ts
ports().system.notify(title, body);
```

`isSupported()` 判断移进 `system-port.ts`：

```ts
notify(title, body) {
  const { Notification } = electron();
  if (Notification.isSupported()) new Notification({ title, body }).show();
}
```

调用方不再关心平台是否支持通知；不支持时静默忽略，和原来一致。

### 5.6 测试端口

`test/fake-ports.ts`：

- `fakeSystemPort`：临时目录作为 `userData`，`notify` no-op，工作区固定；
- `fakePartitionPort`：空 Cookie / no-op；
- `fakePagePort`：空页面句柄、`withWorker` 直接执行回调、其余 no-op；
- `installFakePorts()`：在 `test/setup.ts` 里调用。

`test/setup.ts` 现在只保留：

```ts
Object.defineProperty(process.versions, "chrome", { value: "156.0.0.0", configurable: true });
mock.module("node:sqlite", () => ({ DatabaseSync: Database }));
installFakePorts();
```

**没有 `mock.module("electron")`。**

### 5.7 业务模块的静态 / 动态导入取舍

`mcp/tools.ts` 里 `login` / `accountBrowser` 最后保持**静态导入**。原因是：

- `login.ts` 和 `accountBrowser.ts` 现在已经是 type-only + 延迟 Electron；
- 静态导入更接近原代码，避免 Vite 的 `INEFFECTIVE_DYNAMIC_IMPORT` 警告；
- 测试图里不会因此加载 Electron。

---

## 6. 行为兼容性

### 6.1 明确保持不变的

- 平台选择器、接口路径、签名逻辑、上传流程：未改；
- 账号检测、调度、通知触发条件：未改；
- 登录窗口、平台页窗口、后台页、租约：未改；
- Cookie 导入/导出/写回：未改；
- `clearPartition` 的清理顺序：未改；
- `Notification.isSupported()` 的判断：移进端口实现，语义不变；
- MCP 工具名、参数、返回结构：未改；
- 打包配置、渲染层、preload：未改。

### 6.2 需要留意的细节

1. **`PageHandle` 是类型不透明、运行时就是 `WebContents`。**
   这是本次的边界：业务代码不能自己造，只能从 `PagePort` 拿。`asPageHandle()` 只给登录窗口这种 Shell 模块用。

2. **`frames()` 是快照。**
   `channels/renew.ts` 每秒重新调用 `frames()`，和原来 `contents.mainFrame.framesInSubtree` 的实时遍历行为一致。

3. **`mcp/confirm.ts` 的 `panel` 类型改成 `ReturnType<typeof appWindow>`。**
   这样不在 `mcp/` 里 `import type { BrowserWindow } from "electron"`，同时仍能调用窗口方法。

4. **`amux.ts` 的 Electron 取用移到 `registerAmuxIpc()` 内部。**
   纯函数（URL 拼接、上传流）在测试里仍可直接 import；IPC 注册只在主进程 ready 后调用。

5. **`db.ts` / `credentials.ts` 的路径改为 `ports().system.userDataPath()`。**
   生产行为等价；测试用临时目录，真实 App 的数据库不会被测试碰到。

### 6.3 仍然直接 import Electron 的文件（Shell 范围）

```text
src/main/bootstrap.ts            运行时
src/main/index.ts                运行时
src/main/clipboard.ts            运行时（不在测试图）
src/main/accountBrowser.ts       仅类型
src/main/login.ts                仅类型
src/main/browser/pages.ts        仅类型 + 延迟
src/main/browser/windows.ts      仅类型 + 延迟
src/main/shell/partition-session.ts  仅类型
src/main/shell/page-port.ts          仅类型
```

这些都在“壳”的范围，符合本次目标：业务模块不直接依赖 Electron。

---

## 7. 验证记录

### 7.1 静态与测试

```text
$ bun run typecheck
$ tsc --noEmit -p tsconfig.json
exit=0

$ bun test
 263 pass
 0 fail
 979 expect() calls
Ran 263 tests across 25 files. [~300ms]

$ bun run build
✓ 59 modules transformed.
out/main/index.js             356.83 kB
✓ built
```

`rg 'from "electron"' src/main/{accounts,platforms,mcp}`：无输出，`matches=0`（ripgrep 无匹配时退出码 1）。

### 7.2 实际启动 Electron

环境和隔离：

- macOS 26.1，WindowServer 正常，Aqua 会话在线；
- 真实「薯薯桌面版」正在运行（PID 79504，CDP 9240 / MCP 8792）；
- 副本用 `--user-data-dir=/Users/not/.bp/tmp/shushu-test-userdata` 启动，数据库和浏览器分区完全隔离；
- 因为 9240 / 8792 被真实 App 占用，测试数据库里把 `cdpPort` 设为 9250、MCP 端口设为 8793。

启动命令：

```sh
cd /Users/not/.bp/tmp/shushu-desktop-ports
node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . \
  --user-data-dir=/Users/not/.bp/tmp/shushu-test-userdata
```

日志：

```text
DevTools listening on ws://127.0.0.1:9250/devtools/browser/...
[App] 启动，数据库 /Users/not/.bp/tmp/shushu-test-userdata/shushu.sqlite，调试端口 9250
[MCP] listening on http://127.0.0.1:8793/mcp
```

主进程没有 `Error` / `Unhandled` / `ERR_` / `失败` 日志。

### 7.3 主窗口

CDP target：

```text
page | 薯薯桌面版 | file:///Users/not/.bp/tmp/shushu-desktop-ports/out/renderer/index.html#/
```

`window.shushu.invoke("state:get")` 返回：

```json
{
  "accounts": 0,
  "pages": 0,
  "workers": 0,
  "cdpUrl": "http://127.0.0.1:9250",
  "mcp": { "state": "running" },
  "dbPath": "/Users/not/.bp/tmp/shushu-test-userdata/shushu.sqlite"
}
```

页面正文包含完整账号列表与空状态：

```text
账号 / 创作 / 编程 / 运营
全部账号 0
小红书 0 / 抖音 0 / 闲鱼 0 / ...
还没有账号（0 个）。点右上角「添加账号」在内嵌浏览器里登录
```

截图：`/Users/not/.bp/tmp/shushu-main.png`

### 7.4 账号列表

触发 `login:open("weibo")` 后，隔离环境识别到一个微博登录态，账号列表从 0 变为 1：

```json
[{ "platform": "weibo", "nickname": "用户m2299232iir_ep", "health": "verify" }]
```

截图：`/Users/not/.bp/tmp/shushu-main-with-account.png`

> 这条账号只写进隔离测试库，不影响真实 App。

### 7.5 登录窗口

触发 `login:open("xiaohongshu")` 后：

```text
page | 薯薯桌面版 | .../out/renderer/index.html#/login
page | 小红书 - 你的生活兴趣社区 | https://www.xiaohongshu.com/explore
```

`login:state`：

```json
{
  "platform": "xiaohongshu",
  "relogin": null,
  "phase": "web",
  "mode": "web",
  "url": "https://www.xiaohongshu.com/explore"
}
```

内嵌页面 `document.readyState = complete`，正文包含“扫码 / 手机号登录 / 获取验证码”，截图里二维码和手机号登录框都正常渲染。

截图：

- 登录窗口工具栏/底栏：`/Users/not/.bp/tmp/shushu-login-xhs.png`
- 内嵌小红书登录页：`/Users/not/.bp/tmp/shushu-login-page-xhs.png`

> CDP 的 `Page.captureScreenshot` 只截 `BrowserWindow` 自己的 renderer，不包含 `WebContentsView` 覆盖层；所以登录窗口截图中间是空的。内嵌页面单独截了它的 target，是完整的。

### 7.6 未覆盖的验证

本次没有跑：

- 真实账号的只读检测（已有账号，非登录态）；
- 平台发布（抖音 / 小红书 / YouTube / 视频号）；
- `browser_acquire_page` 租约页面 + Playwright 连接；
- 真实 MCP 客户端调用；
- amux 的创作 / 编程模式（需要本机或可访问的 `amux serve`；本次没有启动）；
- bp 的运行时行为（只通过单测覆盖 `/summary`、提问框、终端通知的解析，没有实际跑 bp 会话）；
- dev 模式 `bun run dev`（本次验证的是构建产物 `out/`）。

这些是下一步在副本里继续验证的范围。

---

## 8. 风险与限制

1. **PagePort 仍然偏大。**
   它是现有 `pages.ts` 的门面，包含窗口、租约、CDP、队列。后续拆 Host 时应该把它拆成 `BrowserBroker`（窗口/分区）和 `PageAutomation`（CDP），而不是继续加方法。

2. **`PageHandle` 没有运行时品牌。**
   类型上是不透明的，但运行时就是 `WebContents`。这是有意的“最小改动”，不是最终形态。

3. **ports 是全局单例。**
   测试必须在 import 业务模块前安装 fake；生产必须在 `store` 求值前安装。这个顺序靠 `bootstrap` 和 `test/setup.ts` 保证，但没有编译期约束。

4. **fake ports 很薄。**
   只够纯逻辑测试；没有模拟页面、Cookie、租约的行为。页面相关逻辑仍然依赖真实 Electron 冒烟。

5. **主进程仍然承载全部业务。**
   本次只是切断依赖，没有解决“主进程一崩全崩”“UI 不能浏览器开发”“MCP 不能独立跑”这些结构问题。

6. **`preload` 的泛型 `invoke(channel)` 仍在。**
   这是下一阶段（类型化 IPC 契约）要处理的，本次没有动。

---

## 9. 后续路线

### Step 2：类型化 IPC 契约（建议下一步）

目标：把 `invoke(channel, ...args)` 换成一张可校验的契约，并让主进程同时通过 IPC 和本地 HTTP 暴露同一组方法。

- 新增 `src/contract/`：方法名、参数 schema、事件；
- `src/bridge/electron.ts`：`ipcRenderer.invoke`；
- `src/bridge/http.ts`：`fetch` + SSE；
- 主进程注册同一份 contract；
- `preload` 只暴露白名单方法，不再透传任意 channel；
- 验收：Chrome 打开 UI 能 list/check 账号；Electron 行为不变。

### Step 3：Host 拆分

目标：Electron Shell 只做窗口、分区、CDP、原生；Host 做 store / scheduler / platforms / MCP，并作为 amux 的 HTTP/WS 客户端。amux 仍是外部服务，bp 仍由 amux 管理，都不搬进 Host。

- Host 用 `ELECTRON_RUN_AS_NODE=1` 启动，或独立 `bun run host`；
- Shell 暴露 Browser Broker（cookies / lease / window / notify）；
- Host 通过 CDP 驱动页面，不直接碰 `WebContents`；
- 验收：`kill -9` Host 后 Shell 能重启；UI 自动重连；平台发布回归。

### 可选：Web 模式

- UI 从 Host 加载，普通 Chrome 可开发；
- 平台页面/登录仍由 Shell 的 `WebContentsView` 提供；
- 认证 token 只在内存，不落到 session。

---

## 10. 复现

```sh
# 1. 复制（不碰原项目）
cd /Users/not/projects/devs/opensource/qzapps/apps
cp -Rc shushu-desktop /Users/not/.bp/tmp/shushu-desktop-ports

# 2. 在副本里安装/验证
cd /Users/not/.bp/tmp/shushu-desktop-ports
bun install
bun run typecheck
bun test
bun run build

# 3. 隔离启动（避免碰真实 App 的 DB / 分区 / 端口）
mkdir -p /Users/not/.bp/tmp/shushu-test-userdata
node_modules/electron/dist/Electron.app/Contents/MacOS/Electron . \
  --user-data-dir=/Users/not/.bp/tmp/shushu-test-userdata

# 4. 如果真实 App 正在跑（占 9240/8792），先停掉副本，写入测试端口后重启
#    settings: { cdpPort: 9250, ... }
#    mcp_config: { port: 8793, ... }
# 5. CDP 检查
curl -s http://127.0.0.1:9250/json/list | jq
```

清理：

```sh
rm -rf /Users/not/.bp/tmp/shushu-test-userdata
rm -rf /Users/not/.bp/tmp/shushu-desktop-ports
```

---

## 11. 决策记录

### 为什么用全局 registry，而不是构造函数注入？

业务模块大量是单例/顶层函数，构造注入会改遍 `store`、`ADAPTERS`、MCP 工具、页面模块。本次目标是“先切断 import”，registry 让改动集中在安装点。代价是顺序约束，用 `bootstrap` / `test/setup.ts` 固定。

### 为什么 PagePort 包一层，而不是重写 `pages.ts`？

`pages.ts` 里有后台页队列、租约、空闲关闭、CDP target、CDP 调试器、响应性探测等成熟逻辑。重写会把“端口化”变成“浏览器层重做”，风险和范围都不可控。门面先让业务代码解耦，后续拆 Host 时再逐项收窄。

### 为什么保留 type-only `from "electron"`？

类型只用于编译期，不会在运行时 `require("electron")`。真正需要延迟的是运行时 API（`BrowserWindow`、`session`、`Notification`），已通过 `shell/electron.ts` 和端口实现隔离。

### 为什么删掉 Electron mock 而不是保留一个更小的？

目标是证明“业务模块真的不需要 Electron”。保留 mock 会掩盖新引入的运行时依赖。删掉后 `bun test` 通过，说明测试图里没有静态 Electron 加载。

---

## 附录 A：diff 统计

```text
24 files changed, 167 insertions(+), 207 deletions(-)
```

新增 3 个路径：`src/ports/`、`src/main/shell/`、`test/fake-ports.ts`。

## 附录 B：剩余 Electron 引用

```text
src/main/bootstrap.ts            运行时
src/main/index.ts                运行时
src/main/clipboard.ts            运行时（不在测试图）
src/main/accountBrowser.ts       仅类型
src/main/login.ts                仅类型
src/main/browser/pages.ts        仅类型 + 延迟
src/main/browser/windows.ts      仅类型 + 延迟
src/main/shell/partition-session.ts  仅类型
src/main/shell/page-port.ts          仅类型
```

## 附录 C：验证命令与结果

```text
$ bun run typecheck
$ tsc --noEmit -p tsconfig.json
exit=0

$ bun test
 263 pass
 0 fail
 979 expect() calls
Ran 263 tests across 25 files.

$ rg 'from "electron"' src/main/{accounts,platforms,mcp}
（无输出；matches=0）
```
