import type { Session } from "electron";
import { USER_AGENT } from "../browser/partition";
import { electron } from "./electron";

/// 账号分区：第一次用到时设置 UA 和权限策略。页面创建（浏览器窗口 / WebContentsView）都先过这里。

const configured = new Set<string>();

export function sessionFor(partition: string): Session {
  const ses = electron().session.fromPartition(partition);
  if (!configured.has(partition)) {
    configured.add(partition);
    ses.setUserAgent(USER_AGENT, "zh-CN,zh");
    // 平台页面会申请通知 / 定位等权限，一律不给
    ses.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === "clipboard-sanitized-write"));
  }
  return ses;
}

export function preparePartition(partition: string): void {
  sessionFor(partition);
}
