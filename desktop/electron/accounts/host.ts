import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { cp, mkdir } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join, relative, sep } from 'node:path';
import { clearPartition, closeWorker } from './ports';
import { setCdpPort } from './browser';
import { loginState, pasteLogin, presentLogin, setLoginToolbar, wechatLogin } from './login';
import { setKuaishouResources } from './platforms/kuaishou';
import { checkXhs, publishXhs } from './platforms/xhs';
import { checkDouyin, publishDouyin } from './platforms/douyin';
import { checkChannels, publishChannels } from './platforms/channels';
import { checkWeibo, publishWeibo } from './platforms/weibo';
import { checkKuaishou, publishKuaishou } from './platforms/kuaishou';
import { checkBilibili, publishBilibili } from './platforms/bilibili';
import {
  errorMessage, isPlatformError, PLATFORMS, type AccountRef, type PackageInput, type PlatformId, type Profile,
} from './types';

/// Electron 主进程里的本机账号服务：只监听 127.0.0.1，口令写在数据目录的 publish-bridge.json。
/// Bun 服务读同一个文件来调用；只跑 bun run server 时文件不存在，界面会显示「发布需要打开桌面客户端」。

interface HostConfig {
  home: string;
  resources: string;
  cdpPort: number;
  shushuHome: string;
}

let infoFile = '';

async function check(account: AccountRef) {
  switch (account.platform) {
    case 'xiaohongshu': return checkXhs(account);
    case 'douyin': return checkDouyin(account);
    case 'channels': return checkChannels(account);
    case 'weibo': return checkWeibo(account);
    case 'kuaishou': return checkKuaishou(account);
    case 'bilibili': return checkBilibili(account);
  }
}

async function publish(account: AccountRef, pkg: PackageInput) {
  switch (account.platform) {
    case 'xiaohongshu': return publishXhs(account, pkg);
    case 'douyin': return publishDouyin(account, pkg);
    case 'channels': return publishChannels(account, pkg);
    case 'weibo': return publishWeibo(account, pkg);
    case 'kuaishou': return publishKuaishou(account, pkg);
    case 'bilibili': return publishBilibili(account, pkg);
  }
}

function platformOf(value: unknown): PlatformId {
  if (typeof value !== 'string' || !PLATFORMS.includes(value as PlatformId)) throw new Error('未知平台');
  return value as PlatformId;
}

async function readBody(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('请求体不是合法的 JSON'); }
}

function send(res: ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function cors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
}

const SKIP_DIRS = new Set([
  'Cache', 'Code Cache', 'GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache',
  'GraphiteDawnCache', 'ShaderCache', 'VideoDecodeStats',
]);

/** 只读复制薯薯的整个账号分区；Cache 之类的可再生目录跳过。 */
async function copyPartition(source: string, destination: string) {
  const root = realpathSync(source);
  await mkdir(destination, { recursive: true });
  await cp(root, destination, {
    recursive: true, preserveTimestamps: true,
    filter: (path) => {
      const rel = relative(root, path);
      return !rel || !SKIP_DIRS.has(rel.split(sep)[0]);
    },
  });
  chmodSync(destination, 0o700);
}

