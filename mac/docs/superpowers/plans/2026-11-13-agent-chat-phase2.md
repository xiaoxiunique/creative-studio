# 编程聊天 · 阶段二：shushu 聊天界面（移植 Orca 组件）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** shushu 的编程 tab 换成自己的聊天界面：左边 amux 的 chat 会话列表（可新建），右边对话（流式文本、思考、工具卡片、diff、提问卡片、排队 / steer / 图片、停止），数据来自阶段一的 `/api/chat/*`；DSH 方案删除。

**Architecture:** 渲染层 `src/renderer/src/coding/chat/`：`api.ts`（HTTP 走现有 `request()`，WS 用 `amuxConfig()` 拼地址）+ 纯函数（item 归并、行分组、diff 解析、提问答案、按键）+ 组件。组件从 Orca（MIT）复制后改写：保留结构、样式和交互，依赖换成本地（文案直接写中文，`cn` 用本项目的，数据读阶段一的 Item）。

**Tech Stack:** React 19、Tailwind v4、radix-ui、lucide-react、react-markdown + remark-gfm；测试 `bun test`（纯函数）。

**Spec:** `opc/docs/superpowers/specs/2026-11-13-agent-chat-design.md`（Item 模型和接口以它为准；阶段一已上线：`/api/chat/sessions`、`/send`、`/abort`、`/answer`、`/queue/remove`、`/api/chat/ws?session=`）

## Global Constraints

- 没有审批：不移植审批卡片。
- 只有中文文案；不引入 i18n、zustand、shiki（代码块不做语法高亮）、虚拟列表。
- 从 Orca 复制的文件头加一行 `// Adapted from stablyai/orca (MIT) <原路径>`，并在 `src/renderer/src/coding/chat/ORCA-LICENSE` 放 Orca 的 MIT 全文（Copyright (c) 2026 Lovecast Inc.）。
- Item / ChatSession 字段名照 amux 的 JSON（camelCase：`kind`、`toolKind`、`turnId`、`clientId`…）。
- 工作区里有别的会话未提交的改动（今日头条平台等）：只暂存本计划的文件；打包会带上它们（已知，照旧）。
- 提交：Conventional Commits，英文描述，不加任何 AI 署名。
- 打包安装前确认没有发布在进行（看 amux 的 publications / ops posting），用 `osascript quit` + `ditto` + `open -a`。

## Review Focus

- 流式过程中同一个 assistant item 每秒几十次更新：只重绘这一行，滚动跟随不抖（Task 1 `reduce_replaces_in_place` + Task 7 手动检查）。
- WS 断开（amux 重启）：自动重连并以新 snapshot 覆盖，不重复显示（Task 1 `snapshot_replaces_everything`）。
- 一轮很多工具（几十个）：折叠成一行摘要，展开后逐条（Task 3 `run_sentence_counts_kinds`）。
- 提问多选、未选就提交：确认按钮不可用（Task 5 `answers_need_every_question`）。
- 会话 `stopped`（进程不在）：输入框照常可发（amux 会 `--resume` 拉起），停止按钮隐藏（Task 6 `composer_actions`）。

---

### Task 1: 数据层（api + item 归并）

**Files:**
- Create: `src/renderer/src/coding/chat/types.ts`（照 spec 的 Item / ChatSession / ChatStatus 写 TS 类型）
- Create: `src/renderer/src/coding/chat/api.ts`
- Create: `src/renderer/src/coding/chat/state.ts`（纯函数）
- Create: `src/renderer/src/coding/chat/useChat.ts`（hooks）
- Test: `test/chat-state.test.ts`

**Interfaces:**
- Produces:
  - `api.ts`：`listSessions(): Promise<ChatSession[]>`、`createSession(cwd: string, title?: string): Promise<ChatSession>`（agent 固定 `"bp"`）、`deleteSession(id)`、`send(id, text, images: string[], mode: "auto"|"steer"|"queue", clientId: string)`、`abort(id)`、`answer(id, questionId, answers: string[][])`、`withdraw(id, clientId)`、`chatWsUrl(cfg: AmuxConfig, session?: string): string`
  - `state.ts`：`type ChatState = { session: ChatSession | null; items: Item[] }`；`type Frame = {type:"snapshot", session, items} | {type:"item", session: string, item: Item} | {type:"session", session: ChatSession} | {type:"removed", session: string}`；`reduce(s: ChatState, f: Frame): ChatState`（snapshot 整体替换；item 按 id 原位替换、新的追加；session 只更新同 id 的）；`reduceList(list: ChatSession[], f: Frame | {type:"sessions", sessions: ChatSession[]}): ChatSession[]`（按 `updatedAt` 倒序）
  - `useChat.ts`：`useChatSessions(): { sessions: ChatSession[]; connected: boolean }`、`useChatSession(id: string | null): ChatState & { connected: boolean }`（用现有 `amuxSocket.ts` 的重连封装）

