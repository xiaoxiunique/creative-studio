import { emit, onEvent } from './events';
import { cachedScan, scanMaterial } from './media/footage';
import { enqueue } from './production/jobs';
import { stores } from './store';
import { generateTopics, transcribeVoice } from './writing';

const DEFAULT_DEBOUNCE = 300_000;
const VISUAL_KINDS = new Set(['photo', 'screenshot', 'video']);

/** New material in a project whose settings include a material trigger → one topics job per quiet period. */
export function startTriggers(opts: {
  debounceMs?: number;
  generate?: (projectId: string) => Promise<unknown>;
  transcribe?: (materialId: string) => Promise<void>;
  scan?: (materialId: string) => Promise<unknown>;
} = {}): () => void {
  const wait = opts.debounceMs ?? DEFAULT_DEBOUNCE;
  const generate = opts.generate ?? ((projectId: string) =>
    Promise.resolve(enqueue('topics', { projectId }, () => generateTopics(projectId).then(() => {}))));
  const scan = opts.scan ?? scanMaterial;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const scanning = new Set<string>();
  // Each whisper process loads its own model. A batch of voice attachments
  // must not launch a model per file, or retranscribe its own empty result.
  let voiceQueue = Promise.resolve();
  const voices = new Set<string>();
  const off = onEvent((e) => {
    if (e.type !== 'material') return;
    const m = stores.materials.get(e.id);
    if (!m) return;
    if (m.kind === 'voice' && m.file && !m.text) {
      if (voices.has(m.id)) return;
      voices.add(m.id);
      voiceQueue = voiceQueue.then(async () => {
        if (voices.has(m.id)) await (opts.transcribe ?? transcribeVoice)(m.id);
      }).catch(err => console.error('语音转写失败', err)).finally(() => voices.delete(m.id));
      return; // the transcription emits another material event
    }
    if (VISUAL_KINDS.has(m.kind) && m.file && !cachedScan(m) && !scanning.has(m.id)) {
      scanning.add(m.id);
      Promise.resolve(scan(m.id))
        .then((res) => { if (res) emit({ type: 'material', id: m.id }); })
        .catch((err) => console.error('素材识别失败', err))
        .finally(() => scanning.delete(m.id));
    }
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
  return () => { off(); voices.clear(); timers.forEach(clearTimeout); timers.clear(); };
}