export function startHost(config: HostConfig): { close(): void } {
  setCdpPort(config.cdpPort);
  setKuaishouResources(config.resources);
  const token = randomBytes(32).toString('hex');
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const path = url.pathname;
    cors(res);
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const auth = req.headers.authorization;
    const allowed = auth === `Bearer ${token}` || url.searchParams.get('token') === token;
    if (!allowed) return send(res, 401, { error: '口令不对' });
    try {
      if (path === '/health') return send(res, 200, { ok: true });
      if (path === '/login/state') return send(res, 200, await loginState(String(url.searchParams.get('session') ?? '')));
      if (path === '/login' && req.method === 'POST') {
        const body = await readBody(req);
        const result = await presentLogin(platformOf(body.platform), body.relogin ?? null);
        if (!result) return send(res, 409, { error: '登录窗口已关闭，没有添加账号' });
        return send(res, 200, result);
      }
      if (path === '/login/paste' && req.method === 'POST') {
        const body = await readBody(req);
        return send(res, 200, await pasteLogin(String(url.searchParams.get('session') ?? ''), String(body.text ?? '')));
      }
      if (path === '/login/wechat' && req.method === 'POST') {
        return send(res, 200, await wechatLogin(String(url.searchParams.get('session') ?? '')));
      }
      if (path === '/accounts/import' && req.method === 'POST') {
        const body = await readBody(req);
        const sourcePartition = String(body.sourcePartition ?? '');
        const name = sourcePartition.replace(/^persist:/, '');
        if (!sourcePartition.startsWith('persist:acct-') || !/^acct-[A-Za-z0-9-]+$/.test(name))
          return send(res, 400, { error: '不是薯薯的账号分区' });
        const root = join(config.shushuHome, 'Partitions');
        const source = join(root, name);
        if (!existsSync(source)) return send(res, 404, { error: '薯薯的分区已经不存在，可能需要重新登录' });
        try {
          const realRoot = realpathSync(root);
          const realSource = realpathSync(source);
          if (!realSource.startsWith(realRoot + sep)) return send(res, 400, { error: '分区路径不在薯薯目录里' });
          const destinationName = `acct-${randomUUID()}`;
          await copyPartition(realSource, join(config.home, 'Partitions', destinationName));
          console.log(`[accounts] 已导入薯薯分区 ${name} → ${destinationName}`);
          return send(res, 200, { partition: `persist:${destinationName}` });
        } catch (e) {
          return send(res, 500, { error: `复制分区失败：${errorMessage(e)}` });
        }
      }
      if (path === '/accounts/check' && req.method === 'POST') {
        const body = await readBody(req);
        const account = body.account as AccountRef;
        try {
          return send(res, 200, await check(account));
        } catch (error) {
          if (isPlatformError(error)) {
            const status = error.kind === 'loginRequired' ? 'expired'
              : error.kind === 'riskVerification' ? 'verify'
                : error.kind === 'accountBanned' ? 'banned' : 'error';
            return send(res, 200, { status, detail: error.message });
          }
          return send(res, 200, { status: 'error', detail: errorMessage(error) });
        }
      }
      if (path === '/accounts/remove' && req.method === 'POST') {
        const body = await readBody(req);
        if (body.accountId) closeWorker(String(body.accountId));
        if (body.partition) await clearPartition(String(body.partition));
        return send(res, 200, { ok: true });
      }
      if (path === '/publish' && req.method === 'POST') {
        const body = await readBody(req);
        const account = body.account as AccountRef;
        const pkg = body.pkg as PackageInput;
        if (!existsSync(pkg.video)) return send(res, 409, { error: `找不到视频：${pkg.video}` });
        if (pkg.cover && !existsSync(pkg.cover)) return send(res, 409, { error: `找不到封面：${pkg.cover}` });
        try {
          const result = await publish(account, pkg);
          return send(res, 200, result);
        } catch (error) {
          if (isPlatformError(error)) return send(res, 409, { error: error.message, kind: error.kind });
          return send(res, 500, { error: errorMessage(error) });
        }
      }
      return send(res, 404, { error: '没有这个接口' });
    } catch (error) {
      return send(res, 400, { error: errorMessage(error) });
    }
  });
  server.requestTimeout = 0;
  server.timeout = 0;
  server.headersTimeout = 0;
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    infoFile = join(config.home, 'publish-bridge.json');
    setLoginToolbar(`http://127.0.0.1:${port}`, token);
    writeFileSync(infoFile, JSON.stringify({ port, token, pid: process.pid }), { mode: 0o600 });
    chmodSync(infoFile, 0o600);
    console.log(`[accounts] 本机账号服务 http://127.0.0.1:${port}`);
  });
  return {
    close() {
      server.close();
      try { unlinkSync(infoFile); } catch { /* already gone */ }
    },
  };
}

export type { Profile };
