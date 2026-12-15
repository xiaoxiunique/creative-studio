/**
 * amux 的创作接口，照手机 App 的 CreationClient.swift。HTTP 全部经主进程 `amux:request`
 * 转发（界面是 file:// 加载、amux 不发 CORS 头）；媒体和 WebSocket 地址直接连 amux。
 */
import { bridge, invoke } from "../api";
import {
  createBody, toDetail, toModel, toPublishAccount, toVoice,
  type CreationModel, type CreationProject, type CreationProjectDetail, type CreationPublication, type CreationQuote,
  type CreationRun, type CreationSpec, type CreationStyle, type CreationVoice, type PublishAccount,
} from "./types";

/** `amux:config` 的结果 */
export interface AmuxConfig {
  httpBase: string;
  wsBase: string;
  token: string;
}

/** amux 请求失败；status 0 是连不上 */
export class AmuxError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
    this.name = "AmuxError";
  }
}

interface AmuxReply {
  ok: boolean;
  status: number;
  data: unknown;
  error?: string;
}

export const amuxConfig = () => invoke<AmuxConfig>("amux:config");

const seg = encodeURIComponent;

export function withToken(url: string, token: string): string {
  return token ? `${url}?token=${encodeURIComponent(token)}` : url;
}

/** 项目里的文件；令牌放 query，`<video>` / `<img>` 能直接加载 */
export function mediaUrl(cfg: AmuxConfig, name: string, path: string): string {
  const parts = path.split("/").filter(Boolean).map(seg).join("/");
  return withToken(`${cfg.httpBase}/api/creation/media/${seg(name)}/${parts}`, cfg.token);
}

/** 随消息发出的照片或视频 */
export function uploadUrl(cfg: AmuxConfig, file: string): string {
  return withToken(`${cfg.httpBase}/api/creation/uploads/${seg(file)}`, cfg.token);
}

/** 实时事件 */
export function eventsUrl(cfg: AmuxConfig): string {
  return withToken(`${cfg.wsBase}/api/creation/ws`, cfg.token);
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const reply = await invoke<AmuxReply>("amux:request", method, path, body);
  if (!reply.ok) throw new AmuxError(reply.status, reply.error ?? `amux 返回 ${reply.status}`);
  return reply.data as T;
}

const projectPath = (name: string) => `/api/creation/projects/${seg(name)}`;

export async function projects(): Promise<CreationProject[]> {
  return (await request<{ projects: CreationProject[] }>("GET", "/api/creation/projects")).projects;
}

export async function project(name: string): Promise<CreationProjectDetail> {
  return toDetail(await request("GET", projectPath(name)));
}

export async function messages(name: string): Promise<CreationRun[]> {
  return (await request<{ runs: CreationRun[] }>("GET", `${projectPath(name)}/messages`)).runs;
}

/** 发一条消息；正在做的一轮被打断时 `interrupted` 是它的 id */
export function send(name: string, text: string, quotes: CreationQuote[]): Promise<{ runId: string; interrupted?: string | null }> {
  return request("POST", `${projectPath(name)}/messages`, { text, quotes });
}

export function create(text: string, quotes: CreationQuote[], spec: CreationSpec): Promise<{ name: string; runId: string }> {
  return request("POST", "/api/creation/projects", createBody(text, quotes, spec));
}

/** 新建项目能选的模型，默认的排第一 */
export async function models(): Promise<CreationModel[]> {
  return (await request<{ models: unknown[] }>("GET", "/api/creation/models")).models.map(toModel);
}

export async function stopRun(name: string, runId: string): Promise<void> {
  await request("POST", `${projectPath(name)}/stop`, { runId });
}

export async function retry(name: string, runId: string): Promise<string> {
  return (await request<{ runId: string }>("POST", `${projectPath(name)}/runs/${seg(runId)}/retry`, {})).runId;
}

export async function setFinal(name: string, version: string): Promise<void> {
  await request("POST", `${projectPath(name)}/versions/${seg(version)}/final`, {});
}

export async function setProjectTags(name: string, tags: string[]): Promise<string[]> {
  const saved = await request<{ tags: string[] }>('POST', `${projectPath(name)}/tags`, { tags });
  return saved.tags;
}

export async function styles(): Promise<CreationStyle[]> {
  return (await request<{ styles: CreationStyle[] }>("GET", "/api/creation/styles")).styles;
}

export async function voices(): Promise<CreationVoice[]> {
  return (await request<{ voices: unknown[] }>("GET", "/api/creation/voices")).voices.map(toVoice);
}

export async function publishAccounts(): Promise<PublishAccount[]> {
  return (await request<{ accounts: unknown[] }>("GET", "/api/creation/publish/accounts")).accounts.map(toPublishAccount);
}

/** 把 version 发到这个账号的一单，开始写稿 */
export async function startDraft(name: string, version: string, account: PublishAccount, text: string): Promise<CreationPublication> {
  return (await request<{ publication: CreationPublication }>("POST", `${projectPath(name)}/versions/${seg(version)}/publications`, {
    accountId: account.accountId, nickname: account.nickname, request: text,
  })).publication;
}

export type PublicationAction = "redraft" | "account" | "confirm" | "verify" | "notposted";

/** 对一单的操作，返回服务端此刻的这一单 */
export async function publicationAction(name: string, id: string, action: PublicationAction, body: Record<string, unknown> = {}): Promise<CreationPublication> {
  return (await request<{ publication: CreationPublication }>("POST", `${projectPath(name)}/publications/${seg(id)}/${action}`, body)).publication;
}

export async function remove(name: string): Promise<void> {
  await request("DELETE", projectPath(name));
}

/** 主进程按本机路径流式上传，返回文件在 Mac 上的路径；onProgress 收 0…1 */
export async function upload(localPath: string, onProgress?: (fraction: number) => void): Promise<string> {
  const id = crypto.randomUUID();
  const off = bridge.on("amux:uploadProgress", (p: { id: string; sent: number; total: number }) => {
    if (p.id === id && p.total > 0) onProgress?.(p.sent / p.total);
  });
  try {
    const reply = await invoke<{ ok: boolean; path?: string; error?: string }>("amux:upload", id, localPath);
    if (!reply.ok || !reply.path) throw new AmuxError(0, reply.error ?? "上传失败");
    return reply.path;
  } finally {
    off();
  }
}