- [ ] **Step 1: 写失败的测试** `test/chat-state.test.ts`：`snapshot_replaces_everything`（先有旧 items，再来 snapshot → 只剩新的）、`reduce_replaces_in_place`（同 id 更新位置不变、新 id 追加在末尾）、`session_frame_updates_only_its_own`、`list_orders_by_updated_and_drops_removed`
- [ ] **Step 2: 跑测试确认失败** — Run: `bun test test/chat-state.test.ts`，Expected: FAIL（模块不存在）
- [ ] **Step 3: 实现 types / state / api / useChat**
- [ ] **Step 4: 跑测试确认通过** — Run: `bun test test/chat-state.test.ts && bun run typecheck`，Expected: PASS
- [ ] **Step 5: 提交** — `feat(chat): amux chat API, socket hooks and item reducer`

### Task 2: diff 解析 + DiffCard（移植）

**Files:**
- Create: `src/renderer/src/coding/chat/diff.ts`（改写自 Orca `src/shared/native-chat/tools/native-chat-unified-patch.ts` + `native-chat-edit-patch-files.ts` + `native-chat-edit-model.ts`）
- Create: `src/renderer/src/coding/chat/DiffCard.tsx`（改写自 `tools/diffs/NativeChatDiffCard.tsx` + `NativeChatDiffView.tsx` + `right-sidebar/.../diff-line-counts.tsx`）
- Create: `src/renderer/src/coding/chat/ORCA-LICENSE`
- Test: `test/chat-diff.test.ts`

**Interfaces:**
- Produces: `type EditLine = { kind: "context"|"add"|"del"|"gap"; text: string; oldLineNumber: number|null; newLineNumber: number|null }`；`type EditFile = { path: string; changeKind: "added"|"deleted"|"edited"; lines: EditLine[]; added: number; removed: number }`；`parseUnifiedDiff(diff: string, path: string): EditFile`；`<DiffCard file={EditFile} />`（可折叠，标题 = 动词 + 文件名 + `+a -r`，展开是带行号的增删行，复制按钮复制原 diff）

- [ ] **Step 1: 测试** `diff_counts_and_line_numbers`（`@@ -3,2 +3,3 @@` 一删两增 → added 2、removed 1，新行号从 3 起）、`multiple_hunks_get_a_gap_line`、`new_file_is_added`（`@@ -0,0 +1,2 @@` → changeKind added）
- [ ] **Step 2: 确认失败** — `bun test test/chat-diff.test.ts`
- [ ] **Step 3: 实现 diff.ts，移植 DiffCard**
- [ ] **Step 4: 确认通过** — `bun test test/chat-diff.test.ts && bun run typecheck`
- [ ] **Step 5: 提交** — `feat(chat): unified diff parsing and the diff card, adapted from Orca`

### Task 3: 工具卡片（移植 ToolLine / ToolRun）

**Files:**
- Create: `src/renderer/src/coding/chat/tools.ts`（纯函数）
- Create: `src/renderer/src/coding/chat/ToolLine.tsx`（改写自 `tools/lines/NativeChatToolLine.tsx`、`NativeChatToolIcon.tsx`、`NativeChatToolOutput.tsx`、`NativeChatToolFileTarget.tsx`）
- Create: `src/renderer/src/coding/chat/ToolRun.tsx`（改写自 `tools/runs/NativeChatToolRun.tsx` + `NativeChatToolRunMemberList.tsx`，删子 agent / 后台任务 / 浏览器分支）
- Create: `src/renderer/src/coding/chat/Expandable.tsx`（改写自 `messages/disclosure/NativeChatExpandable.tsx`，用 radix Collapsible）
- Test: `test/chat-tools.test.ts`

