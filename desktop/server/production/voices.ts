import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { voices } from '../../../engine/creation-voices.json';
import { runCommand } from '../agents/run';
import { HttpError } from '../http/router';
import { macVoices } from './narrate';

const engine = resolve(import.meta.dir, '../../../engine');
const missing = '未配置 Fish Audio，已改用晓晓。';

function fishKey() {
  try { return parseEnv(readFileSync(join(engine, '.env'), 'utf8')).FISH_API_KEY?.trim() ?? ''; }
  catch { return ''; }
}

export function voiceDefaults(key = fishKey()) {
  return key ? { defaultVoice: 'podcast' } : { defaultVoice: 'xiaoxiao', notice: missing };
}

export const availableVoices = [
  ...voices.map(({ id, title, summary }) => ({ id, title, summary })),
  ...macVoices.map(({ id, title }) => ({ id, title, summary: 'Mac 本地配音' })),
];

function config(id: string) {
  if (id === 'none') return null;
  const local = macVoices.find(v => v.id === id);
  if (local) return { voice: local.name, rate: 'local' };
  const entry = voices.find(v => v.id === id);
  const voice = entry?.spec.match(/voice:\s*'([^']+)'/)?.[1];
  if (!entry || !voice) throw new HttpError(400, '请选择有效音色');
  return { voice, rate: entry.spec.match(/rate:\s*'([^']+)'/)?.[1],
    engine: entry.summary === 'Fish Audio' ? 'fish' : 'edge' };
}

export async function withVoiceFallback(id: string, run: (id: string, key?: string) => Promise<void>,
  signal: AbortSignal, key = fishKey()): Promise<{ id: string; notice?: string }> {
  signal.throwIfAborted();
  if (config(id)?.engine !== 'fish') {
    await run(id);
    return { id };
  }
  if (key) {
    try {
      await run(id, key);
      return { id };
    } catch {
      signal.throwIfAborted();
    }
  }
  await run('xiaoxiao');
  return { id: 'xiaoxiao', notice: key ? 'Fish Audio 请求失败，已改用晓晓。' : missing };
}

// Only this trusted preflight needs a credential. Scene rendering reuses its audio cache.
export async function prepareVoice(dir: string, shots: { caption: string }[], requested: string,
  signal: AbortSignal, sample = false) {
  const result = await withVoiceFallback(requested, async (id, key) => {
    const voice = config(id);
    writeFileSync(join(dir, 'storyboard.json'), JSON.stringify({ shots, voice }));
    if (!voice) return;
    const { PATH, HOME, TMPDIR, LANG } = process.env;
    const env = { PATH, HOME, TMPDIR, LANG, ...(key ? { FISH_API_KEY: key } : {}) };
    await runCommand([process.execPath, '--no-env-file', '--no-install', join(import.meta.dir, 'motionVoice.mjs'),
      dir, ...(sample ? ['--sample'] : [])], engine, sample ? 60000 : 1800000, undefined, signal, env);
  }, signal);
  return { ...result, voice: config(result.id) };
}

export async function sampleVoice(id: string, signal: AbortSignal) {
  if (id === 'none' || !availableVoices.some(v => v.id === id)) throw new HttpError(400, '请选择可试听的音色');
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-voice-'));
  try {
    const { id: voice, notice } = await prepareVoice(dir, [{ caption: '我让拾帧里的 AI 长了眼睛。' }], id, signal, true);
    return { voice, notice, audio: readFileSync(join(dir, 'sample.m4a')).toString('base64') };
  } catch {
    signal.throwIfAborted();
    throw new HttpError(502, '试听失败，请检查网络或使用本地音色');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
