import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";
import type { PhonePairingInfo, RegenerateTokenResult } from "@shared/types";
import { ensureServerToken, isBackendPortOpen, regenerateServerToken, SERVER_PORT } from "./backend";

/** Tailscale 给的 IPv4（100.64.0.0/10）；没连 Tailscale 就是 null */
export function tailnetAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): string | null {
  for (const list of Object.values(interfaces)) {
    for (const i of list ?? []) {
      if (i.family !== "IPv4" || i.internal) continue;
      const [a, b] = i.address.split(".").map(Number);
      if (a === 100 && b >= 64 && b <= 127) return i.address;
    }
  }
  return null;
}

/// 手机扫码连接：把本机 Tailscale IPv4 + shizhen-server 端口和令牌拼成 `shizhen://pair?...`。

/** 拼出手机端可扫 / 可直接打开的配对链接 */
export function buildPairingLink(tailscaleIp: string, port: number, token: string): string {
  const serverUrl = `http://${tailscaleIp}:${port}`;
  const params = new URLSearchParams({ url: serverUrl, token });
  return `shizhen://pair?${params.toString()}`;
}

/** 根据网卡、端口与令牌组装设置页「连接手机」所需的信息（纯函数，方便单测） */
export function buildPhonePairingInfo(options: {
  tailscaleIp: string | null;
  port?: number;
  token: string;
  backendRunning: boolean;
}): PhonePairingInfo {
  const port = options.port ?? SERVER_PORT;
  const tailscaleIp = options.tailscaleIp?.trim() || null;
  const token = options.token.trim();
  const hasToken = token.length > 0;
  const serverUrl = tailscaleIp ? `http://${tailscaleIp}:${port}` : null;
  const pairUrl = tailscaleIp && hasToken ? buildPairingLink(tailscaleIp, port, token) : null;
  return { tailscaleIp, port, serverUrl, pairUrl, hasToken, backendRunning: options.backendRunning };
}

/** 读取当前手机配对信息（若尚未生成服务端令牌，会自动创建一个） */
export async function getPhonePairingInfo(): Promise<PhonePairingInfo> {
  const tailscaleIp = tailnetAddress();
  const token = ensureServerToken();
  const backendRunning = await isBackendPortOpen(SERVER_PORT);
  return buildPhonePairingInfo({ tailscaleIp, port: SERVER_PORT, token, backendRunning });
}

/** 重新生成服务端令牌并返回最新的手机配对信息 */
export async function regeneratePhonePairing(): Promise<RegenerateTokenResult> {
  const { token, restarted, externalRunning } = await regenerateServerToken();
  const tailscaleIp = tailnetAddress();
  const backendRunning = await isBackendPortOpen(SERVER_PORT);
  return {
    info: buildPhonePairingInfo({ tailscaleIp, port: SERVER_PORT, token, backendRunning }),
    restarted,
    externalRunning,
  };
}
