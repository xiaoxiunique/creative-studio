/**
 * 「从 Chrome 导入」的纯函数（chromeImport.ts 用，bun 测试里可直接引入）：
 * devchrome 列出的实例里哪些能连；CDP `Storage.getCookies` 的 Cookie 转成浏览器扩展导出的 JSON 格式，
 * 好直接交给「粘贴 Cookie」那条导入（parseCookieInput 认这个格式，并只留平台自己的域）。
 */

export interface DebugChrome { name: string; port: number }

export function runningChromes(list: unknown): DebugChrome[] {
  if (!Array.isArray(list)) return [];
  const out: DebugChrome[] = [];
  for (const item of list as Record<string, unknown>[]) {
    const port = Number(item.debugPort);
    if (item.running !== true || item.reachable === false || !Number.isInteger(port)) continue;
    if (out.some((c) => c.port === port)) continue;
    out.push({ name: String(item.name ?? `端口 ${port}`), port });
  }
  return out;
}

export function cdpCookiesToExport(cookies: Record<string, unknown>[]): Record<string, unknown>[] {
  return cookies.map((c) => {
    const domain = String(c.domain ?? "");
    const expires = Number(c.expires);
    const sameSite = typeof c.sameSite === "string" ? c.sameSite.toLowerCase() : "";
    return {
      name: c.name, value: c.value, domain, path: c.path ?? "/",
      secure: c.secure === true, httpOnly: c.httpOnly === true, hostOnly: !domain.startsWith("."),
      ...(sameSite ? { sameSite } : {}),
      ...(c.session !== true && Number.isFinite(expires) && expires > 0 ? { expirationDate: expires } : {}),
    };
  });
}
