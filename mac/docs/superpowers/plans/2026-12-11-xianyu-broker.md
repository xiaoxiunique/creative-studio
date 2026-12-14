# 闲鱼中介（转卖虚拟商品）Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** fork 同款改写上架后，按每档规格的货源方式（转单 / 可重复发 / 库存）自动处理咨询和订单：转单时转问原卖家、提醒用户去原卖家付款、收到货原样转给买家并虚拟发货；有货时自己发。

**Architecture:** 纯逻辑放 `src/shared/broker.ts`（风险信号、加价、状态机、转问队列、认发货内容），持久化放 `src/main/platforms/xianyu/brokerStore.ts`（迁移 v3 四张表），运行时放 `src/main/platforms/xianyu/broker.ts`（订单轮询、履约、转问），客服 IM（`im.ts` / `imInject.ts`）加「打开某个会话」「在原商品上找卖家」两个桥能力并把「我是买家」的会话交给中介而不是自动回复。界面在闲鱼页加「中介」tab（待办、商品与货源、订单）。

**Tech Stack:** Electron + React（electron-vite）、bun test、`node:sqlite`（测试里 `bun:sqlite`）、闲鱼 mtop（`client.ts` 的 `callAs`）、bp（`bp.ts`）。

**Spec:** `docs/superpowers/specs/2026-12-11-xianyu-broker-design.md`

## Global Constraints

- 只做虚拟商品；付款永远是用户自己点，不做自动付款。
- 没被用户明确标成「可重复发」的内容，绝不发给第二个买家；默认全按一次性。
- 同一个原卖家同一时间只有一单「付款后等发货」、只有一个问题在等回复，其余排队。
- 发货内容只有纯文字才自动转；图片 / 卡片 / 认不出的进待办。
- 出问题（原卖家不发货、退款、原商品下架改价、买家退款）不自动处理、不自动退款，进待办 + 通知。
- 「买货用的号」可以是卖货号自己，也可以是另一个闲鱼号；两种都要能跑。
- 测试里绝不给真买家 / 真卖家发消息、绝不调发布 / 发货 / 下单接口；真接口只做只读验证（读订单详情、读商品）。
- 界面、日志、提醒全中文；数值 0 也写出来。
- 原卖家等回复 30 分钟、付款后等发货 15 分钟超时；订单 60 秒轮询一次；库存剩 ≤2 个提醒补货。

## Review Focus

1. 同一档两个买家几分钟内先后下单（转单）：第二单排队，第一单的货只转给第一单的买家。→ Task 6 测 `nextTransfer` 排队。
2. 「我是买家」的会话（和原卖家聊）里原卖家说的话，不能被自动回复当成买家咨询去回。→ Task 4 测 `conversationRole`。
3. 库存码只剩 1 个而买家一单买 2 件：不发半单，整单退回转单并提醒。→ Task 5 测 `planFulfillment`。
4. 原卖家付款后发来的第一条是图片 / 订单卡片 / 系统消息：不自动转，进待办。→ Task 6 测 `pickDelivery`。
5. 薯薯重启：排队中的转单、等回复的转问、已用的码都还在（存库，不在内存）。→ Task 2 测 store 重开后读回。

---

### Task 1: 只读摸底（不写产品代码）

确认三个没验证过的接口 / 页面行为，结论写进 spec 的「不确定」一节，后面的任务照结论做。

- [ ] **Step 1:** 用卖货号对一单历史卖出订单（`soldOrders` 里任取一个已完成的）调 `mtop.idle.web.trade.order.detail`（`{bizOrderId}`），找 `skuInfo` 的真实路径和格式（forkbot 说是「规格名:规格值」）。
  Expected: 记下路径；无规格商品时它是什么。
- [ ] **Step 2:** 在客服页里打开 `https://www.goofish.com/im?itemId=<某原商品>&peerUserId=<它的卖家 ID>`（卖家 ID 在 pc.detail 的 `data.sellerDO.sellerId`），看能不能直接进到和该卖家关于该商品的会话（不发任何消息）。
  Expected: 能 / 不能；不能就记下商品页「我想要」按钮的选择器作为退路。
- [ ] **Step 3:** 读一单历史订单在客服页里的样子：原卖家（或自己作为卖家）付款后自动发的消息是文字还是卡片，DOM 里怎么区分（`message-row` 下的卡片类名）。
  Expected: 记下「卡片」的判别方式，给 Task 6 的 `pickDelivery` 用。
