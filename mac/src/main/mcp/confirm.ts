import { randomUUID } from "node:crypto";
import type { PendingConfirmation } from "@shared/types";
import { ports } from "../../ports";
import { appWindow, loadRoute } from "../browser/windows";

/// Agent 发起写操作时请用户确认（只对打开了「写前确认」的工具）：弹一个置顶小窗，2 分钟没回应按拒绝。

const TIMEOUT_MS = 120_000;

interface Request extends PendingConfirmation {
  resolve: (allow: boolean) => void;
}

const pending: Request[] = [];
let panel: ReturnType<typeof appWindow> | null = null;
let listener: () => void = () => {};

export function setConfirmationListener(next: () => void) {
  listener = next;
}

export function pendingConfirmations(): PendingConfirmation[] {
  return pending.map(({ resolve: _resolve, ...rest }) => rest);
}

export function requestConfirmation(client: string, tool: string, summary: string): Promise<boolean> {
  return new Promise((resolve) => {
    const request: Request = { id: randomUUID(), client, tool, summary, createdAt: Date.now(), resolve };
    pending.push(request);
    showPanel();
    ports().system.notify(`${client} 请求执行写操作`, summary);
    setTimeout(() => resolveConfirmation(request.id, false), TIMEOUT_MS);
    listener();
  });
}

export function resolveConfirmation(id: string, allow: boolean) {
  const index = pending.findIndex((r) => r.id === id);
  if (index < 0) return;
  const [request] = pending.splice(index, 1);
  request.resolve(allow);
  if (pending.length === 0 && panel && !panel.isDestroyed()) panel.hide();
  listener();
}

function showPanel() {
  if (!panel || panel.isDestroyed()) {
    panel = appWindow({
      width: 440, height: 180, show: false, resizable: false, minimizable: false, maximizable: false,
      alwaysOnTop: true, title: "确认 Agent 操作", fullscreenable: false,
    });
    panel.setAlwaysOnTop(true, "floating");
    panel.setVisibleOnAllWorkspaces(true);
    loadRoute(panel, "/confirm");
  }
  if (!panel.isVisible()) {
    const area = ports().system.workArea();
    panel.setPosition(area.x + area.width - 460, area.y + 20);
    panel.showInactive();
  }
}
