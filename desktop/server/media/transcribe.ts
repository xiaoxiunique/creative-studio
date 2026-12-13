import { rmSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import type { Word } from '../types';

const MODEL = process.env.SHIZHEN_WHISPER_MODEL || 'mlx-community/whisper-large-v3-turbo';

// Voice uploads and finished films share one local model slot.
let available = Promise.resolve();
export function inSpeechQueue<T>(run: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  const task = available.then(() => {
    signal?.throwIfAborted();
    return run();
  });
  available = task.then(() => {}, () => {});
  if (!signal) return task;
  return new Promise<T>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    task.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

export function transcribe(mediaPath: string, signal?: AbortSignal): Promise<Word[]> {
  return inSpeechQueue(() => recognize(mediaPath, signal), signal);
}

export async function extractSpeech(media: string, wav: string, signal?: AbortSignal) {
  // Anchor the decoded samples to presentation time, not the first audible packet.
  await runCommand(['ffmpeg','-y','-i',media,'-map','0:a:0','-af','aresample=16000:async=1:first_pts=0',
    '-ac','1',wav], tmpdir(), 600000, undefined, signal);
}

async function recognize(mediaPath: string, signal?: AbortSignal): Promise<Word[]> {
  signal?.throwIfAborted();
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-asr-'));
  try {
    const wav = join(dir, 'audio.wav');
    await extractSpeech(mediaPath, wav, signal);
    await runCommand(['mlx_whisper', wav, '--model', MODEL, '--language', 'zh', '--word-timestamps', 'True',
      '--output-format', 'json', '--output-dir', dir], dir, 30 * 60 * 1000, undefined, signal);
    const json = readdirSync(dir).find((f) => f.endsWith('.json'));
    if (!json) throw new Error('转写没有产出结果');
    const out = JSON.parse(readFileSync(join(dir, json), 'utf8'));
    return (out.segments ?? []).flatMap((s: any) => (s.words ?? []).map((w: any) => ({
      text: String(w.word).trim(), start: Number(w.start), end: Number(w.end),
    }))).filter((w: Word) => w.text);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