- [ ] **Step 4:** 提交 spec 的改动：`git commit -m "docs(xianyu): broker spike findings"`

### Task 2: 数据模型和存储

**Files:**
- Create: `src/shared/broker.ts`（类型 + 后续任务的纯函数）、`src/main/platforms/xianyu/brokerStore.ts`
- Modify: `src/main/db.ts`（迁移 `v3`）、`src/shared/types.ts`（导出给界面的类型）
- Test: `test/xianyu-broker-store.test.ts`

**Interfaces — Produces:**
```ts
type SupplyMode = "transfer" | "reusable" | "stock";
interface BrokerListing { myItemId: string; accountId: string; sourceItemId: string; sourceSellerId: string; sourceSeller: string; createdAt: number }
interface BrokerSku { myItemId: string; skuKey: string; sourceSkuKey: string; mode: SupplyMode; content: string | null }   // skuKey = 规格值用 " / " 连；无规格是 ""
type OrderState = "waiting_payment" | "queued" | "paid" | "delivered" | "needs_you";
interface BrokerOrder { orderId: string; accountId: string; myItemId: string; skuKey: string; quantity: number; mode: SupplyMode; state: OrderState;
  reason: string | null; delivered: string | null; priceCent: number; costCent: number; createdAt: number; paidAt: number | null; deliveredAt: number | null }
// brokerStore.ts
saveListing(l: BrokerListing, skus: BrokerSku[]): void
listing(myItemId: string): { listing: BrokerListing; skus: BrokerSku[] } | null
listings(accountId: string): ... []
setSkuMode(myItemId: string, skuKey: string, mode: SupplyMode, content?: string | null): void
addCodes(myItemId: string, skuKey: string, codes: string[]): number           // 去重、去空行，返回新加几个
takeCodes(myItemId: string, skuKey: string, n: number, orderId: string): string[] | null  // 不够 n 个返回 null 且不动库存
stockCount(myItemId: string, skuKey: string): number
upsertOrder(o: BrokerOrder): void;  order(orderId: string): BrokerOrder | null;  orders(accountId: string, limit?: number): BrokerOrder[]
```
表：`broker_listing`、`broker_sku`（主键 myItemId+skuKey）、`broker_code`（id、myItemId、skuKey、code、orderId、usedAt；`(myItemId, skuKey, code)` 唯一）、`broker_order`（主键 orderId）、`broker_relay`（id、sellerId、buyerSession、myItemId、text、sentAt、reply、answeredAt；Task 7 用，这里只建表）。

- [ ] **Step 1:** 写测试：存 / 读回 listing 和 skus；`addCodes` 去重（`["A","A"," ","B"]` → 2）；`takeCodes(…, 2, "o1")` 返回 `["A","B"]` 且 `stockCount` 变 0；库存 1 时 `takeCodes(…, 2)` 返回 `null` 且 `stockCount` 仍 1；`upsertOrder` 后 `order()` 读回同值；同一数据库关掉再 `openDatabase` 后数据还在（Review Focus 5）。
- [ ] **Step 2:** `bun test test/xianyu-broker-store.test.ts` → FAIL（模块不存在）。
- [ ] **Step 3:** 实现迁移 `v3` 和 `brokerStore.ts`（`takeCodes` 在一个事务里先数够再标记）。
- [ ] **Step 4:** 测试 PASS；`bun test` 全绿；`bunx tsc --noEmit -p tsconfig.json` 无输出。
- [ ] **Step 5:** `git commit -m "feat(xianyu): broker store (listings, per-sku supply mode, codes, orders)"`

### Task 3: fork 上架升级（改写、改规格名、加价、风险提醒、记对应关系）

**Files:**
- Modify: `src/shared/xianyu-fork.ts`、`src/main/platforms/xianyu/fork.ts`、`src/renderer/src/XianyuFork.tsx`、`src/main/index.ts`
- Create: `src/main/platforms/xianyu/brokerSettings.ts`（kv `xianyu_broker:<accountId>`）
- Test: `test/xianyu-fork.test.ts`（追加）

