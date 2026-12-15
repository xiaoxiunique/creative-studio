/** amux 的运营接口（`/api/ops/*`），走和创作一样的 `amux:request` 转发 */
import { request } from "../creation/client";
import { toAssistant, toDetail, toOpsItem, toTopic, type AssistantAgent, type AssistantState, type OpsItem, type PlanSummary, type PlatformCopy, type Topic, type TopicDetail } from "./types";

const seg = encodeURIComponent;
const plan = (name: string) => `/api/ops/plans/${seg(name)}`;
const item = (name: string, id: string) => `${plan(name)}/items/${seg(id)}`;

export async function planSummaries(): Promise<PlanSummary[]> {
  const { plans } = await request<{ plans: { plan: unknown; items?: unknown[] }[] }>("GET", "/api/ops/plans");
  return plans.map(({ plan, items }) => ({
    plan: toTopic(plan), items: Array.isArray(items) ? items.map(toOpsItem) : [],
  }));
}

export async function detail(name: string, metrics?: "open" | "refresh"): Promise<TopicDetail> {
  return toDetail(await request<unknown>("GET", plan(name) + (metrics ? `?metrics=${metrics}` : "")));
}

export async function createTopic(t: Partial<Topic>): Promise<void> {
  await request("POST", "/api/ops/plans", t);
}

export async function saveTopic(t: Topic): Promise<void> {
  await request("PUT", plan(t.name), t);
}

export async function setAuto(name: string, on: boolean): Promise<void> {
  await request("POST", `${plan(name)}/auto`, { on });
}

const itemReply = (r: { item: unknown }): OpsItem => toOpsItem(r.item);

export async function confirm(name: string, id: string, version: string, copy: Record<string, PlatformCopy>): Promise<OpsItem> {
  return itemReply(await request("POST", `${item(name, id)}/confirm`, { version, copy }));
}

export async function setCopy(name: string, id: string, copy: Record<string, PlatformCopy>): Promise<OpsItem> {
  return itemReply(await request("POST", `${item(name, id)}/copy`, { copy }));
}

export async function retry(name: string, id: string, platform: string): Promise<OpsItem> {
  return itemReply(await request("POST", `${item(name, id)}/retry`, { platform }));
}

export async function redo(name: string, id: string, why = ""): Promise<OpsItem> {
  return itemReply(await request("POST", `${item(name, id)}/redo`, { why }));
}

export async function swap(name: string, id: string, why: string): Promise<void> {
  await request("POST", `${item(name, id)}/swap`, { why });
}

export async function say(name: string, text: string): Promise<void> {
  await request("POST", `${plan(name)}/messages`, { text });
}

export async function assistant(): Promise<AssistantState> {
  return toAssistant(await request<unknown>("GET", "/api/ops/assistant"));
}

export async function askAssistant(text: string, agent: AssistantAgent): Promise<void> {
  await request("POST", "/api/ops/assistant/messages", { text, agent });
}

export async function resetAssistant(): Promise<void> {
  await request("POST", "/api/ops/assistant/reset", {});
}
