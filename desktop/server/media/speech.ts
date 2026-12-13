import { stores } from '../store';
import { emit } from '../events';
import { home } from '../paths';
import type { Segment, Word } from '../types';
import { transcribe } from './transcribe';
import { runCommand } from '../agents/run';
import { dirname } from 'node:path';

export function assignSpeech(shots: Segment[], words: Word[]) {
  const text = shots.map(() => '');
  for (const w of words) {
    const t = (w.start + w.end) / 2;
    const i = shots.findIndex(({ src }) => src.start <= t && t < src.end);
    if (i >= 0) text[i] += w.text;
  }
  shots.forEach((s, i) => { s.speech = text[i]; });
}

let recognize = transcribe;
export function setRecognizerForTest(fn?: typeof transcribe) { recognize = fn ?? transcribe; }

// Do not substitute a model's description for missing audio evidence.
export async function readSpeech(video: string, shots: Segment[], log: (line: string) => void, signal: AbortSignal) {
  try {
    const { stdout } = await runCommand(['ffprobe','-v','error','-select_streams','a:0','-show_entries',
      'stream=index','-of','csv=p=0',video],dirname(video),60000,undefined,signal);
    if (!stdout.trim()) { assignSpeech(shots, []); return; }
    log('正在转写成片声音');
    assignSpeech(shots, await recognize(video, signal));
  } catch {
    signal.throwIfAborted();
    for (const shot of shots) delete shot.speech;
    log('成片转写不可用，请听原片核对');
  }
}

const tasks = new Map<string, { id: string; controller: AbortController; done: Promise<void> }>();

export function startSpeech(id: string, n: number, video: string, segments: Segment[]) {
  if (tasks.has(video)) return;
  const origin = home();
  const controller = new AbortController();
  const shots = segments.map(s => ({ ...s, speech: undefined }));
  const done = readSpeech(video, shots, () => {}, controller.signal).then(() => {
    if (controller.signal.aborted || origin !== home()) return;
    if (stores.works.finishSpeech(id, n, video, shots.map(s => s.speech))) emit({ type: 'work', id });
  }).catch(error => {
    if (!controller.signal.aborted) console.warn('无法更新成片转写', error);
  }).finally(() => tasks.delete(video));
  tasks.set(video, { id, controller, done });
}

export function resumeSpeech() {
  for (const work of stores.works.all()) for (const v of work.versions) {
    if (v.video && v.edit.segments.some(s => s.speechPending)) startSpeech(work.id, v.n, v.video, v.edit.segments);
  }
}

export function stopSpeech(id?: string) {
  const pending = [...tasks.values()].filter(task => !id || task.id === id);
  for (const task of pending) task.controller.abort();
  return Promise.all(pending.map(task => task.done));
}

export const waitForSpeech = (video: string) => tasks.get(video)?.done;
