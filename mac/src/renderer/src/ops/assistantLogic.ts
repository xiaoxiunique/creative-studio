/** 运营助手面板的纯逻辑：建议、轮询间隔、存到 localStorage 的值。不碰 DOM，bun 测试直接引入 */
import type { AssistantAgent } from "./types";

export const OPEN_KEY = "ops.assistant.open";
export const AGENT_KEY = "ops.assistant.agent";

/** 空对话时给的建议，点了填进输入框 */
export const SUGGESTIONS = [
  "这周各选题情况怎么样",
  "帮我新建一个选题",
  "把某个选题的发布时段改到晚上",
  "哪些视频在等我确认",
];

export const AGENTS: { id: AssistantAgent; label: string }[] = [
  { id: "claude", label: "Claude" },
  { id: "codex", label: "Codex" },
];

export const agentLabel = (a: AssistantAgent | null): string => AGENTS.find((x) => x.id === a)?.label ?? "助手";

/** 在干活时 2 秒拉一次，闲着 15 秒 */
export const pollMs = (busy: boolean): number => (busy ? 2_000 : 15_000);

export const readAgent = (v: string | null): AssistantAgent => (v === "codex" ? "codex" : "claude");

/** ISO 时间 → 本地「MM-DD HH:MM」；解析不了就原样截 */
export function shortTime(at: string): string {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at.slice(5, 16).replace("T", " ");
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