**Interfaces — Produces:**
```ts
// shared/broker.ts
riskSignals(source: ForkSource): string[]          // 每条一句人话：「描述里有『永久』：…」
applyMarkup(cent: number, rule: MarkupRule): number // MarkupRule = { kind: "add"; cent: number } | { kind: "percent"; value: number }，结果取整到分
interface BrokerSettings { buyerAccountId: string | null /* null = 卖货号自己 */; markup: MarkupRule }
// main
rewriteForkCopy(account: Account, source: ForkSource): Promise<{ title: string; desc: string }>  // bp 一次性问，标题 ≤30 字
publishFork(...) 成功后 saveListing（规格按原顺序一一对应 sourceSkuKey，删掉的档不记，mode 全是 "transfer"）
IPC: "xianyuFork:rewrite"(accountId, source)、"xianyuBroker:settings"(accountId)、"xianyuBroker:saveSettings"(accountId, settings)
```
风险关键词（spec 原文）：共享、合租、破解、永久、终身、资源、网盘、概不退款、随时失效；另加「价格低于同档原价的 30%」不做（没有同类价可比），只看关键词。

- [ ] **Step 1:** 测试：`riskSignals` 对 NoteKeep 那段描述（含「虚拟商品一经售出，概不退货」——注意是「退货」不是「退款」，关键词表加「概不退」）返回 1 条；对干净描述返回 `[]`；`applyMarkup(4900, {kind:"add",cent:500})` = 5400，`applyMarkup(4900,{kind:"percent",value:20})` = 5880；ForkDraft 规格可改名后 `buildForkPayload` 带的是新名字。
- [ ] **Step 2:** FAIL。
- [ ] **Step 3:** 实现；面板：读到后显示风险提醒（黄）、「用 bp 改写」按钮、规格名可编辑、价格默认按设置加价并显示每档差价；发布成功写 listing。
- [ ] **Step 4:** PASS、全绿、tsc 干净。
- [ ] **Step 5:** `git commit -m "feat(xianyu): fork rewrites copy, renames specs, marks up prices, flags risky sources, remembers the source"`

### Task 4: 客服 IM 认会话角色、开会话

**Files:**
- Modify: `src/main/platforms/xianyu/imInject.ts`（API_VERSION 16）、`src/main/platforms/xianyu/im.ts`
- Test: `test/xianyu-im.test.ts`（追加）

**Interfaces — Produces:**
```ts
// shared/broker.ts
conversationRole(itemId: string | undefined, myItemIds: Set<string>): "seller" | "buyer" | "unknown"  // 商品是我的 → seller；有商品但不是我的 → buyer；没商品 → unknown
// 注入桥新方法
openConversation(match: string): Promise<{ ok: boolean; error?: string }>   // 点开顶栏文字含 match 的会话；等稳定
openChat(itemId: string, sellerId: string): Promise<...>                     // 按 Task 1 结论：导航 URL 或点「我想要」
// im.ts
XianyuImController.sendTo(accountId, session: string, text: string): Promise<{ ok: boolean; error?: string }>  // 先 openConversation 再 send，尊重「用户在操作不动」，忙就排队重试
XianyuImController.onBuyerSide(listener: (accountId: string, event: XianyuImEvent) => void): void  // role === "buyer" 的会话消息交给中介
open(accountId, { show, role: "seller" | "buyer" })  // buyer 角色：不自动回复、不点未读（只收原卖家消息）
```
- [ ] **Step 1:** 测试 `conversationRole`：`("1", {"1"})`→seller、`("2", {"1"})`→buyer、`(undefined, …)`→unknown；`handle()` 对 buyer 会话的消息不走 `planXianyuReply`（用假 controller 依赖注入或把判断抽成 `shouldAutoReply(role, config)` 纯函数来测，Review Focus 2）。
- [ ] **Step 2:** FAIL。
- [ ] **Step 3:** 实现；myItemIds 来自 `listXianyuItems`（在售，已有 6h 缓存）。
- [ ] **Step 4:** PASS、全绿、tsc 干净；注入脚本「语法可编译」测试仍过。
- [ ] **Step 5:** `git commit -m "feat(xianyu): IM tells buyer-side conversations apart, opens a given conversation, starts a chat on an item"`

### Task 5: 有货的履约（可重复发、库存）

**Files:**
- Create: `src/main/platforms/xianyu/broker.ts`
- Modify: `src/shared/broker.ts`、`src/main/platforms/xianyu/client.ts`（`orderSku(account, orderId)`、`consignDummy(account, orderId)`，路径按 Task 1）、`src/main/index.ts`（启动轮询）
- Test: `test/xianyu-broker.test.ts`

