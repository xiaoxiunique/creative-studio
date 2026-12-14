import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { XianyuBpConfig } from "@shared/types";

/// 闲鱼自动回复的引擎：bp（bypass）的 `bp --rpc`（JSONL 走 stdin / stdout，协议见 bypass/docs/RPC.md）。
/// 每个买家一个 bp 会话，记得聊过什么；闲 10 分钟就关进程，会话 id 记在本机，下次 `--resume` 接上。
/// 不给 bp 工具（--no-tools），它只能说话；系统提示由调用方拼好（规则 + 通用资料 + 这个商品的资料）。

/** text 为空：不用回；askSeller：资料里没有，要卖家自己回 */
export type XianyuBpAnswer = { ok: true; text: string | null; askSeller?: boolean } | { ok: false; error: string };

// 系统提示的拼法在 shared（buildBpSystem），这里只负责起进程；回放脚本也从这里拿开头
export { BP_SYSTEM_HEADER } from "@shared/xianyu-reply";

/** 从 Finder 打开的薯薯拿不到终端的 PATH，先找常见的安装位置 */
export function bpCommand(): string[] {
  const candidates = [join(homedir(), ".cargo/bin/bp"), join(homedir(), ".local/bin/bp"), "/opt/homebrew/bin/bp", "/usr/local/bin/bp"];
  return [candidates.find((path) => existsSync(path)) ?? "bp"];
}

const TOOL_CALL = /<[｜|]DSML[｜|]|<\/?(?:tool_call|function_calls|invoke)\b/;

function cleanReply(text: string): string | null {
  const value = text.trim().replace(/^["“「]+|["”」]+$/g, "").trim();
  if (!value || value.includes("[不回复]")) return null;
  return value.slice(0, 400);
}

interface Turn {
  last: string | null;
  error: string | null;
  done: (answer: XianyuBpAnswer) => void;
}

/** 一个 `bp --rpc` 进程 = 一个 bp 会话 */
class BpProcess {
  sessionId: string | null = null;
  exited = false;
  private child: ChildProcessWithoutNullStreams;
  private buffer = "";
  private stderr = "";
  private turn: Turn | null = null;
  private readyResolve!: () => void;
  private readyReject!: (error: Error) => void;
  readonly ready: Promise<void>;

