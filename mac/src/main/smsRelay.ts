import { amuxRequest } from "./amux";
import { log } from "./log";

/// 短信验证码中转（amux 的 /api/sms/requests）：要短信验证码时在 amux 登记一单，手机 App（Agent Port）收到推送，
/// 点开看到给哪个号发了，填验证码；这里长轮询等到它。登录 / 发布流程里要验证码的地方都可以用。

export interface SmsAsk {
  /** 哪个平台的哪个账号，如「小蜜蜂 · 138****5678」 */
  title: string;
  /** 用途，如「登录」「发布验证」 */
  purpose: string;
  /** 手机号，打过码的就行 */
  phone: string;
  /** 验证码已经发出去了；false 表示马上要发，发了再 markSent */
  sent: boolean;
}

interface Reply {
  status: string;
  code?: string | null;
}

/** 手机号只留前三后四；已经打过码的原样 */
export function maskPhone(phone: string): string {
  return phone.replace(/(\d{3})\s?\d{4}\s?(\d{4})$/, "$1****$2");
}

/** 一直问 amux（每次最多挂 60 秒）直到有验证码；取消、过期或等满 limitMs 就报错 */
export async function waitForCode(ask: (waitSeconds: number) => Promise<Reply>, limitMs: number): Promise<string> {
  const started = Date.now();
  do {
    const left = limitMs - (Date.now() - started);
    const reply = await ask(Math.max(1, Math.min(60, Math.ceil(left / 1000))));
    if (reply.status === "answered" && reply.code) return reply.code;
    if (reply.status === "cancelled") throw new Error("手机上取消了这次验证码");
    if (reply.status === "expired") throw new Error("验证码请求过期了（15 分钟）");
  } while (Date.now() - started < limitMs);
  throw new Error(`${Math.round(limitMs / 60_000)} 分钟内没等到手机上填的验证码`);
}

async function call(method: string, path: string, body?: unknown): Promise<Reply & { id: string }> {
  const reply = await amuxRequest(method, path, body);
  if (!reply.ok) throw new Error(reply.error ?? "amux 请求失败");
  return (reply.data as { request: Reply & { id: string } }).request;
}

export class SmsCode {
  constructor(readonly id: string) {}

  /** 验证码发出去了（手机号可以补上） */
  async markSent(phone?: string): Promise<void> {
    await call("POST", `/api/sms/requests/${this.id}/sent`, phone ? { phone } : {});
  }

  /** 等手机上填的验证码 */
  wait(limitMs = 10 * 60_000): Promise<string> {
    return waitForCode((seconds) => call("GET", `/api/sms/requests/${this.id}?wait=${seconds}`), limitMs);
  }

  /** 不用了（比如在电脑上已经填了） */
  async cancel(): Promise<void> {
    await call("POST", `/api/sms/requests/${this.id}/cancel`).catch(() => {});
  }
}

/** 登记一单，手机收到推送 */
export async function askSmsCode(ask: SmsAsk): Promise<SmsCode> {
  const request = await call("POST", "/api/sms/requests", { source: "薯薯桌面版", ...ask });
  log.info("SmsRelay", `已请手机填验证码：${ask.title}（${ask.purpose}）`);
  return new SmsCode(request.id);
}