**Interfaces — Produces:**
```ts
// shared/broker.ts
type Fulfillment = { kind: "send"; text: string; codes: string[] } | { kind: "transfer" } | { kind: "needs_you"; reason: string };
planFulfillment(sku: BrokerSku | null, quantity: number, stock: number): Fulfillment
deliveryText(mode: SupplyMode, content: string | null, codes: string[]): string   // 多个码一行一个
// broker.ts
startBrokerPolling(): void          // 每 60 秒，对有 broker_listing 的账号读 soldOrders
handleOrder(account: Account, order: Order): Promise<void>   // 只处理 needsShipping && 商品在 broker_listing 里 && 还没记过的
```
规则：没对应的档 → needs_you「这档没对上原商品」；reusable 且有 content → send；stock 够 → send（takeCodes）；stock 不够 → transfer 并提醒补货（Review Focus 3）；transfer → Task 6。发出后 `consignDummy`，订单 state delivered，进回复记录（新种类 `deliver`）。库存发完剩 ≤2 → 通知。

- [ ] **Step 1:** 测试 `planFulfillment`：reusable+content → send；reusable 无 content → transfer；stock 3 买 2 → send 且要 2 个；stock 1 买 2 → transfer；sku null → needs_you；`deliveryText("stock", null, ["A","B"])` = `"A\nB"`。`handleOrder` 用注入的假 send / consign / store 测：同一订单第二次进来不重复发。
- [ ] **Step 2:** FAIL。
- [ ] **Step 3:** 实现（`broker.ts` 的依赖用参数注入，便于测试；真接口只在 index.ts 组装）。
- [ ] **Step 4:** PASS、全绿、tsc 干净。
- [ ] **Step 5:** `git commit -m "feat(xianyu): broker fulfils reusable and stocked specs on its own"`

### Task 6: 转单履约（去付款、收货、转给买家）

**Files:** Modify `src/shared/broker.ts`、`src/main/platforms/xianyu/broker.ts`；Test `test/xianyu-broker.test.ts`

**Interfaces — Produces:**
```ts
nextTransfer(orders: BrokerOrder[], sellerOf: (myItemId: string) => string): string | null  // 可以去付款的下一单：同一原卖家没有 paid 未交付的单，按 createdAt 最早
pickDelivery(lines: { who: "buyer" | "me" | "other"; text: string; card: boolean; at: number }[], paidAt: number):
  { kind: "text"; text: string } | { kind: "ask"; reason: string } | null   // 付款后原卖家（买家侧会话里对方 = "buyer" 方向）第一条：文字 → text；卡片/系统 → ask；没有 → null
sameDelivery(a: string, b: string): boolean  // 去空白后相同
markPaid(orderId: string): void   // 待办里「我付好了」
```
流程：transfer 订单进 `queued`；`nextTransfer` 选中的变 `waiting_payment` → 通知 + 待办「去付款」（打开原商品页，Task 4 的 `openChat`/商品页）；用户点「我付好了」→ `paid`；监听买家侧会话（`onBuyerSide`），`pickDelivery` 得到文字 → `sendTo` 买家会话 + `consignDummy` → `delivered`；得到 ask → `needs_you`；paid 后 15 分钟没货 → 通知 + 给买家发「在处理，稍等」（一次）。交付后这一档仍是 transfer → 待办「分类」；同档上一次交付内容 `sameDelivery` → 待办文案带「两次一样，可能能重复发」。

- [ ] **Step 1:** 测试：两单同一原卖家，第一单 paid 未交付时 `nextTransfer` 返回 null，交付后返回第二单（Review Focus 1）；`pickDelivery` 对「付款前的文字」忽略、对付款后第一条卡片返回 ask、对付款后系统消息后跟文字返回 ask（第一条是系统消息就不猜，Review Focus 4）、对文字返回 text；`sameDelivery(" a\n", "a")` true。
- [ ] **Step 2:** FAIL。
- [ ] **Step 3:** 实现。
- [ ] **Step 4:** PASS、全绿、tsc 干净。
- [ ] **Step 5:** `git commit -m "feat(xianyu): transfer orders — pay at the source, forward what the source sends, mark shipped"`

### Task 7: 转问原卖家

**Files:** Modify `src/shared/broker.ts`、`src/main/platforms/xianyu/broker.ts`、`src/main/platforms/xianyu/im.ts`（`askSeller` 分流）；Test `test/xianyu-broker.test.ts`

