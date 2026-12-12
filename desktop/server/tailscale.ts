import { networkInterfaces } from 'node:os';
import { isTailnetIP, startServer } from './http/app';

/** The CGNAT range alone doesn't prove that an interface belongs to Tailscale. */
export function startDesktop(port: number) {
  let phone: ReturnType<typeof startServer> | undefined;
  let address: string | undefined;
  const local = startServer({ port, phoneAddress: () => address });

  async function sync() {
    const ips = Object.values(networkInterfaces()).flatMap((list) =>
      (list ?? []).map((entry) => entry.address).filter(isTailnetIP));
    if (address && ips.includes(address)) return;
    phone?.stop();
    phone = undefined;
    address = undefined;
    if (!ips.length) return;
    const cli = Bun.which('tailscale') ?? '/Applications/Tailscale.app/Contents/MacOS/Tailscale';
    const proc = Bun.spawn([cli, 'ip', '-4'], { stdout: 'pipe', stderr: 'ignore', timeout: 3000 });
    const ip = (await new Response(proc.stdout).text()).trim();
    if ((await proc.exited) !== 0 || !ips.includes(ip)) return;
    phone = startServer({ port: Number(new URL(local.url).port), hostname: ip });
    address = ip;
    console.log(`拾帧手机端已连接 Tailscale：${phone.url}`);
  }

  async function watch() {
    try { await sync(); }
    catch { console.warn('拾帧暂时无法监听 Tailscale，稍后自动重试'); }
    setTimeout(watch, 5000).unref();
  }
  void watch();
}
