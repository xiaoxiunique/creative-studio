import { Agent, request } from "node:https";
import type { Account } from "@shared/types";
import { ports } from "../ports";
import { PlatformError } from "./platforms/common";

/// 一台 Mac 上开着几个微信（比如复制出来的副本登着家人的号）时：网页的「微信快捷登录」按 QUICK_LOGIN_PORTS 的顺序
/// 去连 localhost.weixin.qq.com 上的本机微信，用第一个回应的；微信启动时占第一个空着的端口，谁先开谁在前。
/// 账号存了授权用的微信昵称（extra.loginWechat）时，先挨个问端口上登的是谁，再让这个账号的页面只连得上那个微信。

export const QUICK_LOGIN_PORTS = [14013, 14014, 14015, 13013, 13014, 13015];

/** 这个账号续登录要用哪个微信授权（昵称）；没存就是电脑上唯一开着的那个 */
export function loginWechat(account: Account): string | null {
  return account.extra?.loginWechat || null;
}

/** 要挡掉的端口：除了登着 wanted 的那个都挡；哪个端口上都没有它时 null */
export function blockedPorts(owners: Map<number, string | null>, wanted: string): number[] | null {
  const port = QUICK_LOGIN_PORTS.find((p) => owners.get(p) === wanted);
  return port === undefined ? null : QUICK_LOGIN_PORTS.filter((p) => p !== port);
}

/// 本机微信的 TLS 服务接不住会话恢复：默认 agent 缓存了上一次的 TLS 会话，隔几秒再问握手就卡到超时，
/// 三个微信一起报「没有」。每次都做完整握手、不留连接
const freshTls = new Agent({ keepAlive: false, maxCachedSessions: 0 });

/** 问端口上的本机微信登的是谁（和网页快捷登录同一个请求）；没有微信或没登录 null。直连 127.0.0.1，不走系统代理 */
export function wechatOnPort(port: number): Promise<string | null> {
  const body = JSON.stringify({
    apiname: "qrconnectchecklogin",
    jsdata: { appid: "wx20d84d087938fd46", scope: "snsapi_login", redirect_uri: "https://channels.weixin.qq.com/", state: "" },
  });
  return new Promise((resolve) => {
    const req = request({
      host: "localhost.weixin.qq.com", port, path: "/api/check-login", method: "POST", timeout: 3000, agent: freshTls,
      lookup: (_host, options, callback) => {
        if ((options as { all?: boolean }).all) (callback as (e: null, a: Array<{ address: string; family: number }>) => void)(null, [{ address: "127.0.0.1", family: 4 }]);
        else callback(null, "127.0.0.1", 4);
      },
      headers: { "Content-Type": "application/json", Origin: "https://open.weixin.qq.com", "Content-Length": Buffer.byteLength(body) },
    }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { text += chunk; });
      res.on("end", () => {
        try {
          const data = JSON.parse(text) as { errcode?: number; jsdata?: { nickname?: string } };
          resolve(data.errcode === 0 ? data.jsdata?.nickname || null : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve(null));
    req.end(body);
  });
}

/** 快捷登录前调：存了对应的微信就只让这个账号的页面连它，没开着就报错；没存就全放开 */
export async function routeQuickLogin(account: Account, ask: (port: number) => Promise<string | null> = wechatOnPort): Promise<void> {
  const wanted = loginWechat(account);
  if (!wanted) {
    ports().partition.blockLocalWechat(account.partition, []);
    return;
  }
  const owners = new Map(await Promise.all(QUICK_LOGIN_PORTS.map(async (p) => [p, await ask(p)] as const)));
  const blocked = blockedPorts(owners, wanted);
  if (!blocked) {
    const open = [...owners.values()].filter(Boolean);
    throw PlatformError.failed(`电脑上没有登着「${wanted}」的微信（开着的：${open.length ? open.join("、") : "没有"}）`);
  }
  ports().partition.blockLocalWechat(account.partition, blocked);
}

/** 添加新账号时指定用哪个微信快捷登录：登录页的分区只连登着 wechat 的那个（还没有账号，按分区挡） */
export function routeNewLogin(partition: string, wechat: string, ask: (port: number) => Promise<string | null> = wechatOnPort): Promise<void> {
  return routeQuickLogin({ partition, extra: { loginWechat: wechat } } as unknown as Account, ask);
}
