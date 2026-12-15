import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureServerToken, generateServerToken, readServerToken, serverTokenPath, writeServerToken } from "../src/main/backend";
import { buildPairingLink, buildPhonePairingInfo, tailnetAddress } from "../src/main/pairing";

describe("手机扫码连接", () => {
  test("配对链接格式为 shizhen://pair?url=...&token=... 且 URL 已正确编码", () => {
    const link = buildPairingLink("100.92.130.20", 8821, "tok-abc-123");
    expect(link).toBe("shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821&token=tok-abc-123");
    const parsed = new URL(link);
    expect(parsed.protocol).toBe("shizhen:");
    expect(parsed.host).toBe("pair");
    expect(parsed.searchParams.get("url")).toBe("http://100.92.130.20:8821");
    expect(parsed.searchParams.get("token")).toBe("tok-abc-123");
  });

  test("有 Tailscale IPv4 和令牌时返回完整地址与配对链接", () => {
    const info = buildPhonePairingInfo({
      tailscaleIp: "100.92.130.20",
      token: "deadbeef01",
      backendRunning: true,
    });
    expect(info).toEqual({
      tailscaleIp: "100.92.130.20",
      port: 8821,
      serverUrl: "http://100.92.130.20:8821",
      pairUrl: "shizhen://pair?url=http%3A%2F%2F100.92.130.20%3A8821&token=deadbeef01",
      hasToken: true,
      backendRunning: true,
    });
  });

  test("拿不到 Tailscale 地址时不生成配对链接", () => {
    const info = buildPhonePairingInfo({
      tailscaleIp: null,
      token: "deadbeef01",
      backendRunning: true,
    });
    expect(info.tailscaleIp).toBeNull();
    expect(info.serverUrl).toBeNull();
    expect(info.pairUrl).toBeNull();
    expect(info.hasToken).toBe(true);
  });

  test("缺少令牌时不生成配对链接", () => {
    const info = buildPhonePairingInfo({
      tailscaleIp: "100.92.130.20",
      token: "   ",
      backendRunning: false,
    });
    expect(info.serverUrl).toBe("http://100.92.130.20:8821");
    expect(info.pairUrl).toBeNull();
    expect(info.hasToken).toBe(false);
  });

  test("令牌生成、写入（0600 权限）与自动补建都在隔离目录内正常工作", () => {
    const dir = mkdtempSync(join(tmpdir(), "shizhen-pairing-test-"));
    try {
      expect(readServerToken(dir)).toBe("");
      const first = ensureServerToken(dir);
      expect(first).toMatch(/^[0-9a-f]{48}$/);
      expect(readServerToken(dir)).toBe(first);
      expect(statSync(serverTokenPath(dir)).mode & 0o777).toBe(0o600);

      // 已存在时 ensureServerToken 不覆盖
      expect(ensureServerToken(dir)).toBe(first);

      // 覆盖写入新令牌
      const next = generateServerToken();
      expect(next).not.toBe(first);
      expect(next).toMatch(/^[0-9a-f]{48}$/);
      writeServerToken(next, dir);
      expect(readServerToken(dir)).toBe(next);
      expect(statSync(serverTokenPath(dir)).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

test("Tailscale 地址是 100.64.0.0/10 里的 IPv4，别的网卡不算", () => {
  expect(tailnetAddress({
    en0: [{ address: "192.168.1.5", family: "IPv4", internal: false } as never],
    utun4: [{ address: "100.92.130.20", family: "IPv4", internal: false } as never],
  })).toBe("100.92.130.20");
  expect(tailnetAddress({ en0: [{ address: "100.200.1.1", family: "IPv4", internal: false } as never] })).toBeNull();
});
