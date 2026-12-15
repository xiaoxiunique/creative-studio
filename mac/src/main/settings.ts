import { randomBytes } from "node:crypto";
import type { McpConfig, Settings } from "@shared/types";
import { demo, isolated, SERVER_URL } from "./backend";
import { kvGet, kvSet } from "./db";

const SETTINGS_KEY = "settings";
const MCP_KEY = "mcp_config";

export const DEFAULT_MCP_PORT = 8811;
export const DEFAULT_CDP_PORT = 9251;

export const DEFAULT_SETTINGS: Settings = {
  checkIntervalHours: 6, notifyOnProblem: true, cdpPort: isolated ? 0 : DEFAULT_CDP_PORT,
  amuxUrl: SERVER_URL, amuxToken: "",
  lidAwake: false,
};

export function loadSettings(): Settings {
  return { ...DEFAULT_SETTINGS, ...(kvGet<Partial<Settings>>(SETTINGS_KEY) ?? {}) };
}

export function saveSettings(settings: Settings): void {
  kvSet(SETTINGS_KEY, settings);
}

export function makeToken(): string {
  return "sk-zhen-" + randomBytes(24).toString("hex");
}

/** 第一次读取时就把默认配置（含随机令牌）存下来，否则每次启动令牌都不同 */
export function loadMcpConfig(): McpConfig {
  const saved = kvGet<McpConfig>(MCP_KEY);
  if (saved) return saved;
  const config: McpConfig = {
    isEnabled: !demo && (!isolated || !!process.env.SHIZHEN_MCP_PORT),
    port: isolated ? Number(process.env.SHIZHEN_MCP_PORT ?? 0) : DEFAULT_MCP_PORT, requiresToken: true, token: makeToken(),
    disabledTools: [], confirmedTools: [],
  };
  kvSet(MCP_KEY, config);
  return config;
}

export function saveMcpConfig(config: McpConfig): void {
  kvSet(MCP_KEY, config);
}
