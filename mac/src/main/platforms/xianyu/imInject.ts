import { newTailStart } from "@shared/xianyu-tail";
import { readReceiptReply } from "@shared/xianyu-read-receipt";

/// 注入到官方闲鱼 IM 页面（goofish.com/im）的桥。主进程用 executeJavaScript 运行，不依赖 preload。
/// 页面结构（2026-12 看过）：消息行 [class*=message-row]，买家的气泡 [class*=message-text-left]，我方的 [class*=message-text-right]；
/// 顶栏 [class*=message-topbar] 是对方昵称；左侧会话 [class*=conversation-item]，头像上的 ant-badge 是未读数；
/// 输入框在 [class*=sendbox] 里的 textarea，发送按钮文字是「发 送」（中间有空格）。
/// 页面只渲染正打开的那个会话，所以别的会话来了消息，要先点开它（openUnread）才读得到。
/// 每条买家消息带上它前面最近 20 条聊天（context），问 bp 时补上 bp 没看过的部分；
/// 我方新出现的消息也报（direction = "out"），主进程用来认出卖家自己回了；
/// 还带上这个会话挂的商品 ID（聊天区里的商品链接 item?id=…），bp 按商品拿资料。
/// 对方发的模板卡片（msg-text-card，比如自动欢迎语、自动发货卡）DOM 里读不出字，报成 card: true、文字「[卡片]」。
/// 暴露 window.__shushuXianyuIM：drain() / state() / openUnread() / send(text, conversation) / openConversation(title) /
/// openChat(itemId, peerId) / rescan() / stop()。会话页侧栏的 personal?userId= 是对方的用户 ID（peerId），
/// 中介按「商品 + 对方」导航到 im?itemId=&peerUserId= 打开会话（隐藏窗口里会话列表只渲染骨架，按名字找不到）。
/// 点开会话不给对方发「已读」（见 shared/xianyu-read-receipt.ts）：买家看到的已读只来自你自己在手机上看。
export const XIANYU_IM_INJECT = String.raw`
(() => {
  const API_VERSION = 19;
  const old = window.__shushuXianyuIM;
  if (old && old.version === API_VERSION) return { version: API_VERSION, reused: true };
  if (old && typeof old.stop === "function") old.stop();

  const newTailStart = ${newTailStart.toString()};
  const readReceiptReply = ${readReceiptReply.toString()};

  // WebSocket.send 只包一次（重新注入不再包）；拦下的已读帧回页面一个假的成功
  if (!WebSocket.prototype.__shushuNoRead) {
    const rawSend = WebSocket.prototype.send;
    WebSocket.prototype.send = function (data) {
      const reply = typeof data === "string" ? readReceiptReply(data, Date.now()) : null;
      if (reply === null) return rawSend.apply(this, arguments);
      setTimeout(() => this.dispatchEvent(new MessageEvent("message", { data: reply })), 20);
    };
    WebSocket.prototype.__shushuNoRead = true;
  }

  const MAX_QUEUE = 100;
  const SETTLE_MS = 1200;
  const USER_IDLE_MS = 20000;
  const queue = [];
  const timers = [];
  let observer = null;
  let scheduled = null;
  let sequence = 0;
  let conversation = "";
  let snapshot = [];
  let settling = false;
  let settleSince = 0;
  let settleUntil = 0;
  let settleSig = "";
  let pendingUnread = 0;
  let sending = false;
  let lastUserInput = 0;

  const normalize = (value) => String(value == null ? "" : value).replace(/\s+/g, " ").trim();
  const textOf = (element) => normalize(element ? element.innerText || element.textContent || "" : "");
  const visible = (element) => {
    if (!element || !element.isConnected) return false;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const topbar = () => document.querySelector('[class*="message-topbar"]');
  /** 页头右上角：登录了是昵称，没登录是「登录」两个字（这时会话列表是空的，自动回复等于停了） */
  const loggedOut = () => {
    const nick = document.querySelector('[class*="user-order-container"] [class*="nick"]');
    return Boolean(nick && normalize(nick.textContent) === "登录");
  };
  /** 对方昵称（顶栏第一行） */
  const title = () => {
    const bar = topbar();
    if (!bar) return "";
    return textOf(bar.querySelector('[class*="text1"]')) || normalize((bar.innerText || "").split("\n")[0]);
  };
  /** 这个会话挂的商品 ID；系统号这类没有商品的是 "" */
  const itemId = () => {
    const link = document.querySelector('[class*="chat-main"] a[href*="item?id="]');
    const match = link && /[?&]id=(\d+)/.exec(link.href);
    return match ? match[1] : "";
  };
  /** 会话的键：顶栏整段文字（昵称 + 打码的闲鱼号）+ 商品 ID；同一个买家问两个商品是两个会话 */
  const conversationKey = () => {
    const bar = topbar();
    if (!bar) return "";
    const item = itemId();
    return textOf(bar).slice(0, 200) + (item ? "#" + item : "");
  };

  const messages = () => {
    const pick = (scope) => document.querySelectorAll(scope + ' [class*="message-row"], ' + scope + ' [class*="msg-text-card"]');
    let rows = pick("#msg-list-container");
    if (!rows.length) rows = pick('[class*="chat-main"]');
    const list = [];
    for (const row of rows) {
      if (!row.matches('[class*="message-row"]')) {
        // 卡片：在 message-row 里面的由那一行管；单独的一张算对方发来的
        if (!row.closest('[class*="message-row"]')) list.push({ dir: "in", system: true, card: true, text: "[卡片]" });
        continue;
      }
      const left = row.querySelector('[class*="message-text-left"]');
      const right = row.querySelector('[class*="message-text-right"]');
      if (left || right) {
        const text = textOf(left || right);
        if (text) list.push({ dir: left ? "in" : "out", system: false, text });
        // 只有图片的气泡（二维码、截图）：读不出字，报成卡片，中介不会跳过它去认后面的话
        else if (row.querySelector("img")) list.push({ dir: left ? "in" : "out", system: true, card: true, text: "[图片]" });
        continue;
      }
      // 没有左右气泡的行当系统消息（订单状态、卡片）
      const text = textOf(row);
      if (text && text.length <= 500) list.push({ dir: "in", system: true, text });
      else if (!text && row.querySelector("img")) list.push({ dir: "in", system: true, card: true, text: "[图片]" });
    }
    return list;
  };
  const keyOf = (m) => (m.system ? "sys" : m.card ? "card" : m.dir) + ":" + m.text;

  const push = (m, list, index) => {
    const first = !m.system && !list.slice(0, index).some((x) => x.dir === "out" && !x.system);
    const context = list.slice(Math.max(0, index - 20), index).map((x) => ({
      who: x.system ? "other" : x.dir === "in" ? "buyer" : "me",
      text: x.text.slice(0, 300),
    }));
    queue.push({
      id: Date.now().toString(36) + "-" + (++sequence).toString(36),
      sessionKey: conversation,
      direction: m.dir === "out" ? "out" : "in",
      text: m.text,
      at: Date.now(),
      source: "dom",
      system: m.system,
      card: m.card === true,
      first,
      context,
      itemId: itemId() || undefined,
      peerId: peerId() || undefined,
    });
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
  };

  const scan = () => {
    scheduled = null;
    try {
      const key = conversationKey();
      if (!key) {
        conversation = "";
        return;
      }
      const list = messages();
      const keys = list.map(keyOf);
      const now = Date.now();
      // 换了会话：等列表稳定下来（SETTLE_MS 内不变）再记基线，历史消息不回；
      // 是我们为了未读点开的，基线里末尾那几条买家消息（未读数）照样回
      if (key !== conversation) {
        conversation = key;
        settling = true;
        settleSince = now;
        settleUntil = now + SETTLE_MS;
        settleSig = keys.join("\n");
        snapshot = [];
        return;
      }
      if (settling) {
        const sig = keys.join("\n");
        if (sig !== settleSig) {
          settleSig = sig;
          settleUntil = now + SETTLE_MS;
        }
        if (now < settleUntil || (keys.length === 0 && now - settleSince < 6000)) return;
        settling = false;
        snapshot = keys;
        let run = 0;
        for (let i = list.length - 1; i >= 0 && list[i].dir === "in" && !list[i].system; i--) run++;
        const take = Math.min(pendingUnread, run);
        for (let i = list.length - take; i < list.length; i++) push(list[i], list, i);
        pendingUnread = 0;
        return;
      }
      const start = newTailStart(snapshot, keys);
      // 我方的新消息也报上去：不是自动回复发的，就是卖家自己回的，主进程据此让开
      for (let i = start; i < list.length; i++) push(list[i], list, i);
      snapshot = keys;
    } catch {
      // 页面正在重绘，下次再扫
    }
  };

  const schedule = () => {
    if (!scheduled) scheduled = setTimeout(scan, 250);
  };

  const unreadItems = () => {
    const list = [];
    for (const item of document.querySelectorAll('[class*="conversation-item"]')) {
      const badge = item.querySelector(".ant-badge-count, .ant-badge-dot");
      if (!badge || !visible(badge)) continue;
      const count = badge.classList.contains("ant-badge-dot") ? 1 : parseInt(textOf(badge), 10) || 1;
      // innerText 第一行可能是角标里的数字，跳过纯数字的行
      const name = (item.innerText || "").split("\n").map(normalize).find((line) => line && !/^\d+\+?$/.test(line)) || "";
      list.push({ item, count, title: name });
    }
    return list;
  };

  const composer = () => {
    const box = document.querySelector('[class*="sendbox"]');
    const input = (box && box.querySelector("textarea")) || document.querySelector('[class*="chat-main"] textarea');
    return input && visible(input) ? input : null;
  };

  const sendButton = () => {
    const box = document.querySelector('[class*="sendbox"]') || document;
    return Array.from(box.querySelectorAll("button")).find((button) => /发\s*送|send/i.test(textOf(button))) || null;
  };

  const setComposer = (input, text) => {
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    if (setter) setter.call(input, text);
    else input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  /** 发到当前会话；expected 给了就先核对当前会话还是不是它，不是就不发（不会发错人） */
  const send = async (text, expected) => {
    const value = String(text == null ? "" : text).trim();
    if (!value) return { ok: false, error: "回复内容为空" };
    if (expected && conversationKey() !== expected) return { ok: false, skipped: true, error: "已经切到别的会话" };
    if (sending) return { ok: false, error: "上一条还在发" };
    const input = composer();
    if (!input) return { ok: false, error: "找不到输入框" };
    const typed = normalize(input.value);
    if (typed && typed !== normalize(value)) return { ok: false, skipped: true, error: "输入框里有没发出去的字（有人在打字）" };
    sending = true;
    try {
      setComposer(input, value);
      await sleep(80);
      const button = sendButton();
      if (button && !button.disabled) button.click();
      else {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      }
      for (let waited = 0; waited < 3000; waited += 150) {
        await sleep(150);
        if (!normalize(composer()?.value)) return { ok: true };
      }
      setComposer(input, "");
      return { ok: false, error: "点了发送，但输入框里的字没发出去" };
    } finally {
      sending = false;
    }
  };

  /** 点开第一个有未读的会话。有人在用这个窗口、正在发、还在等列表稳定时不动 */
  const openUnread = () => {
    if (sending || settling) return { opened: false, reason: "busy" };
    if (Date.now() - lastUserInput < USER_IDLE_MS) return { opened: false, reason: "user" };
    if (normalize(composer()?.value)) return { opened: false, reason: "typing" };
    const next = unreadItems()[0];
    if (!next) return { opened: false, reason: "none" };
    pendingUnread = next.count;
    (next.item.querySelector(".ant-dropdown-trigger") || next.item).click();
    return { opened: true, title: next.title, count: next.count };
  };

  /** 对方的用户 ID：会话里对方主页的链接 */
  const peerId = () => {
    const link = document.querySelector('[class*="chat-main"] a[href*="personal?userId="], [class*="message-topbar"] a[href*="personal?userId="]');
    const match = link && /userId=(\d+)/.exec(link.href);
    return match ? match[1] : "";
  };

  /** 打开和某人关于某商品的会话（中介：转给买家、找原卖家）：导航到聊天地址，页面会重载，桥由主进程重新注入 */
  const openChat = (item, seller) => {
    if (sending || Date.now() - lastUserInput < USER_IDLE_MS || normalize(composer()?.value)) return { ok: false, busy: true, error: "有人在用客服窗口" };
    if (!/^\d+$/.test(String(item)) || !/^\d+$/.test(String(seller))) return { ok: false, error: "商品 / 卖家 ID 不对" };
    location.href = "https://www.goofish.com/im?itemId=" + item + "&peerUserId=" + seller;
    return { ok: true };
  };

  const onUserInput = (event) => {
    if (event.isTrusted) lastUserInput = Date.now();
  };

  const start = () => {
    if (!document.body) {
      timers.push(setTimeout(start, 300));
      return;
    }
    observer = new MutationObserver(schedule);
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
    timers.push(setInterval(scan, 1000));
    for (const type of ["keydown", "mousedown", "wheel"]) window.addEventListener(type, onUserInput, true);
    scan();
  };

  const stop = () => {
    if (observer) observer.disconnect();
    if (scheduled) clearTimeout(scheduled);
    for (const timer of timers) {
      clearTimeout(timer);
      clearInterval(timer);
    }
    for (const type of ["keydown", "mousedown", "wheel"]) window.removeEventListener(type, onUserInput, true);
  };

  window.__shushuXianyuIM = {
    version: API_VERSION,
    drain: () => queue.splice(0, queue.length),
    state: () => ({
      url: location.href,
      conversation: title(),
      conversationKey: conversationKey(),
      itemId: itemId(),
      peerId: peerId(),
      unread: unreadItems().length,
      messages: snapshot.length,
      loggedOut: loggedOut(),
      online: navigator.onLine,
      ready: Boolean(composer()),
      settling,
    }),
    openUnread,
    openChat,
    /** 当前会话的消息（旧 → 新）：中介认原卖家发来的货 */
    lines: () => messages().map((m) => ({ dir: m.dir, text: m.text, card: m.card === true, system: m.system === true })),
    send,
    rescan: scan,
    stop,
  };
  start();
  return { version: API_VERSION, reused: false };
})();
`;
