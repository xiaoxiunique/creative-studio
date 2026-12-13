import { emit, onEvent } from './events';
import { cachedScan, scanMaterial } from './media/footage';
import { enqueue } from './production/jobs';
import { stores } from './store';
import type { MaterialStage } from './types';
import { generateTopics, transcribeVoice } from './writing';

const DEFAULT_DEBOUNCE = 300_000;
const VISUAL_KINDS = new Set(['photo', 'screenshot', 'video']);

/** 素材状态只在这里改：界面靠它显示「处理中 / 已整理」。 */
export function markStage(id: string, stage: MaterialStage) {
  const m = stores.materials.get(id);
  if (!m || m.stage === stage) return;
  stores.materials.put({ ...m, stage });
  emit({ type: 'material', id });
}

/** 服务重启后把上次没处理完的素材重新排一遍。 */
export function resumeMaterials() {
  for (const m of stores.materials.all()) {
    if (m.stage !== 'ready' && m.stage !== 'failed') emit({ type: 'material', id: m.id });
  }
}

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
  // 一次只跑一个识别进程，批量上传时不会同时开一堆 swift/ffmpeg。
  let scanQueue = Promise.resolve();
  // Each whisper process loads its own model. A batch of voice attachments
  // must not launch a model per file, or retranscribe its own empty result.
  let voiceQueue = Promise.resolve();
  const voices = new Set<string>();
  const off = onEvent((e) => {
    if (e.type !== 'material') return;
    const m = stores.materials.get(e.id);
    if (!m) return;

    // 笔记、链接、已有文字的语音不用再识别；后面照旧参与选题触发。
    if (m.kind === 'note' || m.kind === 'link' || (m.kind === 'voice' && !m.file)) {
      if (m.stage !== 'ready') markStage(m.id, 'ready');
    }
    if (m.kind === 'voice' && m.file && !m.text) {
      if (voices.has(m.id)) return;
      voices.add(m.id);
      markStage(m.id, 'working');
      voiceQueue = voiceQueue.then(async () => {
        if (!voices.has(m.id)) return;
        try {
          await (opts.transcribe ?? transcribeVoice)(m.id);
          markStage(m.id, stores.materials.get(m.id)?.text ? 'ready' : 'failed');
        } catch (err) {
          console.error('语音转写失败', err);
          markStage(m.id, 'failed');
        }
      }).finally(() => voices.delete(m.id));
      return; // the transcription emits another material event
    }
    if (m.kind === 'voice' && m.text) {
      if (m.stage !== 'ready') markStage(m.id, 'ready');
    }
    if (VISUAL_KINDS.has(m.kind) && m.file) {
      if (cachedScan(m)) {
        if (m.stage !== 'ready') markStage(m.id, 'ready');
      } else if (!scanning.has(m.id)) {
        scanning.add(m.id);
        markStage(m.id, 'working');
        scanQueue = scanQueue.then(async () => {
          try {
            const result = await scan(m.id);
            markStage(m.id, result ? 'ready' : 'failed');
          } catch (err) {
            console.error('素材识别失败', err);
            markStage(m.id, 'failed');
          } finally {
            scanning.delete(m.id);
          }
        });
      }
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

