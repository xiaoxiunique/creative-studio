/// 问 bp 时带上的聊天记录。bp 的会话里只有它自己答过的那些；被关键词规则回掉的、卖家手动回的，它看不到，
/// 所以每次把页面上它还没看过的那段聊天一起发过去。纯函数，主进程和 bun 测试共用。

export interface ChatLine {
  who: "buyer" | "me" | "other";
  text: string;
}

const MAX_CONTEXT = 20;
const LABEL: Record<ChatLine["who"], string> = { buyer: "买家", me: "我", other: "系统" };

export const chatKey = (line: ChatLine) => `${line.who}:${line.text}`;

/**
 * 拼给 bp 的一条消息。context 是页面上这几句之前的聊天（旧 → 新），seen 是 bp 上次看到的最后一句（chatKey）；
 * 只带 seen 之后的部分，找不到 seen（第一次、太久以前）就带最近 20 条。返回的 seen 是这次之后 bp 看到的最后一句。
 */
export function bpMessage(context: ChatLine[], seen: string | null, asks: string[]): { message: string; seen: string } {
  let start = Math.max(0, context.length - MAX_CONTEXT);
  if (seen) {
    for (let i = context.length - 1; i >= 0; i--) {
      if (chatKey(context[i]) === seen) {
        start = i + 1;
        break;
      }
    }
  }
  const unseen = context.slice(start).slice(-MAX_CONTEXT);
  const now = asks.join("\n");
  const message = unseen.length === 0
    ? now
    : `（前面的聊天）\n${unseen.map((line) => `${LABEL[line.who]}：${line.text}`).join("\n")}\n（买家现在发来）\n${now}`;
  return { message, seen: chatKey({ who: "buyer", text: asks[asks.length - 1] ?? "" }) };
}
