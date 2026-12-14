/// 分区端口：每个账号一个持久浏览器分区，Cookie 和本地存储都由 Electron 的 session 管。
/// 业务代码只读 / 写 Cookie，不直接碰 session。

export interface Cookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  session?: boolean;
  expirationDate?: number;
  sameSite?: string;
  hostOnly?: boolean;
}

export interface CookieSetDetails {
  url: string;
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
  httpOnly?: boolean;
  expirationDate?: number;
  sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
}

export interface PartitionPort {
  /** 第一次用这个分区时设置 UA、拒绝通知 / 定位等权限 */
  prepare(partition: string): void;
  /** 不传 url 就是整个分区；传了按浏览器访问该地址时的规则过滤 */
  cookies(partition: string, filter?: { url?: string }): Promise<Cookie[]>;
  setCookie(partition: string, details: CookieSetDetails): Promise<void>;
  flushCookies(partition: string): Promise<void>;
  clear(partition: string): Promise<void>;
  /** 这个分区里的网页连不上这些端口上的本机微信（网页「微信快捷登录」找微信用的 localhost.weixin.qq.com）；空列表就是都放开 */
  blockLocalWechat(partition: string, ports: number[]): void;
}