  constructor(command: string[], args: string[], cwd: string, private raw = false) {
    this.ready = new Promise((resolve, reject) => {
      this.readyResolve = resolve;
      this.readyReject = reject;
    });
    this.ready.catch(() => {});
    this.child = spawn(command[0], [...command.slice(1), ...args], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk: string) => this.feed(chunk));
    this.child.stderr.on("data", (chunk) => { this.stderr = (this.stderr + String(chunk)).slice(-2000); });
    this.child.on("error", (error) => this.fail(`起不来 bp：${error.message}`));
    this.child.on("exit", (code) => {
      this.exited = true;
      const last = this.stderr.trim().split("\n").pop()?.trim();
      this.fail(last ? `bp 退出了：${last}` : `bp 退出了（${code}）`);
    });
  }

  private fail(error: string) {
    this.readyReject(new Error(error));
    this.finish({ ok: false, error });
  }

  private finish(answer: XianyuBpAnswer) {
    const turn = this.turn;
    this.turn = null;
    turn?.done(answer);
  }

  private feed(chunk: string) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 1);
      let event: Record<string, any>;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event.type === "session_info") {
        this.sessionId = String(event.session_id ?? "");
        this.readyResolve();
      } else if (!this.turn) {
        continue;
      } else if (event.type === "message_start") {
        this.turn.last = null;
      } else if (event.type === "message_end" && event.message?.role === "assistant") {
        const parts = Array.isArray(event.message.parts) ? event.message.parts : [];
        this.turn.last = parts.filter((part: any) => part?.type === "text").map((part: any) => String(part.text ?? "")).join("");
      } else if (event.type === "error") {
        this.turn.error = String(event.message ?? event.error ?? "bp 出错了");
      } else if (event.type === "state" && event.state === "idle" && event.message === "settled") {
        const { last, error } = this.turn;
        // 模型偶尔在 --no-tools 下还吐出工具调用的标记（DSML），那不是给买家的话
        if (last !== null && TOOL_CALL.test(last)) this.finish({ ok: false, error: "bp 输出了工具调用，不是回复" });
        else if (this.raw && last !== null && last.trim()) this.finish({ ok: true, text: last.trim() });
        else if (last !== null && last.includes("[问卖家]")) this.finish({ ok: true, text: null, askSeller: true });
        else if (last !== null && last.trim()) this.finish({ ok: true, text: cleanReply(last) });
        else this.finish({ ok: false, error: error ?? "bp 没有回复" });
      }
    }
  }

  async ask(message: string, timeoutMs: number): Promise<XianyuBpAnswer> {
    const seconds = `${Math.round(timeoutMs / 100) / 10} 秒`;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<XianyuBpAnswer>((resolve) => {
      timer = setTimeout(() => {
        this.write({ type: "abort" });
        this.turn = null;
        resolve({ ok: false, error: `bp 超时（${seconds}没答完）` });
      }, timeoutMs);
    });
    const answer = (async (): Promise<XianyuBpAnswer> => {
      try {
        await this.ready;
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (this.turn) return { ok: false, error: "bp 还在答上一句" };
      return await new Promise<XianyuBpAnswer>((done) => {
        this.turn = { last: null, error: null, done };
        this.write({ type: "prompt", message });
      });
    })();
    try {
      return await Promise.race([answer, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  private write(command: object) {
    if (!this.exited && this.child.stdin.writable) this.child.stdin.write(JSON.stringify(command) + "\n");
  }

  /** 关 stdin 就是让 bp 收尾退出；3 秒还不走就杀掉 */
  close() {
    if (this.exited) return;
    this.child.stdin.end();
    setTimeout(() => { if (!this.exited) this.child.kill(); }, 3000).unref();
  }
}

export interface XianyuBpEngineOptions {
  /** 每个账号一个子目录：bp 的工作目录 + system.md */
  dataDir: string;
  /** 记「买家 → bp 会话 id」，薯薯重启后接得上 */
  store: { get(key: string): string | null; set(key: string, value: string): void };
  command?: string[];
  idleMs?: number;
}

export class XianyuBpEngine {
  private procs = new Map<string, { proc: BpProcess; idle?: NodeJS.Timeout }>();

  constructor(private options: XianyuBpEngineOptions) {}

  /** 问这个买家的 bp 会话；同一个买家别并发调用（im.ts 按会话排队）。system 是拼好的系统提示 */
  async ask(accountId: string, conversation: string, message: string, config: XianyuBpConfig, system: string): Promise<XianyuBpAnswer> {
    const key = `${accountId}\n${conversation}`;
    let slot = this.procs.get(key);
    if (slot && slot.proc.exited) {
      this.procs.delete(key);
      slot = undefined;
    }
    if (!slot) {
      slot = { proc: await this.start(accountId, conversation, config, system) };
      this.procs.set(key, slot);
    }
    if (slot.idle) clearTimeout(slot.idle);
    const answer = await slot.proc.ask(message, config.timeoutMs);
    const current = slot;
    current.idle = setTimeout(() => {
      current.proc.close();
      if (this.procs.get(key) === current) this.procs.delete(key);
    }, this.options.idleMs ?? 10 * 60_000);
    current.idle.unref();
    return answer;
  }

  private async start(accountId: string, conversation: string, config: XianyuBpConfig, system: string): Promise<BpProcess> {
    const dir = join(this.options.dataDir, accountId.replace(/[^\w.-]+/g, "_"));
    mkdirSync(dir, { recursive: true });
    const hash = createHash("sha1").update(conversation).digest("hex").slice(0, 16);
    // 每个会话一份：不同商品的系统提示不一样
    const systemFile = join(dir, `system-${hash}.md`);
    writeFileSync(systemFile, system);
    const command = this.options.command ?? bpCommand();
    const base = ["--rpc", "--no-tools", "--system-file", systemFile, "--model", config.model, "--cwd", dir];
    const sessionKey = `xianyu_bp_session:${accountId}:${hash}`;
    const resume = this.options.store.get(sessionKey);
    let proc = new BpProcess(command, resume ? [...base, "--resume", resume] : base, dir);
    try {
      await proc.ready;
    } catch {
      // 原来的会话接不上（被删了），开个新的；新的也起不来就交给 ask 报错
      if (resume) {
        proc = new BpProcess(command, base, dir);
        await proc.ready.catch(() => {});
      }
    }
    if (proc.sessionId) this.options.store.set(sessionKey, proc.sessionId);
    return proc;
  }

  /** 改了客服资料 / 模型：关掉这个账号的 bp 进程，下一句按新设置起（会话照样接上） */
  resetAccount(accountId: string): void {
    for (const [key, slot] of [...this.procs]) {
      if (!key.startsWith(`${accountId}\n`)) continue;
      if (slot.idle) clearTimeout(slot.idle);
      slot.proc.close();
      this.procs.delete(key);
    }
  }

  closeAll(): void {
    for (const slot of this.procs.values()) {
      if (slot.idle) clearTimeout(slot.idle);
      slot.proc.close();
    }
    this.procs.clear();
  }
}

/** 问 bp 一句就关，不记会话；raw = true 时拿原话（不按客服回复清洗、不截 400 字） */
export async function askBpOnce(config: XianyuBpConfig, system: string, message: string, command = bpCommand(), raw = false): Promise<XianyuBpAnswer> {
  const dir = mkdtempSync(join(tmpdir(), "shushu-xianyu-bp-"));
  const systemFile = join(dir, "system.md");
  writeFileSync(systemFile, system);
  const proc = new BpProcess(command, ["--rpc", "--no-tools", "--no-session", "--system-file", systemFile, "--model", config.model, "--cwd", dir], dir, raw);
  try {
    return await proc.ask(message, config.timeoutMs);
  } finally {
    proc.close();
    setTimeout(() => rmSync(dir, { recursive: true, force: true }), 5000).unref();
  }
}

/** 设置页的「测试一下」 */
export async function testXianyuBp(config: XianyuBpConfig, system: string, command = bpCommand()): Promise<XianyuBpAnswer> {
  const answer = await askBpOnce(config, system, "你好，在吗？", command);
  if (answer.ok && answer.askSeller) return { ok: true, text: "（bp 说资料里没有，会提醒你自己回）" };
  return answer.ok && answer.text === null ? { ok: true, text: "（bp 觉得这句不用回）" } : answer;
}

/** `bp models` 里的 provider/model 列表，给设置页的下拉框 */
export async function listBpModels(command = bpCommand()): Promise<string[]> {
  return await new Promise((resolve) => {
    let out = "";
    const child = spawn(command[0], [...command.slice(1), "models"], { stdio: ["ignore", "pipe", "ignore"] });
    const timer = setTimeout(() => child.kill(), 15_000);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => { out += chunk; });
    child.on("error", () => { clearTimeout(timer); resolve([]); });
    child.on("close", () => {
      clearTimeout(timer);
      resolve(out.split("\n").map((line) => /^\s+(\S+\/\S+)\s+from\b/.exec(line)?.[1]).filter((model): model is string => Boolean(model)));
    });
  });
}
