import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize } from 'node:path';
import { onEvent } from '../events';
import { dataFile } from '../paths';
import { fail, HttpError, json, route, type Route } from './router';
import { agentRoutes } from './routes/agents';
import { materialRoutes } from './routes/materials';
import { projectRoutes } from './routes/projects';
import { workRoutes } from './routes/works';

const VERSION = '0.1.0';
const UI_DIST = join(import.meta.dir, '..', '..', 'ui', 'dist');

export function readOrCreateToken(): string {
  const f = dataFile('token');
  if (existsSync(f)) return readFileSync(f, 'utf8').trim();
  const t = randomBytes(32).toString('hex');
  writeFileSync(f, t, { mode: 0o600 });
  return t;
}

const routes: Route[] = [
  route('GET', '/api/health', () => json({ name: 'shizhen', version: VERSION })),
  ...projectRoutes, ...materialRoutes, ...workRoutes, ...agentRoutes,
];
const OPEN = new Set(['/api/health']);

/** extra routes registered by later modules (pairing etc.) */
export function addRoutes(r: Route[]) { routes.push(...r); }

function authorized(req: Request, url: URL, token: string): boolean {
  const h = req.headers.get('authorization');
  if (h === `Bearer ${token}`) return true;
  return req.method === 'GET' && url.searchParams.get('token') === token;
}

function serveUi(path: string): Response {
  const rel = normalize(path).replace(/^(\.\.[/\\])+/, '');
  const file = join(UI_DIST, rel);
  if (rel !== '/' && file.startsWith(UI_DIST) && existsSync(file) && !file.endsWith('/')) return new Response(Bun.file(file));
  const index = join(UI_DIST, 'index.html');
  return existsSync(index) ? new Response(Bun.file(index)) : new Response('界面还没构建：cd desktop && bun run build:ui', { status: 404 });
}

export function startServer(opts: { port: number; hostname?: string }): { url: string; token: string; stop(): void } {
  const token = readOrCreateToken();
  const server = Bun.serve<{ ok: true }>({
    port: opts.port,
    hostname: opts.hostname ?? '0.0.0.0',
    async fetch(req, server) {
      const url = new URL(req.url);
      const path = url.pathname;
      if (path === '/ws') {
        if (url.searchParams.get('token') !== token) return fail(401, '口令不对，请重新配对');
        return server.upgrade(req, { data: { ok: true } }) ? undefined : fail(400, '需要 WebSocket');
      }
      if (!path.startsWith('/api/')) return serveUi(path);
      if (!OPEN.has(path) && !authorized(req, url, token)) return fail(401, '口令不对，请重新配对');
      for (const r of routes) {
        if (r.method !== req.method) continue;
        const m = r.pattern.exec(path);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        try {
          const res = await r.handler(req, params, url);
          return res instanceof Response ? res : json(res);
        } catch (e) {
          if (e instanceof HttpError) return fail(e.status, e.message);
          const msg = (e as Error).message ?? String(e);
          return fail(msg.startsWith('未找到') ? 404 : 500, msg);
        }
      }
      return fail(404, `未找到接口 ${req.method} ${path}`);
    },
    websocket: {
      open(ws) { ws.subscribe('events'); },
      message() {},
    },
  });
  const off = onEvent((e) => server.publish('events', JSON.stringify(e)));
  return { url: `http://${server.hostname === '0.0.0.0' ? '127.0.0.1' : server.hostname}:${server.port}`, token, stop() { off(); server.stop(true); } };
}
