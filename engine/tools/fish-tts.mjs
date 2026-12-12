// Fish Audio 配音：文案 → WAV/MP3，按标点切成 <=400 字的分段，分段缓存在 .cache/fish-tts/。
// usage: bun tools/fish-tts.mjs "文案" [--out downloads] [--name 文件名] [--voice podcast|manbo|adxuejie|xuezhang|jihe|dengziqi|danzifeidudu|ID] [--model s2.1-pro-free] [--format wav] [--key KEY] [--force]
//        bun tools/fish-tts.mjs --file 文案.txt
//        echo "文案" | bun tools/fish-tts.mjs
// 需要 FISH_API_KEY（fish.audio → Developer → API keys）。--voice 可以填模型 ID，也可以用 VOICES 里的别名：
//   podcast（默认，「真人播客女」）/ manbo（「曼波」）/ adxuejie（「AD学姐」）/ xuezhang（「高效学习学长」）/
//   jihe（「几何女声」）/ dengziqi（「邓紫琪」）/ danzifeidudu（「胆子肥嘟嘟」）。
// 文案里可以写情绪 / 音频标签（S2 系列，方括号，插在句首、句中、词间都行）：
//   [笑着说] [叹气] [laughing] [excited] [whisper] [singing] [pause] [emphasis]，也支持自由描述如 [压低声音说]。
//   标签只影响这一处怎么念，不会被念出来；效果随音色和 --model 变（s2-pro / drama-3 控制力更强，免费档弱一些）。
//   做视频时字幕要用一份去掉标签的干净文案；分段时不会把标签切断。
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
loadEnv();
const ENDPOINT = (process.env.FISH_API_ENDPOINT ?? 'https://api.fish.audio/v1/tts').replace(/\/+$/, '');
const CACHE = `${ROOT}/.cache/fish-tts`;
const MAX_CHARS = 400;
const DEFAULT_VOICE = '253a9a0eab08494090306509ddf03962';
const DEFAULT_MODEL = 's2.1-pro-free';
const VOICES = {
  podcast: { id: DEFAULT_VOICE, title: '真人播客女' },
  manbo: { id: '21b8a92b344b4ea5bb843e2c4afe8959', title: '曼波' },
  adxuejie: { id: '7f92f8afb8ec43bf81429cc1c9199cb1', title: 'AD学姐' },
  xuezhang: { id: '2214a1f16c494b62adf195a21dfdeab2', title: '高效学习学长' },
  jihe: { id: 'cf71d823861b4e0eadff1672d646da36', title: '几何女声' },
  dengziqi: { id: '3b55b3d84d2f453a98d8ca9bb24182d6', title: '邓紫琪' },
  danzifeidudu: { id: '0af63cd2216440499e5f75579ee9c8b2', title: '胆子肥嘟嘟' },
};
const USAGE = 'usage: bun tools/fish-tts.mjs "文案" [--out downloads] [--name 文件名] [--voice podcast|manbo|adxuejie|xuezhang|jihe|dengziqi|danzifeidudu|ID] [--model s2.1-pro-free] [--format wav] [--key KEY] [--force]';

function loadEnv() {
  const file = `${ROOT}/.env`;
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
}