**Interfaces — Produces:**
```ts
class RelayQueue {           // 存 Task 2 建的 broker_relay 表，按原卖家
  enqueue(sellerId: string, q: { buyerSession: string; myItemId: string; text: string }, now: number): void
  head(sellerId: string): RelayItem | null
  answer(sellerId: string, reply: string, now: number): RelayItem | null   // 给队首配上回复并出队
  expired(now: number): RelayItem[]                                         // 发出 30 分钟没回的队首
}
appendSourceQa(profile: string, question: string, answer: string): string   // 资料末尾「问过原卖家的」一段，追加「- 买家：… 原卖家：…」
```
分流：`[问卖家]` 时，这一档是 transfer 且有 listing → 入队（队首就立刻发给原卖家，原样），买家那边照旧「稍等」；有货的档 → 现有通知用户。原卖家在买家侧会话的回复 → `answer` → bp 改写成用户口吻 → `sendTo` 买家 → `appendSourceQa` 写回商品资料 → 下一个出队。超时 → 通知用户。回复记录新种类：`relay_ask`、`relay_reply`、`relay_forward`。

- [ ] **Step 1:** 测试：两个买家先后问同一原卖家，只有队首被发出、`answer` 配给队首、之后第二个成为队首；`expired` 只返回发出超过 30 分钟的；`appendSourceQa` 第一次加标题、第二次只追加一行。
- [ ] **Step 2–4:** FAIL → 实现 → PASS、全绿、tsc 干净。
- [ ] **Step 5:** `git commit -m "feat(xianyu): relay unanswered questions to the source seller, one at a time"`

### Task 8: 中介 tab（待办、商品与货源、订单）+ 设置

**Files:** Create `src/renderer/src/XianyuBroker.tsx`；Modify `src/renderer/src/XianyuMode.tsx`（tab「中介」）、`src/main/index.ts`（IPC）

**Interfaces — Consumes:** Task 2–7 的 store / 动作。**Produces IPC:** `xianyuBroker:overview(accountId)` → `{ todos: BrokerTodo[]; listings; orders }`，`xianyuBroker:setMode`、`addCodes`、`markPaid`、`classify(orderId, "reusable"|"once"|"unsure")`、`openSource(orderId)`。
`BrokerTodo = { kind: "pay" | "classify" | "needs_you" | "relay_timeout" | "low_stock"; orderId?: string; myItemId?: string; text: string; at: number }`

- [ ] **Step 1:** 纯函数 `brokerTodos(orders, listings, relayExpired, stock)` 的测试：每种 kind 各一条输入 → 对应一条待办，按时间排。
- [ ] **Step 2–4:** FAIL → 实现函数和界面（待办在最上，标黄的数字也进左栏状态卡；商品列表逐档显示货源方式、库存数、粘贴码、设可重复发内容；订单列表显示卖价 / 成本 / 利润；设置卡：买货用的号（下拉：卖货号自己 / 其它闲鱼号）、加价规则）→ PASS。
- [ ] **Step 5:** 构建、装到 /Applications（确认附近没有发布在跑），CDP 截图中介 tab，看三块都渲染、空状态写清「0」。
- [ ] **Step 6:** `git commit -m "feat(xianyu): 中介 tab — todos, supply per spec, orders, settings"`

### Task 9: 给以后手机工作台的只读接口

**Files:** Modify `src/main/mcp/server.ts`（新路由 `GET /xianyu/broker?accountId=`，沿用 MCP 令牌鉴权）；Test `test/xianyu-broker.test.ts`

- [ ] **Step 1:** 测试路由处理函数：无令牌 401；有令牌返回 `{ todos, orders }`，订单里**不含**发出去的码原文（`delivered` 只给是否有、长度）。
- [ ] **Step 2–4:** FAIL → 实现 → PASS、全绿。
- [ ] **Step 5:** README 闲鱼一节加「中介」说明；`git commit -m "feat(xianyu): read-only broker endpoint for a phone workbench later"`

### Task 10: 真机走查（用户在场）

- [ ] 用户 fork 一个便宜的虚拟商品上架，自己用另一个号拍下（或等真实订单）。
- [ ] 走完：订单被认出 → 待办「去付款」→ 用户付款点「我付好了」→ 原卖家发货被转给买家 → 虚拟发货 → 分类待办。
- [ ] 每一步对照回复记录和订单记录；问题记下来修。
