/// 闲鱼 IM 页面点开会话时，会在 WebSocket 上发 /r/MessageStatus/read，对方就看到「已读」。
/// 客服窗口替你点开会话只是为了读消息，不该让买家以为你看过了：这一帧不发，按它的 mid 回页面一个成功（不然页面一直等）。
/// 只清你自己红点的 /r/Conversation/clearRedPoint 对方看不到，不拦。
/// 注入脚本用 toString() 把它原样嵌进页面，所以必须自包含：不引用外面的任何东西。
export function readReceiptReply(frame: string, now: number): string | null {
  if (frame.indexOf("/r/MessageStatus/read\"") < 0) return null;
  try {
    const parsed = JSON.parse(frame);
    if (!parsed || parsed.lwp !== "/r/MessageStatus/read" || !parsed.headers || !parsed.headers.mid) return null;
    return JSON.stringify({ headers: { mid: parsed.headers.mid, "server-timestamp": String(now) }, code: 200 });
  } catch {
    return null;
  }
}
