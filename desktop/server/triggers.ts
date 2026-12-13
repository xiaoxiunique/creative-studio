import { emit, onEvent } from './events';
import { enqueue } from './production/jobs';
import { stores } from './store';
import type { Material } from './types';
import { contentKey, pendingMaterial, understand, type UnderstandingTools } from './understanding';
import { generateTopics } from './writing';

const DEFAULT_DEBOUNCE = 300_000;

function save(m: Material) {
  stores.materials.put(m);
  emit({ type: 'material', id: m.id });
}

function stale(m: Material) {
  return !m.stage || (m.stage === 'ready' && !m.understanding)
    || (m.understandingKey && m.understandingKey !== contentKey(m))
    || (m.stage === 'failed' && !m.understandingError);
}

// 旧版 ready 仅代表识别完成。失败项等作者重试，不在每次启动时重复请求。
export function resumeMaterials() {
  for (const m of stores.materials.all()) {
    if (m.stage === 'pending' || m.stage === 'working' || stale(m)) save(pendingMaterial(m));
  }
}

export function startTriggers(opts: UnderstandingTools & {
  debounceMs?: number;
  generate?: (projectId: string) => Promise<unknown>;
} = {}): () => void {
  const wait = opts.debounceMs ?? DEFAULT_DEBOUNCE;
  const generate = opts.generate ?? ((projectId: string) =>
    Promise.resolve(enqueue('topics', { projectId }, () => generateTopics(projectId).then(() => {}))));
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const queued = new Set<string>();
  let queue = Promise.resolve();
  let stopped = false;

  async function processOne(id: string) {
    queued.delete(id);
    if (stopped) return;
    const m = stores.materials.get(id);
    if (m?.stage !== 'pending') return;
    const key = contentKey(m);
    save({ ...m, stage: 'working' });
    const { transcript, understanding, understandingError } = await understand(m, opts);
    if (stopped) return;
    // 排队时只保存 ID。运行中删除、改说明或人工校订均不能被迟到的结果覆盖。
    const current = stores.materials.get(id);
    if (current?.stage !== 'working') return;
    if (contentKey(current) !== key) return save(pendingMaterial(current));
    const next = { ...current, text: transcript ?? current.text };
    save({ ...next, stage: understanding ? 'ready' : 'failed', understandingKey: contentKey(next),
      understanding, understandingError });
  }

  const off = onEvent((e) => {
    if (e.type !== 'material') return;
    const m = stores.materials.get(e.id);
    if (!m) return;
    if (stale(m)) return save(pendingMaterial(m));
    if (m.stage === 'pending' && !queued.has(m.id)) {
      queued.add(m.id);
      queue = queue.then(() => processOne(m.id)).catch(err => console.error('素材理解失败', err));
    }
    if (m.stage !== 'ready') return;
    const p = m.projectId ? stores.projects.get(m.projectId) : undefined;
    if (!p?.settings.triggers.some((t) => t.kind === 'material')) return;
    clearTimeout(timers.get(p.id));
    timers.set(p.id, setTimeout(() => {
      timers.delete(p.id);
      if (!stores.projects.get(p.id)?.settings.triggers.some(t => t.kind === 'material')) return;
      if (stores.jobs.active().some(j => j.projectId === p.id && j.kind === 'topics')) return;
      generate(p.id).catch((err) => console.error('自动出选题失败', err));
    }, wait));
  });
  return () => { stopped = true; off(); timers.forEach(clearTimeout); timers.clear(); };
}
