// Segment pipeline: every segment renders to its own video (cached by content hash), segments are concatenated,
// music + per-segment SFX + per-segment voice lines are mixed over the whole cut, and every build is kept as builds/vNNN/.
//   bun run build    <project> [--note "what changed"] [--sub N] [--draft] [--jobs N]
//     --draft: sub 1 + x264 veryfast (about 2× faster, softer motion blur) for review rounds; the version is marked 草稿
//     --jobs:  render processes at once; each renders a chunk of up to 450 frames of one segment (default: cores − 2, at most 6 and one per 4 GB of RAM)
//   bun run preview  <project> <segment> <t1,t2,...> [--sub N] [--size KEY]    (segment-local seconds → prev/, not versioned)
//   bun run versions <project>
// Optional project fields: sizes { key: [W, H] } renders every size from the same segments (one mix, one output per size;
// P.onSize(key, W, H) runs before each size); deps [dirs] are extra code dirs (relative to the project) hashed into every segment.
// globalTime: false hands frame() its segment-local time as T too, so a segment's cache survives earlier segments changing length.
// stills { file: () => canvas | string } are written into every build (a string is written as text, e.g. publish.md from lib/publish.mjs).
// A project with no segments (e.g. image-card notes) builds only its stills, source snapshot and manifest: no picture, sound or voice.
import { $ } from 'bun';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, homedir, totalmem } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { sampler, encode, useHwEncoder } from './render.mjs';
import { mixer } from './audio.mjs';
import { mixVoiceAudio, prepareVoiceClips, voiceOver } from './voice.mjs';

const LIB = import.meta.dir, ROOT = resolve(LIB, '..');
const [cmd, name, ...rest] = process.argv.slice(2);
const opt = k => {
  const eq = rest.find(a => a.startsWith(`${k}=`));
  if (eq) return eq.slice(k.length + 1);
  return rest.includes(k) ? rest[rest.indexOf(k) + 1] : null;
};
if (!cmd || !name) { console.log('usage: bun run build|preview|versions <project> …'); process.exit(1); }

// projects live in one tier: projects/{pipeline,production,demo}/<name>; `<tier>/<name>` also works
const DIR = [name, ...['pipeline', 'production', 'demo'].map(t => join(t, name))]
  .map(p => resolve(ROOT, 'projects', p))
  .find(p => existsSync(join(p, 'project.mjs')));
if (!DIR) { console.log(`no project ${name} under projects/{pipeline,production,demo}/`); process.exit(1); }
process.chdir(DIR); // projects load assets with relative paths

const versions = () => existsSync('builds')
  ? readdirSync('builds')
      .filter(v => /^v\d{3,}$/.test(v) && existsSync(`builds/${v}/manifest.json`))
      .sort((a, b) => +a.slice(1) - +b.slice(1))
  : [];

// `versions` reads only manifests — skip importing project.mjs and all segments
if (cmd === 'versions') {
  for (const v of versions()) {
    const m = JSON.parse(readFileSync(`builds/${v}/manifest.json`, 'utf8'));
    console.log(`${v}  ${m.created}  ${m.duration}s  changed: ${m.segments.filter(s => s.change !== 'same').map(s => s.id).join(', ') || '—'}${m.note ? `  · ${m.note}` : ''}`);
  }
  process.exit(0);
}

const CODE_RE = /\.(m?js|json)$/;
const files = dir => existsSync(dir) ? readdirSync(dir, { recursive: true }).map(f => join(dir, f)).filter(f => statSync(f).isFile()).sort() : [];
const sha = (...parts) => {
  const h = createHash('sha1');
  for (const p of parts) h.update(typeof p === 'string' || p instanceof Uint8Array ? p : JSON.stringify(p));
  return h.digest('hex').slice(0, 12);
};
const hashFiles = fs => {
  const h = createHash('sha1');
  for (const f of fs) h.update(relative(ROOT, f)).update(readFileSync(f));
  return h.digest('hex').slice(0, 12);
};

async function runPool(items, concurrency, worker) {
  let next = 0;
  const n = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) {
      const idx = next++;
      await worker(items[idx], idx);
    }
  }));
}

