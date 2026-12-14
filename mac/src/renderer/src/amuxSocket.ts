/** 连 amux 的 WebSocket，断了自动重连。`nextDelay` 是纯函数，bun 测试里可直接引入（引入时不碰 WebSocket） */

export type SocketStatus = "connecting" | "live" | "offline";

/** 第 attempt 次（从 0 起）重连前等多久：1s、2s、4s…最多 30s */
export function nextDelay(attempt: number): number {
  return Math.min(1000 * 2 ** attempt, 30_000);
}

/**
 * 给视图看的状态：断过一次（offline）后，自动重连的 connecting 阶段仍算连不上，
 * 「连不上 amux」的提示一直留到真连上（live）
 */
export function shownStatus(prev: SocketStatus, next: SocketStatus): SocketStatus {
  return prev === "offline" && next === "connecting" ? "offline" : next;
}

/** 从连不上回到 live（第一次连上不算）：这时重拉断线期间可能没拿到的东西 */
export function cameBack(prev: SocketStatus, next: SocketStatus): boolean {
  return prev === "offline" && next === "live";
}

/**
 * 连上 `url()` 给的地址（每次重连都重新取，设置改了也跟着变），收到的文本交给 onMessage。
 * 断开后按 nextDelay 退避重连，连上后退避归零。返回关闭函数，关了不再重连。
 */
export function connectSocket(
  url: () => Promise<string>,
  onMessage: (data: string) => void,
  onStatus: (status: SocketStatus) => void,
): () => void {
  let closed = false;
  let attempt = 0;
  let socket: WebSocket | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const retry = () => {
    if (closed) return;
    onStatus("offline");
    timer = setTimeout(open, nextDelay(attempt++));
  };

  async function open() {
    timer = null;
    onStatus("connecting");
    let address: string;
    try {
      address = await url();
    } catch {
      return retry();
    }
    if (closed) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(address);
    } catch {
      return retry();
    }
    socket = ws;
    ws.onopen = () => {
      attempt = 0;
      onStatus("live");
    };
    ws.onmessage = (e) => {
      if (typeof e.data === "string") onMessage(e.data);
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      retry();
    };
  }

  void open();
  return () => {
    closed = true;
    if (timer) clearTimeout(timer);
    const ws = socket;
    socket = null;
    ws?.close();
  };
}
