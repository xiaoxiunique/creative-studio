import type { Job, StudioEvent, Work } from '../../server/types';

declare global { interface Window { SHIZHEN_TOKEN?: string; shizhen?: { isElectron: boolean; debug?: boolean; recentChanges(): Promise<string | undefined> } } }

export const token = () => window.SHIZHEN_TOKEN || localStorage.getItem('shizhenToken') || '';
export const setToken = (t: string) => localStorage.setItem('shizhenToken', t.trim());

async function call<T>(method: string, path: string, body?: unknown, form?: FormData, signal?: AbortSignal): Promise<T> {
  const headers: Record<string, string> = { Authorization: `Bearer ${token()}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(path, { method, headers, signal, body: form ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  if (r.ok && /^(audio|video)\//.test(r.headers.get('content-type') ?? '')) return await r.blob() as T;
  const data = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  if (!r.ok) throw new ApiError(r.status, (data as any)?.error ?? String(data));
  return data as T;
}

export class ApiError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

// fetch does not report upload progress. Keep the same auth and error contract.
function uploadWithProgress<T>(path: string, form: FormData, progress: (percent: number) => void) {
  return new Promise<T>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', path);
    xhr.setRequestHeader('Authorization', 'Bearer ' + token());
    xhr.responseType = 'json';
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && e.total) progress(Math.round(100 * e.loaded / e.total));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300 && xhr.response) resolve(xhr.response);
      else reject(new ApiError(xhr.status, xhr.response?.error || xhr.statusText || 'HTTP ' + xhr.status));
    };
    xhr.onerror = () => reject(new Error('网络连接失败'));
    xhr.send(form);
  });
}

export const api = {
  get: <T>(p: string) => call<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => call<T>('POST', p, b),
  preview: (p: string, b: object, signal: AbortSignal) => call<Blob>('POST', p, b, undefined, signal),
  patch: <T>(p: string, b: unknown) => call<T>('PATCH', p, b),
  delete: <T>(p: string) => call<T>('DELETE', p),
  upload: <T>(p: string, form: FormData, progress?: (percent: number) => void) =>
    progress ? uploadWithProgress<T>(p, form, progress) : call<T>('POST', p, undefined, form),
};

/** URL usable in <img>/<video> (they cannot send headers) */
export const fileUrl = (p: string) => `${p}${p.includes('?') ? '&' : '?'}token=${token()}`;

export function subscribe(listener: (e: StudioEvent) => void, onReconnect: () => void): () => void {
  let ws: WebSocket | null = null, closed = false, timer: ReturnType<typeof setTimeout>;
  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    ws = new WebSocket(`${proto}://${location.host}/ws?token=${token()}`);
    ws.onopen = onReconnect;
    ws.onmessage = (m) => { try { listener(JSON.parse(String(m.data))); } catch { /* ignore */ } };
    ws.onclose = () => { if (!closed) timer = setTimeout(open, 2000); };
  };
  open();
  return () => { closed = true; clearTimeout(timer); ws?.close(); };
}

export class JobCancelled extends Error {}

export async function waitJob(id: string): Promise<Job> {
  for (;;) {
    const j = await api.get<Job>(`/api/jobs/${id}`);
    if (j.status === 'cancelled') throw new JobCancelled('制作已取消');
    if (j.status === 'failed') throw new Error(j.error || '任务失败，请重试');
    if (j.status === 'interrupted') throw new Error('制作被中断，可以重新制作');
    if (j.status === 'done') return j;
    await new Promise((resolve) => setTimeout(resolve, 700));
  }
}

export const newClientId = () => `ui-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
export const videoUrl = (workId: string, n: number) => fileUrl(`/api/works/${workId}/versions/${n}/video`);

export function coverUrl(w: Work) {
  return fileUrl('/api/works/' + w.id + '/versions/' + w.currentVersion + '/cover?ts=' + w.coverUpdatedAt);
}