**Interfaces:**
- Consumes: Task 1 `Item`；Task 2 `parseUnifiedDiff`、`DiffCard`
- Produces: `toolVerb(kind: ToolKind, status: ToolState): string`（running/ok/error 三态中文：如 shell「正在运行」「运行了」「运行失败」，read「正在读取」「读取了」「读取失败」，edit「正在编辑」「编辑了」「编辑失败」，write「正在写入」「写入了」「写入失败」，search「正在搜索」「搜索了」「搜索失败」，web「正在访问」「访问了」「访问失败」，其他「正在调用」「调用了」「调用失败」）；`runSentence(tools: ToolItem[]): string`（如「运行了 3 个命令，读取了 2 个文件」，失败的另计「1 个失败」，有运行中的以「正在…」开头）；`<ToolLine item />`（图标 + 动词 + title + detail，可展开看 output；edit/write 有 diff 时展开为 `DiffCard`）；`<ToolRun items />`（一串连续工具折叠成一行 `runSentence`，展开逐条 ToolLine；有运行中的工具时默认展开最后一条）

- [ ] **Step 1: 测试** `run_sentence_counts_kinds`、`running_run_starts_with_verb_in_progress`、`failed_tools_are_counted`、`tool_verb_per_state`
- [ ] **Step 2: 确认失败**
- [ ] **Step 3: 实现 tools.ts，移植组件**
- [ ] **Step 4: 确认通过** — `bun test test/chat-tools.test.ts && bun run typecheck`
- [ ] **Step 5: 提交** — `feat(chat): tool lines and runs, adapted from Orca`

### Task 4: 消息行（用户、回答、思考、提示、轮次）

**Files:**
- Create: `src/renderer/src/coding/chat/rows.ts`（纯函数：items → 行）
- Create: `src/renderer/src/coding/chat/MessageRows.tsx`：`UserRow`（气泡 + 图片缩略图，`queued` 显示「排队中」+撤回按钮，`withdrawn` 显示删除线「已撤回」）、`AssistantRow`（react-markdown + remark-gfm，代码块用 `CodeBlock`，复制按钮）、`ReasoningRow`（改写自 `messages/reasoning/NativeChatReasoningRow.tsx`，流式时显示「思考中」，结束后折叠「思考了 N 秒」，没有时长就「思考过程」）、`NoticeRow`、`TurnFooter`（done：用时 + token；aborted「已停止」；error 显示错误）
- Create: `src/renderer/src/coding/chat/CodeBlock.tsx`、`CopyButton.tsx`（改写自 `markdown/code/NativeChatCodeBlock.tsx`、`messages/actions/NativeChatCopyButton.tsx`，复制用 `navigator.clipboard`）
- Test: `test/chat-rows.test.ts`

**Interfaces:**
- Consumes: Task 1 `Item`；Task 3 `ToolRun`
- Produces: `type Row = {kind:"user", item} | {kind:"assistant", item} | {kind:"tools", items: ToolItem[]} | {kind:"question", item} | {kind:"notice", item} | {kind:"turn", item}`；`toRows(items: Item[]): Row[]`（连续的 tool item 合成一个 `tools` 行；assistant 只有 thinking 时仍出一行（显示思考）；空的 assistant（text、thinking 都空）不出行；turn 行放在它那一轮最后）

- [ ] **Step 1: 测试** `consecutive_tools_make_one_row`、`empty_assistant_is_skipped`、`turn_footer_comes_last_in_its_turn`、`withdrawn_user_stays_visible`
- [ ] **Step 2–4: 失败 → 实现 → 通过**（`bun test test/chat-rows.test.ts && bun run typecheck`）
- [ ] **Step 5: 提交** — `feat(chat): message rows — user, answer, thinking, notices, turn footer`

### Task 5: 提问卡片（移植 QuestionCard）

**Files:**
- Create: `src/renderer/src/coding/chat/question.ts`（纯函数）
- Create: `src/renderer/src/coding/chat/QuestionCard.tsx`（改写自 `prompts/NativeChatQuestionCard.tsx`、`NativeChatQuestionOption.tsx`、`NativeChatQuestionConfirmButton.tsx`、`NativeChatQuestionText.tsx`、`use-native-chat-question-keys.ts`、`use-native-chat-question-auto-advance.ts`；ImeTextarea 换成本项目 `Textarea`）
- Test: `test/chat-question.test.ts`

**Interfaces:**
- Consumes: Task 1 `answer()`；Item `question.questions` = `[{question, header?, options:[{label, description?}], multiple?}]`
- Produces: `type Selection = { indices: number[]; other?: string }`；`answersFrom(questions, selections: Selection[]): string[][] | null`（每题选中的 label，填了「其他」就用那段文字；有一题没选返回 null）；`<QuestionCard item onAnswer={(answers: string[][]) => void} />`（单选点了就进下一题，多选要确认；数字键选项、↑↓ 移动、Enter 确认；已回答显示选了什么、不可再点）

