// 成片体检：量出看片时最扎眼的两种毛病（用户 2026-11-27 指出，夜航口播间这类片子 DeepSeek 做的常有）。
//   1. 空画面：中间区域（去掉顶上章节栏和底下字幕）几乎没有任何线条——黑屏，或只剩底色 + 一行字幕，连续 ≥ 1 秒。
//   2. 快切：4 秒里画面跳了 4 次以上（素材一张接一张闪过去，或者老影片本身一闪一闪），节奏碎。
//   另列不到 1 秒就切走的镜头（提醒，不算不合格）。
//
//   bun tools/qc.mjs <项目> [版本]       默认 builds/latest；结果写进 builds/<版本>/qc.json，不合格退出码 1
//
// 每处问题报出：成片里的时刻、哪个片段第几秒、那时在说的台词，照着去片段代码里改。
// 只看成片画面，不认模板：换了 kit 也能用。片尾最后 2.5 秒（淡出）和开头 0.5 秒不算空画面。
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';

const ROOT = resolve(import.meta.dir, '..');
/** 缩到 270 宽后的场景分数（0–100）超过这个算一次切换；黑帧、推镜都在它下面 */
const CUT_SCORE = 6;
/** 中间区域边缘图的平均亮度低于这个算「没东西」 */
const EMPTY_EDGE = 1.0;
export const RULES = { emptySeconds: 1.0, burstWindow: 4, burstCuts: 4, shortShot: 1.0, tailGrace: 2.5, headGrace: 0.5 };

/** 场景分数 [[秒, 分数]] → 切点（相隔不到 0.12 秒的并成一个） */
export function cutsFrom(scores, threshold = CUT_SCORE) {
  const cuts = [];
  for (const [t, s] of scores) if (s > threshold && (!cuts.length || t - cuts.at(-1) > 0.12)) cuts.push(t);
  return cuts;
}

/** 4 秒里切 ≥ 4 次的地方（一处只报开头，跟着的不重复报） */
export function bursts(cuts, { burstWindow: w, burstCuts: n } = RULES) {
  const out = [];
  for (const t of cuts) {
    const k = cuts.filter((u) => u >= t && u < t + w).length;
    if (k >= n && (!out.length || t - out.at(-1).at >= w)) out.push({ at: t, cuts: k });
  }
  return out;
}

/** 不到 shortShot 秒就切走的镜头 */
export function shortShots(cuts, end, { shortShot } = RULES) {
  const edges = [0, ...cuts, end];
  return edges.slice(0, -1).map((a, i) => ({ at: a, dur: edges[i + 1] - a })).filter((s) => s.dur < shortShot && s.at > 0);
}

/** 边缘亮度 [[秒, 值]] → 连续空画面 ≥ emptySeconds 的段（片头片尾宽限内的不算） */
export function emptyRuns(edges, end, { emptySeconds, tailGrace, headGrace } = RULES) {
  const out = [];
  let start = null;
  for (const [t, v] of [...edges, [end + 1, 99]]) {
    if (v < EMPTY_EDGE) start ??= t;
    else if (start !== null) {
      const s = Math.max(start, headGrace), e = Math.min(t, end - tailGrace);
      if (e - s >= emptySeconds) out.push({ at: s, dur: e - s });
      start = null;
    }
  }
  return out;
}

function ffmpeg(args) {
  return new Promise((ok, fail) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-v', 'error', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => code === 0 ? ok() : fail(new Error(`ffmpeg 出错：${err.slice(0, 300)}`)));
  });
}

const series = (file, key) => [...readFileSync(file, 'utf8').matchAll(new RegExp(`pts_time:([\\d.]+)\\n${key.replace(/\./g, '\\.')}=([\\d.]+)`, 'g'))]
  .map((m) => [Number(m[1]), Number(m[2])]);

/** 成片某一秒落在哪个片段、片段里第几秒、那时在说什么 */
function where(manifest, t) {
  const seg = manifest.segments?.findLast((s) => t >= s.t0) ?? null;
  if (!seg) return { at: t };
  const lt = t - seg.t0, line = seg.voice?.find(([a, b]) => lt >= a - 0.3 && lt <= b + 0.3);
  return { at: t, segment: seg.id, segmentAt: lt, line: line?.[2] ?? null };
}

const fmt = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const place = (w) => `${fmt(w.at)}${w.segment ? `（${w.segment} 第 ${w.segmentAt.toFixed(1)} 秒）` : ''}${w.line ? ` ——「${w.line.slice(0, 30)}」` : ''}`;

export async function qc(video, manifest) {
  const tmp = mkdtempSync(join(tmpdir(), 'qc-'));
  try {
    const sc = join(tmp, 'sc.txt'), ed = join(tmp, 'ed.txt');
    await Promise.all([
      ffmpeg(['-i', video, '-an', '-vf', `scale=270:-2,scdet=threshold=0,metadata=print:key=lavfi.scd.score:file=${sc}`, '-f', 'null', '-']),
      ffmpeg(['-i', video, '-an', '-vf', `fps=5,scale=270:-2,crop=iw:ih*0.7:0:ih*0.12,edgedetect=low=0.08:high=0.2,signalstats,metadata=print:key=lavfi.signalstats.YAVG:file=${ed}`, '-f', 'null', '-']),
    ]);
    const scores = series(sc, 'lavfi.scd.score'), edges = series(ed, 'lavfi.signalstats.YAVG');
    const end = scores.at(-1)?.[0] ?? 0;
    const cuts = cutsFrom(scores);
    const empty = emptyRuns(edges, end).map((r) => ({ ...where(manifest, r.at), dur: r.dur }));
    const fast = bursts(cuts).map((b) => ({ ...where(manifest, b.at), cuts: b.cuts }));
    const short = shortShots(cuts, end).map((s) => ({ ...where(manifest, s.at), dur: s.dur }));
    return {
      checked: new Date().toISOString(), rules: RULES, duration: end, cuts: cuts.length,
      avgShot: end / (cuts.length + 1), empty, bursts: fast, short, pass: empty.length === 0 && fast.length === 0,
    };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function projectDir(name) {
  for (const tier of readdirSync(join(ROOT, 'projects'))) {
    const d = join(ROOT, 'projects', tier, name);
    if (existsSync(join(d, 'builds'))) return d;
  }
  throw new Error(`找不到项目 ${name}`);
}

if (import.meta.main) {
  const [name, version = 'latest'] = process.argv.slice(2);
  if (!name) { console.error('用法：bun tools/qc.mjs <项目> [版本]'); process.exit(2); }
  const dir = realpathSync(join(projectDir(name), 'builds', version));
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const video = join(dir, manifest.output);
  const r = await qc(video, manifest);
  writeFileSync(join(dir, 'qc.json'), JSON.stringify(r, null, 2) + '\n');
  console.log(`${name} ${manifest.version}：${fmt(r.duration)}，切换 ${r.cuts} 次，平均 ${r.avgShot.toFixed(1)} 秒一个镜头 → ${r.pass ? '合格' : '不合格'}`);
  for (const e of r.empty) console.log(`  空画面 ${e.dur.toFixed(1)} 秒：${place(e)}`);
  for (const b of r.bursts) console.log(`  快切（${RULES.burstWindow} 秒里跳 ${b.cuts} 次）：${place(b)}`);
  for (const s of r.short) console.log(`  提醒：${s.dur.toFixed(2)} 秒就切走：${place(s)}`);
  process.exit(r.pass ? 0 : 1);
}
