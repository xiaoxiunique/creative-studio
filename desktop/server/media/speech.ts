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
