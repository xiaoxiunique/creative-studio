import { ports, type PageHandle } from "../../../ports";
import { PlatformError, asRecord, sleep, str } from "../common";

/// 小红书读数据不自己发请求：在账号自己的后台页打开创作者站的页面，让站点照常加载、照常请求，
/// 从调试会话的 Network 事件里取站点自己收到的接口响应（不改页面里的任何 JS）。请求、签名、设备指纹、
/// 网络特征都是这个账号的浏览器本身，读一次数据就是一次正常的页面访问——自己用 Node 带 Cookie 发、
/// 签名在另一个页面算，会被当成「第三方工具模拟浏览」（2026-11 收到过警告）。

export const CREATOR = "https://creator.xiaohongshu.com";

const EMPTY_DOCUMENT = "document.readyState === 'complete' && document.scripts.length === 0 && !document.body.innerText.trim()";

/** 往下滚：笔记管理翻到底，站点自己加载下一页 */
const SCROLL_DOWN = `(() => {
  for (const el of [document.scrollingElement, ...document.querySelectorAll("*")]) {
    if (el && el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY + (el === document.scrollingElement ? "auto" : ""))) {
      el.scrollTop = el.scrollHeight;
    }
  }
  return true;
})()`;

/**
 * 打开 url，等站点自己请求到 want 里的每个接口（路径 + 查询，按前缀认），返回各自的响应正文。
 * scroll 为 true 时，等不到就往下滚，让站点加载更多。
 */
export async function visit(
  page: PageHandle, url: string, want: string[], options: { timeoutMs?: number; scroll?: boolean } = {},
): Promise<Record<string, string>> {
  const pagePort = ports().page;
  if (!pagePort.isDebuggerAttached(page)) pagePort.attachDebugger(page, "1.3");
  await pagePort.sendDebuggerCommand(page, "Network.enable");
  const results: Record<string, string> = {};
  const requests = new Map<string, string>();
  const reads: Promise<void>[] = [];
  const stop = pagePort.onDebuggerEvent(page, (method, params) => {
    if (method === "Network.responseReceived") {
      const responseUrl = str(asRecord(params.response).url) ?? "";
      if (!responseUrl.startsWith(`${CREATOR}/`)) return;
      const path = responseUrl.slice(CREATOR.length);
      const key = want.find((w) => path.startsWith(w));
      if (key) requests.set(String(params.requestId), key);
    } else if (method === "Network.loadingFinished") {
      const key = requests.get(String(params.requestId));
      if (!key) return;
      requests.delete(String(params.requestId));
      reads.push(pagePort.sendDebuggerCommand<{ body: string; base64Encoded: boolean }>(page, "Network.getResponseBody", { requestId: params.requestId })
        .then((body) => { results[key] = body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body; })
        .catch(() => {}));
    }
  });
  try {
    await pagePort.load(page, url);
    const started = Date.now();
    const limit = options.timeoutMs ?? 20_000;
    while (Date.now() - started < limit) {
      await Promise.all(reads);
      if (want.every((w) => w in results)) return results;
      if (/\/login/.test(pagePort.url(page))) throw PlatformError.loginRequired();
      // 创作者站的会话没了时，页面直接回一个空文档（200、0 字节），不跳登录页
      if (Date.now() - started > 5_000 && await pagePort.evaluateExpression<boolean>(page, EMPTY_DOCUMENT).catch(() => false)) {
        throw PlatformError.loginRequired();
      }
      if (options.scroll) await pagePort.evaluateExpression(page, SCROLL_DOWN).catch(() => {});
      await sleep(1000);
    }
    throw PlatformError.failed(`小红书创作者页没有加载出数据（${want.filter((w) => !(w in results)).join("、")}）`);
  } finally {
    stop();
  }
}

/** 站点接口的统一响应：{ code / success, data }；没登录走登录失效 */
export function dataOf(body: string, what: string): Record<string, any> {
  let payload: Record<string, any>;
  try {
    payload = JSON.parse(body);
  } catch {
    throw PlatformError.failed(`小红书${what}返回的不是 JSON`);
  }
  if (payload.success === true || payload.code === 0) return asRecord(payload.data);
  const message = str(payload.msg) ?? str(payload.message) ?? `code=${payload.code}`;
  if (/登录/.test(message) || payload.code === -100) throw PlatformError.loginRequired();
  throw PlatformError.failed(`小红书${what}失败：${message}`);
}
