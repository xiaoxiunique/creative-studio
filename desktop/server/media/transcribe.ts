import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import type { Word } from '../types';

const MODEL = process.env.SHIZHEN_WHISPER_MODEL || 'mlx-community/whisper-large-v3-turbo';

export async function transcribe(mediaPath: string): Promise<Word[]> {
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-asr-'));
  const wav = join(dir, 'audio.wav');
  await runCommand(['ffmpeg', '-y', '-i', mediaPath, '-ac', '1', '-ar', '16000', wav], dir, 10 * 60 * 1000);
  await runCommand(['mlx_whisper', wav, '--model', MODEL, '--language', 'zh', '--word-timestamps', 'True',
    '--output-format', 'json', '--output-dir', dir], dir, 30 * 60 * 1000);
  const json = readdirSync(dir).find((f) => f.endsWith('.json'));
  if (!json) throw new Error('转写没有产出结果');
  const out = JSON.parse(readFileSync(join(dir, json), 'utf8'));
  return (out.segments ?? []).flatMap((s: any) => (s.words ?? []).map((w: any) => ({
    text: String(w.word).trim(), start: Number(w.start), end: Number(w.end),
  }))).filter((w: Word) => w.text);
}