- [ ] **Step 1: 测试** `single_choice_maps_to_labels`、`multiple_keeps_order`、`other_text_wins`、`answers_need_every_question`
- [ ] **Step 2–4: 失败 → 实现 → 通过**
- [ ] **Step 5: 提交** — `feat(chat): question card, adapted from Orca`

### Task 6: 输入框（排队 / steer / 图片 / 停止）

**Files:**
- Create: `src/renderer/src/coding/chat/composer.ts`（纯函数）
- Create: `src/renderer/src/coding/chat/Composer.tsx`（textarea；粘贴 / 拖入图片用现有 `files.ts` 的 `localPathOf`、`pastedFiles`，缩略图一排；发送 / 停止按钮）
- Test: `test/chat-composer.test.ts`

**Interfaces:**
- Consumes: Task 1 `send`、`abort`
- Produces: `type KeyAction = "send" | "send-alternate" | "stop" | "newline" | null`；`keyAction(e: {key, shiftKey, metaKey, ctrlKey, isComposing}): KeyAction`（Enter 发；Shift+Enter 换行；⌘/Ctrl+Enter 反着来；Esc 停；输入法组字中一律 null）；`sendMode(busy: boolean, alternate: boolean): "auto" | "steer" | "queue"`（空闲 auto；忙时默认 queue，反着来是 steer）；`composerActions(status: ChatStatus, hasText: boolean): { canSend: boolean; showStop: boolean }`（stopped 也能发；running / waiting 才显示停止）

- [ ] **Step 1: 测试** `enter_sends_shift_enter_breaks`、`ime_composing_does_nothing`、`busy_default_queues_alternate_steers`、`composer_actions`
- [ ] **Step 2–4: 失败 → 实现 → 通过**
- [ ] **Step 5: 提交** — `feat(chat): composer with queue, steer, images and stop`

### Task 7: 拼装 ChatMode，替换 DSH

**Files:**
- Create: `src/renderer/src/coding/chat/ChatView.tsx`（顶栏标题 + 状态；行列表，跟随到底（改写自 `viewport/scroll/native-chat-autoscroll.ts`），用户往上翻时不抢滚动；待答问题放在输入框上方；Composer）
- Create: `src/renderer/src/coding/chat/SessionList.tsx`（按 cwd 分组，标题 + 状态点 + 相对时间；「新会话」：选目录（`invoke` 现有的目录选择 IPC 没有就用 `<input>` 填路径 + 最近用过的 cwd 列表）→ `createSession`；右键删除（确认））
- Create: `src/renderer/src/coding/chat/ChatMode.tsx`（左列表右对话；顶栏右边保留「原来的界面」切换，同现在 DshMode 的做法，存 `localStorage`）
- Modify: `src/renderer/src/workbench/Workbench.tsx`（`DshMode` → `ChatMode`）
- Delete: `src/renderer/src/coding/DshMode.tsx`、`src/main/dsh.ts`、`resources/dsh-amux-bridge/`、`test/dsh-amux-map.test.ts`；`src/main/index.ts` 去掉 `dsh:*` IPC、`stopDsh` 和 `webviewTag`；`src/main/browser/windows.ts` 的 `webPreferences` 合并保留（无害）
- Test: 现有全部 `bun test` + `bun run typecheck` + `bun run build`

- [ ] **Step 1: 实现并接上；删除 DSH 文件**
- [ ] **Step 2: 验证** — Run: `bun test && bun run typecheck && bun run build`，Expected: 全部通过、无 `dsh` 残留（`grep -rn "dsh" src test` 只剩无关的）
- [ ] **Step 3: 提交** — `feat(coding): own chat view on amux chat sessions; drop the DSH view`

### Task 8: 打包、安装、在 App 里验证

- [ ] **Step 1:** `bun run dist`；确认无发布在进行；替换 `/Applications/薯薯桌面版.app` 并 `open`
- [ ] **Step 2:** 经 CDP（9240）切到编程 tab 截图：会话列表、新建会话（`~/.bp/tmp/chat-ui`）、发一条让 bp 写文件再读的消息 → 看到流式回答、工具卡片、diff；忙时再发一条看到「排队中」→ 停止 → 「已撤回」
- [ ] **Step 3:** 记录：已安装的 bp 仍是旧版（没有 session_info / 提问），所以提问卡片和 resume 要等 bp 装新版后才有；这一点写进最终汇报
