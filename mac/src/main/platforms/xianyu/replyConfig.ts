import type { XianyuReplyConfig } from "@shared/types";
import { defaultXianyuReplyConfig, normalizeXianyuReplyConfig } from "@shared/xianyu-reply";
import { kvGet, kvSet } from "../../db";

const key = (accountId: string) => `xianyu_im:config:${accountId}`;

export function loadXianyuReplyConfig(accountId: string): XianyuReplyConfig {
  const saved = kvGet<unknown>(key(accountId));
  return saved == null ? defaultXianyuReplyConfig() : normalizeXianyuReplyConfig(saved);
}

export function saveXianyuReplyConfig(accountId: string, input: unknown): XianyuReplyConfig {
  const config = normalizeXianyuReplyConfig(input);
  kvSet(key(accountId), config);
  return config;
}