const P = (await import(join(DIR, 'project.mjs'))).default;
const DRAFT = rest.includes('--draft');
// 编码器整个 build 定一次，worker（本机和远程）都照这个来；也进片段缓存的 hash
process.env.VIDEO_ENCODER = useHwEncoder() ? 'hw' : 'x264';
const mkV = (W, H) => ({ enc: process.env.VIDEO_ENCODER, W, H, FPS: P.FPS, sub: DRAFT ? 1 : +(opt('--sub') ?? P.sub ?? 1), shutter: P.shutter ?? .5, crf: P.crf ?? 17, preset: DRAFT ? 'veryfast' : 'slow' });
// sized projects: one variant per entry in P.sizes; otherwise a single unnamed variant at P.W × P.H
const VARIANTS = P.sizes ? Object.entries(P.sizes).map(([key, [W, H]]) => ({ key, V: mkV(W, H) })) : [{ key: null, V: mkV(P.W, P.H) }];
const DEPS = (P.deps ?? []).map(d => resolve(DIR, d));
// a kit's demo/ (demo script + its png / mp4) is not part of the picture: left out of hashes and snapshots
const depFiles = d => files(d).filter(f => !relative(d, f).startsWith('demo/'));
// a segment's picture depends on its own file, the shared/ code it imports, the project assets it names, deps, the repo's assets/ (device frames), lib's video code and the render settings
// (the repo's soundfonts/ and diffsinger/ — 1.2 GB, including a Python venv — only make sound)
const rootAssets = () => files(join(ROOT, 'assets')).filter(f => !/^assets\/(soundfonts|diffsinger)\//.test(relative(ROOT, f)));
const LOCAL = P.globalTime === false;

async function loadOneSegment(id, t0 = 0) {
  const file = join(DIR, 'segments', `${id}.mjs`);
  const mod = await import(file);
  const frames = Math.round(mod.dur * P.FPS);
  if (Math.abs(frames - mod.dur * P.FPS) > 1e-6) throw new Error(`${id}: dur ${mod.dur}s is not a whole number of frames at ${P.FPS} fps`);
  return { id, mod, src: readFileSync(file, 'utf8'), t0, dur: mod.dur, frames };
}

// fast path for __render worker: when parent passes t0 & DUR via env, import ONLY the target segment (huge RAM & startup win)
if (cmd === '__render' && process.env.VIDEO_RENDER_T0 !== undefined && process.env.VIDEO_RENDER_DUR !== undefined) {
  const [id, key, out, a, b] = rest;
  const va = VARIANTS.find(v => String(v.key) === key);
  if (!va) throw new Error(`unknown size ${key}`);
  const t0 = +process.env.VIDEO_RENDER_T0, dur = +process.env.VIDEO_RENDER_DUR;
  const s = await loadOneSegment(id, t0);
  if (va.key !== null) P.onSize?.(va.key, va.V.W, va.V.H);
  const renderAt = sampler({ ...va.V, frame: (c, lt) => s.mod.frame(c, lt, LOCAL ? lt : t0 + lt, dur) });
  await encode({ W: va.V.W, H: va.V.H, FPS: P.FPS, frames: +b - +a, renderAt: fi => renderAt(+a + fi), out, crf: va.V.crf, preset: va.V.preset });
  process.exit(0);
}

// fast path for preview when globalTime: false and no sizes (doesn't need other segments' t0 or total DUR)
if (cmd === 'preview' && LOCAL && !P.sizes) {
  const segId = rest[0];
  if (!segId || !(P.segments ?? []).includes(segId)) throw new Error(`unknown segment ${segId} — one of: ${(P.segments ?? []).join(', ')}`);
  if (!rest[1]) throw new Error('usage: bun run preview <project> <segment> <t1,t2,...> [--sub N] [--size KEY]');
  const va = VARIANTS[0];
  const s = await loadOneSegment(segId, 0);
  const renderAt = sampler({ ...va.V, frame: (c, lt) => s.mod.frame(c, lt, lt, s.dur), sub: +(opt('--sub') ?? 1) });
  mkdirSync('prev', { recursive: true });
  const ts = rest[1].split(',').map(Number), outs = ts.map(lt => `prev/${s.id}@${lt.toFixed(2)}.png`);
  ts.forEach((lt, i) => writeFileSync(outs[i], renderAt(Math.min(s.frames - 1, Math.round(lt * P.FPS))).toBuffer('image/png')));
  if (outs.length > 1) await $`ffmpeg -y -loglevel error ${outs.flatMap(o => ['-i', o])} -filter_complex ${`${outs.map((_, i) => `[${i}]`).join('')}hstack=inputs=${outs.length},scale=${Math.min(2400, outs.length * 480)}:-1`} prev/${s.id}_sheet.png`;
  console.log(outs.join('\n') + (outs.length > 1 ? `\nprev/${s.id}_sheet.png` : ''));
  process.exit(0);
}

let t = 0;
const SEG = [];
for (const id of P.segments ?? []) {
  const s = await loadOneSegment(id, t);
  SEG.push(s);
  t += s.dur;
}
const DUR = t, S = Object.fromEntries(SEG.map(s => [s.id, s]));
const MOVING = VARIANTS.filter(() => SEG.length); // variants that get a video; none for a stills-only project

// which files a segment's picture depends on (only `build` calls this: preview, versions and render workers skip reading every file):
//  · project code: only the modules its file imports (recursively); a non-literal import() anywhere pulls in all of shared/
//  · assets/: the ones whose file name (or name without extension) appears in that code. An asset no picture code names
//    may be loaded by a computed path, so it counts for every segment — unless it is audio (music beds are not drawn)
// content: what the picture is made of (compared with the previous version for changed / same); hash: content + render settings (the cache file).
// t0 is in content because frame() gets global time for ambient motion (unless globalTime: false); sized projects also get the total length
function hashSegments() {
  const COMMON = hashFiles([...files(join(DIR, 'shared')).filter(f => !CODE_RE.test(f)), ...DEPS.flatMap(depFiles), ...rootAssets(), ...['render.mjs', 'math.mjs', 'fonts.mjs', 'draw.mjs', 'device.mjs'].map(f => join(LIB, f))]);
  const textCache = new Map();
  const read = f => {
    let v = textCache.get(f);
    if (v === undefined) { v = readFileSync(f, 'utf8'); textCache.set(f, v); }
    return v;
  };
  const directImports = new Map();
  const getImports = f => {
    let list = directImports.get(f);
    if (list === undefined) {
      list = [...read(f).matchAll(/(?:\bfrom|\bimport)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)].map(([, p]) => resolve(dirname(f), p));
      directImports.set(f, list);
    }
    return list;
  };
  const graph = (f, seen = new Set()) => {
    if (seen.has(f) || !existsSync(f)) return seen;
    seen.add(f);
    for (const next of getImports(f)) graph(next, seen);
    return seen;
  };
  const SHARED_CODE = files(join(DIR, 'shared')).filter(f => CODE_RE.test(f)), ASSETS = files(join(DIR, 'assets'));
  const named = (a, text) => text.includes(basename(a)) || text.includes(basename(a).replace(/\.[^.]+$/, ''));
  const allCode = [...SEG.map(s => join(DIR, 'segments', `${s.id}.mjs`)), ...SHARED_CODE, ...DEPS.flatMap(depFiles).filter(f => CODE_RE.test(f))].map(read).join('\n');
  for (const s of SEG) {
    const deps = [...graph(join(DIR, 'segments', `${s.id}.mjs`))], text = deps.map(read).join('\n');
    const own = deps.slice(1).filter(f => !relative(DIR, f).startsWith('..') && !SHARED_CODE.includes(f)); // e.g. ../lines.mjs
    const code = [...(/\bimport\s*\(\s*[^'"\s)]/.test(text) ? SHARED_CODE : SHARED_CODE.filter(f => deps.includes(f))), ...own];
    const assets = ASSETS.filter(a => named(a, text) || (!named(a, allCode) && !/\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(a)));
    s.content = sha(s.src, COMMON, hashFiles([...code, ...assets]), ...(LOCAL ? [] : [s.t0]), ...(P.sizes ? [DUR] : []));
    s.hash = Object.fromEntries(VARIANTS.map(({ key, V }) => [key, sha(s.content, V)]));
  }
}
const segFrame = s => (c, lt) => s.mod.frame(c, lt, LOCAL ? lt : s.t0 + lt, DUR);
const useSize = ({ key, V }) => { if (key !== null) P.onSize?.(key, V.W, V.H); };

if (cmd === 'preview') {
  const s = S[rest[0]]; if (!s) throw new Error(`unknown segment ${rest[0]} — one of: ${(P.segments ?? []).join(', ')}`);
  if (!rest[1]) throw new Error('usage: bun run preview <project> <segment> <t1,t2,...> [--sub N] [--size KEY]');
  const va = VARIANTS.find(v => v.key === (opt('--size') ?? VARIANTS[0].key)); if (!va) throw new Error(`unknown size ${opt('--size')} — one of: ${VARIANTS.map(v => v.key).join(', ')}`);
  useSize(va);
  const renderAt = sampler({ ...va.V, frame: segFrame(s), sub: +(opt('--sub') ?? 1) });
  mkdirSync('prev', { recursive: true });
  const tag = va.key === null ? '' : `_${va.key}`;
  const ts = rest[1].split(',').map(Number), outs = ts.map(lt => `prev/${s.id}@${lt.toFixed(2)}${tag}.png`);
  ts.forEach((lt, i) => writeFileSync(outs[i], renderAt(Math.min(s.frames - 1, Math.round(lt * P.FPS))).toBuffer('image/png')));
  if (outs.length > 1) await $`ffmpeg -y -loglevel error ${outs.flatMap(o => ['-i', o])} -filter_complex ${`${outs.map((_, i) => `[${i}]`).join('')}hstack=inputs=${outs.length},scale=${Math.min(2400, outs.length * 480)}:-1`} prev/${s.id}${tag}_sheet.png`;
  console.log(outs.join('\n') + (outs.length > 1 ? `\nprev/${s.id}${tag}_sheet.png` : ''));
  process.exit(0);
}

// fallback for __render when invoked manually or from older remote without VIDEO_RENDER_T0/DUR
if (cmd === '__render') {
  const [id, key, out, a, b] = rest, s = S[id], va = VARIANTS.find(v => String(v.key) === key), renderAt = sampler({ ...va.V, frame: segFrame(s) });
  useSize(va);
  await encode({ W: va.V.W, H: va.V.H, FPS: P.FPS, frames: +b - +a, renderAt: fi => renderAt(+a + fi), out, crf: va.V.crf, preset: va.V.preset });
  process.exit(0);
}

if (cmd !== 'build') throw new Error(`unknown command ${cmd}`);

// ---- 1 · prepare build dirs, signal cleanup & concurrent audio/voice pre-flight ----
const buildStart = Date.now();
hashSegments();
const prev = versions().at(-1), prevM = prev ? JSON.parse(readFileSync(`builds/${prev}/manifest.json`, 'utf8')) : null;
// 版本号不回收：在 cr 里删掉的版本，CHANGELOG 里还留着它的号
const usedNums = existsSync('builds/CHANGELOG.md') ? [...readFileSync('builds/CHANGELOG.md', 'utf8').matchAll(/^- (?:\*\*|~~)v(\d+)/gm)].map(m => +m[1]) : [];
const ver = `v${String(Math.max(prev ? +prev.slice(1) : 0, ...usedNums) + 1).padStart(3, '0')}`, OUT = `builds/${ver}`;
const tmp = `.cache/${ver}`;
mkdirSync('.cache/seg', { recursive: true }); mkdirSync(`${OUT}/segments`, { recursive: true }); mkdirSync(tmp, { recursive: true });
const tagOf = key => key === null ? '' : `_${key}`;

const activeLocks = new Set(), activeProcs = new Set();
const BUILD_LOCK = '.building.pid';
writeFileSync(BUILD_LOCK, String(process.pid));
const clearBuildLock = () => { try { if (existsSync(BUILD_LOCK) && readFileSync(BUILD_LOCK, 'utf8').trim() === String(process.pid)) rmSync(BUILD_LOCK, { force: true }); } catch {} };
process.on('exit', clearBuildLock);
const cleanupActive = () => {
  for (const proc of activeProcs) { try { proc.kill('SIGKILL'); } catch {} }
  for (const dir of activeLocks) { try { rmSync(dir, { recursive: true, force: true }); } catch {} }
  activeProcs.clear(); activeLocks.clear();
  clearBuildLock();
};
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => { cleanupActive(); process.exit(sig === 'SIGINT' ? 130 : 143); });
}

// Kick off Stage 2 (soundtrack) & Stage 3 pre-flight (TTS + speed validation) in parallel with Stage 1 rendering!
const lines = SEG.flatMap(s => (s.mod.voice ?? []).map(([a, b, text, who]) => [s.t0 + a, s.t0 + b, text, who]));
let audioMs = 0;
const audioTask = (async () => {
  if (!SEG.length) return null;
  const t0 = Date.now();
  const soundtrackTask = (async () => {
    if (P.soundtrack) {
      await $`ffmpeg -y -loglevel error -i ${resolve(DIR, P.soundtrack)} -t ${DUR} -ar 44100 -ac 2 ${OUT}/soundtrack.wav`;
    } else {
      const A = P.audio ?? {}, m = mixer({ dur: DUR, seed: A.seed ?? 1, rev: A.rev ?? .25 });
      const kit = A.kit ? (await import(join(DIR, A.kit))).default(m) : {};
      if (A.music) (await import(join(DIR, A.music))).default(m, kit, S, DUR);
      for (const s of SEG) s.mod.sfx?.((lt, ...a) => m.add(s.t0 + lt, ...a), kit, S);
      m.master({ ...A.master, out: `${OUT}/soundtrack.wav` });
    }
  })();
  const voicePrepTask = lines.length
    ? prepareVoiceClips({ ...P.voice, lines, cacheDir: '.cache/vo' })
    : Promise.resolve([]);
  const [, preparedClips] = await Promise.all([soundtrackTask, voicePrepTask]);
  audioMs = Date.now() - t0;
  return preparedClips;
})();
// attach no-op handler so early rejection while Stage 1 is running doesn't trigger unhandledRejection before we await it
audioTask.catch(() => {});

// ---- 1b · picture: render only segments whose hash has no cached video ----
const CHUNK = 450, jobs = [], todo = [];
let totalPairs = 0, cachedPairs = 0;
for (const va of MOVING) for (const s of SEG) {
  totalPairs++;
  const cache = `.cache/seg/${s.hash[va.key]}.mp4`, rendered = !existsSync(cache);
  (s.cache ??= {})[va.key] = cache; (s.rendered ??= {})[va.key] = rendered;
  if (!rendered) { cachedPairs++; console.log(`${(s.id + tagOf(va.key)).padEnd(16)} cached`); continue; }
  const n = Math.ceil(s.frames / CHUNK), parts = Array.from({ length: n }, (_, k) => n === 1 ? cache : cache.replace(/\.mp4$/, `.c${k}.mp4`));
  todo.push({ va, s, cache, parts });
  parts.forEach((out, k) => { if (n === 1 || !existsSync(out)) jobs.push({ va, s, cache, out, a: k * CHUNK, b: Math.min(s.frames, (k + 1) * CHUNK) }); });
}
jobs.sort((a, b) => b.s.frames - a.s.frames || a.a - b.a); // longest segments first, so they don't finish last alone
// each worker loads only its target segment via env fast-path (fallback still caps at 1 per 4 GB RAM)
const JOBS = Math.max(1, +(opt('--jobs') ?? Math.min(6, availableParallelism() - 2, Math.floor(totalmem() / 2 ** 32))));
if (jobs.length) console.log(`rendering ${todo.length} segment${todo.length > 1 ? 's' : ''} in ${jobs.length} chunk${jobs.length > 1 ? 's' : ''} of up to ${CHUNK} frames, ${Math.min(JOBS, jobs.length)} at a time${DRAFT ? ' (draft)' : ''}`);
const flags = [...(DRAFT ? ['--draft'] : []), ...(opt('--sub') ? ['--sub', opt('--sub')] : [])], failed = [], started = Date.now();
// render workers are shared by every build on this machine (several videos made at once would otherwise start
// JOBS workers each and run out of memory): a worker takes one of JOBS slots, a directory under /tmp holding its build's pid
// (a fixed path: agents may each have their own TMPDIR)
const SLOTS = '/tmp/video-render-slots';
const REMOTES = (() => { try { return JSON.parse(readFileSync(process.env.VIDEO_RENDER_REMOTES ?? join(homedir(), '.config/video-render/remotes.json'), 'utf8')); } catch { return []; } })();
const REMOTE_SLOTS = REMOTES.flatMap(r => Array.from({ length: r.slots }, (_, i) => ({ name: `${r.host.replace(/\W/g, '_')}-${i}`, host: r.host })));
const MIRROR = 'video-render', down = new Set(), synced = {};
const lock = name => {
  const dir = join(SLOTS, name);
  try {
    mkdirSync(dir);
    writeFileSync(join(dir, 'pid'), String(process.pid));
    activeLocks.add(dir);
    return dir;
  } catch {}
  const pid = +(() => { try { return readFileSync(join(dir, 'pid'), 'utf8'); } catch { return 0; } })();
  if (pid) {
    try { process.kill(pid, 0); } catch { rmSync(dir, { recursive: true, force: true }); }
  } else {
    // if crash happened between mkdirSync and writeFileSync, reap stale pid-less lock after 5s
    try { if (Date.now() - statSync(dir).mtimeMs > 5000) rmSync(dir, { recursive: true, force: true }); } catch {}
  }
  return null;
};
const unlock = dir => { activeLocks.delete(dir); rmSync(dir, { recursive: true, force: true }); };
async function takeSlot(localOnly = false) {
  mkdirSync(SLOTS, { recursive: true });
  for (;;) {
    for (let i = 0; i < JOBS; i++) { const dir = lock(String(i)); if (dir) return { dir }; }
    if (!localOnly) for (const r of REMOTE_SLOTS) if (!down.has(r.host)) { const dir = lock(r.name); if (dir) return { dir, host: r.host }; }
    await Bun.sleep(1000);
  }
}
const REMOTE_ENV = 'PATH=/opt/homebrew/bin:$HOME/.bun/bin:/usr/bin:/bin', SSH = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3'];
function mirror(host) {
  const rel = relative(ROOT, DIR);
  const paths = ['lib', 'node_modules', 'package.json', 'assets', rel, ...DEPS.map(d => relative(ROOT, d))];
  const skip = ['/assets/soundfonts', '/assets/diffsinger', `/${rel}/builds`, `/${rel}/prev`, `/${rel}/.cache/seg`, `/${rel}/.cache/vo`, `/${rel}/.cache/v[0-9]*`];
  return $`cd ${ROOT} && rsync -aR --delete -e ${'ssh ' + SSH.join(' ')} ${skip.flatMap(x => ['--exclude', x])} ${paths} ${host}:${MIRROR}/`.quiet();
}
async function renderRemote(host, j, part) {
  await (synced[host] ??= mirror(host));
  const where = `${MIRROR}/${relative(ROOT, DIR)}`;
  const envStr = `${REMOTE_ENV} VIDEO_ENCODER=${process.env.VIDEO_ENCODER} VIDEO_RENDER_T0=${j.s.t0} VIDEO_RENDER_DUR=${DUR}`;
  await $`ssh ${SSH} ${host} ${`cd ${where} && mkdir -p ${dirname(part)} && ${envStr} bun ~/${MIRROR}/lib/build.mjs __render ${relative(join(ROOT, 'projects'), DIR)} ${j.s.id} ${String(j.va.key)} ${part} ${j.a} ${j.b} ${flags.join(' ')}`}`.quiet();
  await $`scp -q ${SSH} ${`${host}:${where}/${part}`} ${part}`.quiet();
  await $`ssh ${SSH} ${host} ${`rm -f ${where}/${part}`}`.quiet().nothrow();
}
const begun = new Set();
const remoteJobs = () => {
  const s = jobs.find(j => !begun.has(j.cache)), mine = s ? jobs.filter(j => j.cache === s.cache) : [];
  for (const j of mine) jobs.splice(jobs.indexOf(j), 1);
  return mine;
};
let audioErr = null;
audioTask.catch(e => { audioErr = e; });

await Promise.all(Array.from({ length: Math.min(JOBS + REMOTE_SLOTS.length, jobs.length) }, async () => {
  for (;;) {
    if (audioErr || failed.length) return;
    let slot = await takeSlot(), mine = [], j;
    if (audioErr || failed.length) { unlock(slot.dir); return; }
    if (slot.host) {
      mine = remoteJobs();
      if (!mine.length) { unlock(slot.dir); if (!jobs.length) return; slot = await takeSlot(true); }
    }
    for (const r of mine) {
      const part = r.out.replace(/\.mp4$/, '.part.mp4'), t0 = Date.now(), label = `${r.s.id}${tagOf(r.va.key)} ${r.a}–${r.b}`;
      try { await renderRemote(slot.host, r, part); renameSync(part, r.out); console.log(`${label.padEnd(24)} rendered  ${((Date.now() - t0) / 1000).toFixed(0)}s on ${slot.host}`); }
      catch (e) {
        down.add(slot.host);
        const errs = String(e.stderr ?? e.message ?? e).trim().split('\n');
        console.log(`${label.padEnd(24)} ${slot.host} failed, rendering here: ${errs.findLast(l => /error/i.test(l)) ?? errs.pop()}`);
        for (const d of mine) rmSync(d.out, { force: true });
        jobs.unshift(...mine);
        break;
      }
    }
    if (slot.host) { unlock(slot.dir); continue; }
    if (!(j = jobs.shift())) { unlock(slot.dir); return; }
    begun.add(j.cache);
    const part = j.out.replace(/\.mp4$/, '.part.mp4'), t0 = Date.now(), label = `${j.s.id}${tagOf(j.va.key)} ${j.a}–${j.b}`;
    const proc = Bun.spawn(['bun', join(LIB, 'build.mjs'), '__render', DIR, j.s.id, String(j.va.key), part, String(j.a), String(j.b), ...flags], {
      stdout: 'ignore', stderr: 'inherit',
      env: { ...process.env, VIDEO_RENDER_T0: String(j.s.t0), VIDEO_RENDER_DUR: String(DUR) },
    });
    activeProcs.add(proc);
    const code = await proc.exited.finally(() => { activeProcs.delete(proc); unlock(slot.dir); });
    if (code === 0) { renameSync(part, j.out); console.log(`${label.padEnd(24)} rendered  ${((Date.now() - t0) / 1000).toFixed(0)}s`); }
    else { failed.push(label); console.log(`${label.padEnd(24)} FAILED (exit ${code})`); }
  }
}));
for (const host of Object.keys(synced)) await $`ssh ${SSH} ${host} ${`rm -rf ${MIRROR}/${relative(ROOT, DIR)}`}`.quiet().nothrow();
if (audioErr) throw audioErr;
if (failed.length) throw new Error(`render failed: ${failed.join(', ')}`);

for (const { cache, parts } of todo) if (parts.length > 1) {
  const list = `${cache}.txt`;
  writeFileSync(list, parts.map(f => `file '${resolve(f)}'`).join('\n'));
  await $`ffmpeg -y -loglevel error -f concat -safe 0 -i ${list} -c copy -movflags +faststart ${cache.replace(/\.mp4$/, '.part.mp4')}`;
  renameSync(cache.replace(/\.mp4$/, '.part.mp4'), cache);
  for (const f of [list, ...parts]) rmSync(f);
}
const pictureMs = Date.now() - started;
if (MOVING.length) console.log(`picture done in ${(pictureMs / 1000).toFixed(1)}s (cached ${cachedPairs}/${totalPairs})`);
for (const va of MOVING) {
  writeFileSync(`${tmp}/concat${tagOf(va.key)}.txt`, SEG.map(s => `file '${resolve(s.cache[va.key])}'`).join('\n'));
  await $`ffmpeg -y -loglevel error -f concat -safe 0 -i ${tmp}/concat${tagOf(va.key)}.txt -c copy ${tmp}/video_silent${tagOf(va.key)}.mp4`;
}
for (const s of SEG) {
  const before = prevM?.segments.find(p => p.id === s.id);
  const same = before && (before.content ? before.content === s.content : VARIANTS.every(({ key }) => (key === null ? before.hash : before.hashes?.[key]) === s.hash[key]));
  s.change = !before ? 'new' : same ? 'same' : 'changed';
  console.log(`${s.id.padEnd(16)} ${s.change}`);
}

// ---- 2 & 3 · await concurrent sound/TTS pre-flight and mux final outputs (mix once for multi-size!) ----
const preparedClips = await audioTask;
const muxStart = Date.now();
const finals = {};
if (MOVING.length > 1) {
  // multi-size project: mix audio once into master m4a, then stream-copy into each variant
  const masterAudio = `${tmp}/final_mix.m4a`, masterMusic = P.musicOnly ? `${tmp}/music_only.m4a` : null;
  const lufs = P.voice?.lufs ?? -15;
  if (lines.length) {
    await mixVoiceAudio({ ...P.voice, clips: preparedClips, dur: DUR, music: `${OUT}/soundtrack.wav`, outAudio: masterAudio });
    if (masterMusic) await $`ffmpeg -y -loglevel error -i ${OUT}/soundtrack.wav -af loudnorm=I=${lufs}:TP=-1.5 -ar 44100 -c:a aac -b:a 256k ${masterMusic}`;
  } else {
    await $`ffmpeg -y -loglevel error -i ${OUT}/soundtrack.wav -ar 48000 -af ${P.audio?.music ? "loudnorm=I=-15:TP=-1.5" : "anull"} -c:a aac -b:a 256k ${masterAudio}`;
  }
  await runPool(MOVING, 4, async ({ key }) => {
    const tag = tagOf(key), final = finals[key] = `${OUT}/${P.name}${tag}.mp4`, silent = `${tmp}/video_silent${tag}.mp4`;
    await $`ffmpeg -y -loglevel error -i ${silent} -i ${masterAudio} -map 0:v -map 1:a -c:v copy -c:a copy -shortest -movflags +faststart ${final}`;
    if (masterMusic) {
      const mOut = `${OUT}/${P.name}${tag}_music.mp4`;
      await $`ffmpeg -y -loglevel error -i ${silent} -i ${masterMusic} -map 0:v -map 1:a -c:v copy -c:a copy -shortest -movflags +faststart ${mOut}`;
      console.log(`done → ${final} (+ ${mOut})`);
    } else {
      console.log(`done → ${final}`);
    }
  });
} else {
  for (const { key } of MOVING) {
    const tag = tagOf(key), final = finals[key] = `${OUT}/${P.name}${tag}.mp4`, silent = `${tmp}/video_silent${tag}.mp4`;
    if (lines.length) {
      await voiceOver({ ...P.voice, lines, dur: DUR, video: silent, music: `${OUT}/soundtrack.wav`, out: final, cacheDir: '.cache/vo',
        musicOnly: P.musicOnly ? `${OUT}/${P.name}${tag}_music.mp4` : null, preparedClips });
    } else {
      await $`ffmpeg -y -loglevel error -i ${silent} -i ${OUT}/soundtrack.wav -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -ar 48000 -af ${P.audio?.music ? "loudnorm=I=-15:TP=-1.5" : "anull"} -shortest -movflags +faststart ${final}`;
    }
  }
}
const muxMs = Date.now() - muxStart;

// ---- 4 · per-segment videos (concurrent), stills, source snapshot, manifest ----
const sliceStart = Date.now();
const sliceJobs = [];
for (const { key } of MOVING) {
  if (key !== null) mkdirSync(`${OUT}/segments/${key}`, { recursive: true });
  for (const [i, s] of SEG.entries()) {
    const file = `segments/${key === null ? '' : `${key}/`}${String(i + 1).padStart(2, '0')}_${s.id.replace(/^\d+-/, '')}.mp4`;
    (s.file ??= {})[key] = file;
    sliceJobs.push({ key, s, file });
  }
}
await runPool(sliceJobs, 4, async ({ key, s, file }) => {
  await $`ffmpeg -y -loglevel error -i ${s.cache[key]} -ss ${s.t0} -t ${s.dur} -i ${finals[key]} -map 0:v -map 1:a -c:v copy -c:a aac -b:a 256k -ar 48000 -shortest -movflags +faststart ${OUT}/${file}`;
});
const sliceMs = Date.now() - sliceStart;

for (const [file, make] of Object.entries(P.stills ?? {})) {
  const out = await make();
  const dest = `${OUT}/${file}`;
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, typeof out === 'string' ? out : out.toBuffer('image/png'));
}
for (const f of files(DIR).filter(f => !/^(builds|\.cache|prev|assets)\//.test(relative(DIR, f)))) cpSync(f, join(OUT, 'src', relative(DIR, f)));
for (const f of files(LIB).filter(f => !f.endsWith('.test.mjs'))) cpSync(f, join(OUT, 'src', '_lib', basename(f)));
for (const d of DEPS) for (const f of depFiles(d)) cpSync(f, join(OUT, 'src', '_deps', basename(d), relative(d, f)));

const gitRev = (await $`git -C ${ROOT} rev-parse --short HEAD`.nothrow().quiet().text()).trim() || undefined;
const sized = VARIANTS[0].key !== null, V0 = VARIANTS[0].V;
const manifest = {
  version: ver, created: new Date().toLocaleString('sv-SE'), gitRev, pronunciation: true, note: (DRAFT ? '草稿 · ' : '') + (opt('--note') ?? ''), draft: DRAFT, duration: DUR,
  settings: sized ? { ...V0, W: undefined, H: undefined, sizes: P.sizes } : V0,
  output: sized || !SEG.length ? Object.values(finals).map(f => basename(f)) : basename(finals[null]),
  assets: Object.fromEntries(files(join(DIR, 'assets')).map(f => [relative(DIR, f), sha(readFileSync(f))])),
  segments: SEG.map(s => sized
    ? { id: s.id, t0: s.t0, dur: s.dur, content: s.content, hashes: s.hash, change: s.change, rendered: s.rendered, files: s.file, voice: s.mod.voice ?? [] }
    : { id: s.id, t0: s.t0, dur: s.dur, content: s.content, hash: s.hash[null], change: s.change, rendered: s.rendered[null], file: s.file[null], voice: s.mod.voice ?? [] }),
};
writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 2));
const changed = manifest.segments.filter(s => s.change !== 'same').map(s => s.id).join(', ') || '—';
writeFileSync('builds/CHANGELOG.md', (existsSync('builds/CHANGELOG.md') ? readFileSync('builds/CHANGELOG.md', 'utf8') : '# builds\n\n') + `- **${ver}** ${manifest.created} · changed: ${changed}${manifest.note ? ` · ${manifest.note}` : ''}\n`);
// atomic latest symlink swap
const tmpLink = `builds/.latest.tmp.${process.pid}`;
rmSync(tmpLink, { force: true });
symlinkSync(ver, tmpLink);
renameSync(tmpLink, 'builds/latest');
rmSync(tmp, { recursive: true, force: true });
const totalMs = Date.now() - buildStart;
console.log(`\n${ver} → ${relative(ROOT, DIR)}/${OUT}/  (changed: ${changed})`);
console.log(`timing: picture ${(pictureMs / 1000).toFixed(1)}s · audio+mux ${((audioMs + muxMs) / 1000).toFixed(1)}s · slice ${(sliceMs / 1000).toFixed(1)}s · total ${(totalMs / 1000).toFixed(1)}s`);