function parseArgs(argv) {
  const opts = { out: `${ROOT}/downloads`, name: '', voice: DEFAULT_VOICE, model: DEFAULT_MODEL, format: 'wav', force: false, text: '', file: '' };
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--force') { opts.force = true; continue; }
    if (['--out', '--name', '--voice', '--model', '--format', '--key', '--file'].includes(a)) {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} 缺少参数值`);
      if (a === '--key') opts.key = v;
      else if (a === '--file') opts.file = v;
      else opts[a.slice(2)] = v;
      continue;
    }
    if (a.startsWith('--')) throw new Error(`未知参数：${a}`);
    words.push(a);
  }
  opts.key = (opts.key ?? process.env.FISH_API_KEY ?? '').trim();
  opts.text = words.join(' ').trim();
  opts.voice = opts.voice.trim();
  opts.model = opts.model.trim();
  if (VOICES[opts.voice]) opts.voice = VOICES[opts.voice].id;
  if (!opts.voice) throw new Error('--voice 不能为空（fish.audio 模型页链接里的 ID）');
  if (!['wav', 'mp3'].includes(opts.format)) throw new Error('--format 只支持 wav 或 mp3');
  return opts;
}

async function readText(opts) {
  if (opts.file) return readFileSync(opts.file === '-' ? 0 : opts.file, 'utf8');
  if (opts.text) return opts.text;
  if (!process.stdin.isTTY) return Bun.stdin.text();
  return '';
}

/** 按标点切分，每段不超过 max 字；句号优先，其次逗号，实在没有就硬切。 */
function splitText(text, max = MAX_CHARS) {
  let rest = text.replace(/\s+/g, ' ').trim();
  const parts = [];
  while (rest.length > max) {
    let cut = -1;
    for (const marks of ['。！？；…!?;', '，、,:']) {
      for (let i = max; i > max * 0.6; i--) {
        if (marks.includes(rest[i - 1])) { cut = i; break; }
      }
      if (cut > 0) break;
    }
    if (cut < 0) cut = max;
    const open = rest.lastIndexOf('[', cut - 1);
    if (open > 0 && open > rest.lastIndexOf(']', cut - 1)) cut = open;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

function safeStem(s) {
  return (
    (s || 'fish')
      .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 40) || 'fish'
  );
}

function isWav(buf) {
  return buf.length > 44 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WAVE';
}

function cacheHash(text, opts) {
  return createHash('sha256').update(`${text}\u0000${opts.voice}\u0000${opts.model}`).digest('hex');
}

async function synthesize(text, opts) {
  const hash = cacheHash(text, opts);
  const cached = `${CACHE}/${hash}.wav`;
  if (!opts.force && existsSync(cached) && statSync(cached).size > 44) return { file: cached, cached: true };

  if (!opts.key) {
    throw new Error('缺少 Fish Audio API key：在 .env 里设置 FISH_API_KEY=<key>（fish.audio → Developer → API keys），或加 --key');
  }

  const response = await fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${opts.key}`,
      'Content-Type': 'application/json',
      model: opts.model,
    },
    body: JSON.stringify({ text, reference_id: opts.voice, format: 'wav' }),
    signal: AbortSignal.timeout(300_000),
  }).catch(() => {
    throw new Error('请求 Fish Audio 失败（网络错误或超时）');
  });

  const buf = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    let msg = '';
    try {
      msg = JSON.parse(buf.toString('utf8')).message ?? '';
    } catch {
      msg = buf.toString('utf8').slice(0, 160);
    }
    if (response.status === 401) {
      throw new Error(`Fish Audio 拒绝了这个 key（HTTP 401）${msg ? `：${msg}` : ''}。检查 .env 的 FISH_API_KEY 或加 --key`);
    }
    if (response.status === 402) throw new Error(`Fish Audio 余额不足（HTTP 402）${msg ? `：${msg}` : ''}，去 fish.audio 充值`);
    throw new Error(`Fish Audio 合成失败（HTTP ${response.status}）${msg ? `：${msg}` : ''}`);
  }
  if (!isWav(buf)) throw new Error(`Fish Audio 返回的不是有效 WAV：${buf.toString('utf8').slice(0, 160)}`);

  mkdirSync(CACHE, { recursive: true });
  const part = `${cached}.part`;
  writeFileSync(part, buf);
  renameSync(part, cached);
  return { file: cached, cached: false };
}

function concat(files, out) {
  const list = `${CACHE}/concat-${process.pid}.txt`;
  writeFileSync(list, files.map(f => `file '${f.replace(/'/g, "'\\''")}'`).join('\n'));
  const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c:a', 'pcm_s16le', '-ar', '44100', out], { stdio: 'inherit' });
  rmSync(list, { force: true });
  if (ff.status !== 0) throw new Error('ffmpeg 拼接分段音频失败');
}

function toMp3(wav, out) {
  const ff = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-c:a', 'libmp3lame', '-b:a', '128k', out], { stdio: 'inherit' });
  if (ff.status !== 0) throw new Error('ffmpeg 转 MP3 失败');
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const text = (await readText(opts)).trim();
  if (!text) {
    console.error(USAGE);
    process.exit(1);
  }

  const hash = cacheHash(text, opts);
  const stem = opts.name ? safeStem(opts.name) : `${safeStem(text.slice(0, 20))}-${hash.slice(0, 8)}`;
  const isFilePath = /\.(wav|mp3)$/i.test(opts.out);
  const out = isFilePath ? resolve(opts.out) : resolve(opts.out, `${stem}.${opts.format}`);
  mkdirSync(dirname(out), { recursive: true });

  const parts = splitText(text);
  const files = [];
  let fresh = 0;
  for (let i = 0; i < parts.length; i++) {
    const prefix = parts.length > 1 ? `[${i + 1}/${parts.length}] ` : '';
    const { file, cached } = await synthesize(parts[i], opts);
    if (!cached) fresh++;
    files.push(file);
    console.log(`${prefix}${cached ? '缓存' : '合成'} ${parts[i].slice(0, 24)}${parts[i].length > 24 ? '…' : ''}`);
  }

  const wav = `${CACHE}/out-${process.pid}.wav`;
  if (files.length === 1) copyFileSync(files[0], wav);
  else concat(files, wav);
  if (opts.format === 'mp3') {
    toMp3(wav, out);
    rmSync(wav, { force: true });
  } else {
    renameSync(wav, out);
  }

  const size = statSync(out).size;
  console.log(out);
  console.log(`${parts.length} 段 · 本次请求 ${fresh} 次 · ${(size / 1024 / 1024).toFixed(2)} MB`);
}

main().catch(e => {
  console.error(e.message);
  process.exit(1);
});
