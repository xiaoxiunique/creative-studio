import type { PartitionPort } from "../../ports";
import { sessionFor } from "./partition-session";

/** 各分区挡着的本机微信端口；监听器每个分区只装一次，之后只改这里 */
const blockedWechat = new Map<string, Set<number>>();

export const electronPartitionPort: PartitionPort = {
  prepare: partition => { sessionFor(partition); },
  async cookies(partition, filter) {
    return await sessionFor(partition).cookies.get(filter?.url ? { url: filter.url } : {});
  },
  async setCookie(partition, details) {
    await sessionFor(partition).cookies.set(details);
  },
  async flushCookies(partition) {
    await sessionFor(partition).cookies.flushStore();
  },
  async clear(partition) {
    const ses = sessionFor(partition);
    await ses.clearStorageData();
    await ses.clearCache();
  },
  blockLocalWechat(partition, ports) {
    if (!blockedWechat.has(partition)) {
      sessionFor(partition).webRequest.onBeforeRequest({ urls: ["https://localhost.weixin.qq.com/*"] }, (details, callback) => {
        const port = Number(new URL(details.url).port || 443);
        callback({ cancel: blockedWechat.get(partition)?.has(port) ?? false });
      });
    }
    blockedWechat.set(partition, new Set(ports));
  },
};
