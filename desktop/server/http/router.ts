import { statSync } from 'node:fs';

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type Params = Record<string, string>;
export type Handler = (req: Request, params: Params, url: URL) => Response | Promise<Response> | unknown;
export interface Route { method: string; pattern: RegExp; keys: string[]; handler: Handler }

export function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp('^' + path.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { method, pattern, keys, handler };
}

export const json = (data: unknown, status = 200) => Response.json(data, { status });
export const fail = (status: number, error: string) => Response.json({ error }, { status });

export async function body<T = any>(req: Request): Promise<T> {
  try { return await req.json(); } catch { throw new HttpError(400, '请求体不是合法的 JSON'); }
}

/** Serve a file with Range support (iOS AVPlayer and <video> need 206). */
export function serveFile(path: string, req: Request, type?: string): Response {
  const file = Bun.file(path);
  const size = file.size;
  // 图片和视频带 ETag，重复打开时走 304，不再整份重传。
  const stat = statSync(path, { throwIfNoEntry: false });
  const etag = stat ? '"' + size + '-' + Math.floor(stat.mtimeMs) + '"' : undefined;
  const headers: Record<string, string> = {
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=60',
    ...(etag ? { ETag: etag, 'Last-Modified': new Date(stat!.mtimeMs).toUTCString() } : {}),
    ...(type ? { 'Content-Type': type } : {}),
  };
  if (etag && req.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers });
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') ?? '');
  if (!m) return new Response(file, { headers: { ...headers, 'Content-Length': String(size) } });
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  let end = m[1] && m[2] ? Number(m[2]) : size - 1;
  end = Math.min(end, size - 1);
  if (start < 0 || start > end) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
  return new Response(file.slice(start, end + 1), {
    status: 206, headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': String(end - start + 1) },
  });
}
