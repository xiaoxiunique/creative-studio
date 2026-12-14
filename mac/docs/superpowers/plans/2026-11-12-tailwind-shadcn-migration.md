# 全部页面改成 Tailwind + shadcn 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 薯薯桌面版所有页面只用 Tailwind 工具类和 shadcn 组件写样式；`styles.css` 只剩没法用工具类表达的几样。改完每个页面看起来和改之前一样。

**Architecture:** 一个模块一个任务，按顺序做，不并行（大家都改 `styles.css`，并行会冲突）。

每个任务的做法：

1. 把该模块 TSX 里的自定义类名（`cr-*`、`cv-*`、`ct-*`、`cd-*`、`side-*`、`mode-*`、`row`、`page-*` 等）换成 Tailwind 类。能用现成 shadcn 组件的，就换成组件，比如 `Card`、`Badge`、`Button`、`ScrollArea`、`Separator`、`Empty`、`Tooltip`。
2. 删掉 `styles.css` 里该模块已经没人用的规则。
3. 打包装到 App 上，和改之前的截图逐屏对比。

**Tech Stack:** React 19 + Tailwind v4（`@theme inline`）+ shadcn（base），在 `src/renderer/src/components/ui/` 下已经装了 27 个组件。

**Spec:** 用户 2026-11-12 的要求：「所有的页面都用 Tailwind CSS 或者 Shadcn UI 来完成，页面都重构一下」。没有另外的设计文档，这份计划就是依据。

## Global Constraints

- **看起来不变**：字号、间距、圆角、颜色、深浅色都和改之前一样。这次只换写法，不改设计。不确定某个值的时候，用任意值类照抄原来的数，比如 `text-[13px]`、`rounded-[14px]`。
- **按最终生效的值抄**：`styles.css` 末尾大约 470–565 行有一段「DeepSeek 主题」覆盖块，前面不少规则会被它盖掉；另外同一个选择器也可能写了两次。抄的时候要以最后生效的值为准，不能照着第一次出现的那条抄。
- **颜色只用变量**：
  - 用 `index.css` `@theme inline` 里注册过的颜色类：`bg-soft`、`border-edge`、`bg-fill`、`bg-fill-ok`、`text-muted-foreground`、`bg-primary`、`text-success` 等。
  - 需要的变量还没注册的（`--bg`、`--panel`、`--side`、`--line`、`--select`、`--brand`、`--text`、`--fg-muted`），先在 Task 1 注册成 `--color-*`，再拿来用。
  - 不要写死 hex，也不要用 Tailwind 调色板颜色（`emerald-500` 之类）。
- **`styles.css` 最后只留这些**：
  - `:root` 变量和深色模式变量；
  - `@keyframes`；
  - 滚动条（`::-webkit-scrollbar`）；
  - `-webkit-app-region`（拖动窗口；用 `[-webkit-app-region:drag]` 任意属性类也可以）；
  - `.md` 的 Markdown 正文排版（`react-markdown` 生成的标签没法挂类）；
  - `::selection`、`body`、`*` 这类全局基础样式。
- 不改任何行为、文案、数据流。纯样式改动以外的代码一行都不动。
- 这次的任务里不准新加名字叫 `--text-*` 的变量，那是 Tailwind 的字号变量，会把全 App 的字号一起改掉（今天已经踩过一次）。
- 每个任务做完：`bun run typecheck` 通过，`bun test` 全部通过，`bunx electron-vite build` 能出包。
- 提交：Conventional Commits，不加 `Co-Authored-By` 或任何 AI 署名。分支 `feat/apple-style`。只暂存自己改的文件。

## Review Focus

- 被「DeepSeek 主题」块覆盖过的元素：气泡、卡片、输入框、侧栏项、工具栏，改完后颜色和圆角要和覆盖后的一样。
- 深色模式：每个页面切到深色都要看得清，不能有写死的白底或黑字。
- 悬停、选中、禁用状态：侧栏项、模式栏、行、按钮的 `:hover`、`.active`、`.disabled` 都要搬成 `hover:` 和 `data-[active=true]:` 之类的写法。
- `-webkit-app-region`：拖动区和不能拖的按钮。改完窗口还能拖，按钮还能点。
- `react-markdown` 渲染的正文（`.md`）、终端（xterm）、`video`/`img` 这些不受我们 class 控制的内容，样式不能丢。

---

### Task 1: 底座（颜色变量注册 + 全局工具类替代品）

**Files:** `src/renderer/src/index.css`、`src/renderer/src/styles.css`

- [ ] 在 `@theme inline` 里注册：
  - `--color-bg: var(--bg)`、`--color-panel: var(--panel)`、`--color-side: var(--side)`、`--color-line: var(--line)`、`--color-select: var(--select)`、`--color-brand: var(--brand)`、`--color-text: var(--text)`、`--color-fg-muted: var(--fg-muted)`；
  - `--color-ok`、`--color-bad`、`--color-warn` 分别对应 `var(--ok)`、`var(--bad)`、`var(--warn)`。
