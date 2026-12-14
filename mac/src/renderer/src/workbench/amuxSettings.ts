/** amux 地址设置的纯函数，bun 测试里可直接引入 */

/** 设置里填的地址：去掉空白和末尾斜杠；不是 http(s):// 开头的完整地址返回 null */
export function parseAmuxUrl(input: string): string | null {
  const value = input.trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^/]/i.test(value)) return null;
  try {
    new URL(value);
  } catch {
    return null;
  }
  return value;
}

/** 连接目标：地址或令牌变了它就变，创作据此断开旧连接、按新地址重连 */
export function amuxTarget(settings: { amuxUrl: string; amuxToken: string }): string {
  return `${settings.amuxUrl}\n${settings.amuxToken}`;
}