- [ ] 全局小类（`.muted`、`.small`、`.mono`、`.spacer`、`.ok`、`.bad`、`.warn`、`.dot`、`.selectable`）先保留，在最后一个任务里清掉。
- [ ] `bun run typecheck && bun test && bunx electron-vite build` 都通过。提交 `style: register the macOS palette as Tailwind colors`。

### Task 2: 外壳、账号、MCP、设置、平台窗口

**Files:** `workbench/Workbench.tsx`、`MainWindow.tsx`、`McpPage.tsx`、`SettingsPage.tsx`、`Chrome.tsx`、`components.tsx`，以及 `styles.css` 里对应的规则：
`.workbench`、`.mode-*`、`.layout`、`.sidebar`、`.side-*`、`.content`、`.main`、`.drag-bar`、`.page*`、`.toolbar`、`.tiles`、`.tile*`、`.group*`、`.rows`、`.row*`、`.center`、`.detail*`、`.title-line`、`.stat-*`、`.chart*`、`.strip`、`.inline`、`.switch`、`.section`、`.endpoint*`、`.command`、`.table`、`.tr`、`.c-*`、`.settings`、`.chrome*`、`.address`、`.paste`、`.confirm*`、`.guide`、`.meta-line`、`.pulse`、`.badge`。

- [ ] 照上面的做法换写法。
  - 图表 `.chart` 里 SVG 元素的 `stroke`/`fill`：改成在元素上直接写类，比如 `className="stroke-brand fill-none"`。
  - `.row .name` 这种后代选择器：把宽度类直接写到子元素上。
- [ ] 打包装到 App，和改之前的截图对比：账号（全部账号、单个平台、账号详情）、MCP、设置、平台窗口（打开任意一个账号的后台页）。
- [ ] 提交 `style(shell): accounts, MCP, settings and platform windows on Tailwind + shadcn`。

### Task 3: 创作（列表、工具栏、舞台、详情、新建）

**Files:** `creation/CreationMode.tsx`、`ProjectList.tsx`、`Stage.tsx`、`Details.tsx`、`NewProject.tsx`，以及这些文件用到的 `.creation`、`.cr-*` 规则。

- [ ] 换写法。舞台的玻璃底和模糊封面背景用 `backdrop-blur-*`、`bg-[url()]` 或内联 `style` 里的 `backgroundImage`。
- [ ] 打包对比：创作列表、舞台（视频项目、图片项目）、版本条、详情页、新项目弹窗。
- [ ] 提交 `style(creation): list, stage, details and new project on Tailwind + shadcn`。

### Task 4: 创作（对话、卡片、输入框、发布）

**Files:** `creation/Chat.tsx`、`Cards.tsx`、`Composer.tsx`、`Publish.tsx`，以及剩下的 `.cr-*` 规则。

- [ ] 换写法：
  - 气泡：我的话 `bg-soft rounded-[14px] px-3 py-2`；AI 的话是正文。
  - 卡片换成 shadcn `Card`，或者等价的 Tailwind 写法。
  - `.cr-mine` 那条宽度规则（外层 `max-w-[85%]`，气泡 `max-w-full`）原样保留。之前出过一两个字就折行的 bug，就是这条规则修好的。
- [ ] 打包对比：对话（进度卡、结果卡、失败卡、收起的说明）、引用标签、输入框（附件、拖放）、发布卡片（草稿、发布中、已发布）。
- [ ] 提交 `style(creation): chat, cards, composer and publish on Tailwind + shadcn`。

### Task 5: 编程

**Files:** `coding/*.tsx`，以及 `.cv-*`、`.ct-*`、`.cd-*` 规则。xterm 自己的样式（`.xterm*`）不要动。

- [ ] 换写法，打包对比：会话树、对话页（气泡、步骤、选择题）、输入框、终端、摘要条。
- [ ] 提交 `style(coding): sessions, chat, send bar and terminal on Tailwind + shadcn`。

### Task 6: 收尾

- [ ] 用 `grep -oE 'className="[^"]*"'` 扫一遍所有 TSX，确认已经没有 `styles.css` 定义的自定义类名。`md`、`cr-bubble` 这类留给 `.md` 用的例外，要逐个列出来。
- [ ] 删掉全局小类（`.muted`、`.small`、`.spacer` 等），用到的地方换成工具类。
- [ ] `styles.css` 只剩 Global Constraints 里列的那几样，报告剩下的行数。
- [ ] 全量 `bun test`、`typecheck`，打包装好，浅色和深色各过一遍所有页面。
- [ ] 提交 `style: drop the hand-written stylesheet down to tokens, keyframes and markdown`。
