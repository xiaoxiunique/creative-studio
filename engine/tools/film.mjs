// 拾帧作品目录（projects/demo/film）的宿主约定，宿主制作与 Agent 预览共用这一份代码：
//   storyboard.json   [{ id, seconds, visual, caption }]，caption 依次拼起来就是旁白
//   shared/<id>.mjs   export function frame(c, t, dur)  画面层，不画字幕
//   shared/captions.mjs  export function caption(c, t, dur, text, id)  全片共用字幕层
//   shared/music.mjs  可选配乐
// 由此生成 segments/<id>.mjs 和 project.mjs（不要手写这两样）。
//
// 预览（在作品目录执行）：
//   bun ../../../tools/film.mjs preview <镜头id|all> [t1,t2,…]   默认取每镜 15% / 50% / 85% 三个时刻
//   输出 prev/ 下的关键帧和 <id>_sheet.png 接触表路径，用读图工具查看。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '..');
export const FPS = 30;
export const SIZES = { '9:16': [1080, 1920], '16:9': [1920, 1080], '1:1': [1080, 1080] };
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

export const toFrames = seconds => Math.ceil(seconds * FPS) / FPS;

export function readBoard(dir) {
  const value = JSON.parse(readFileSync(join(dir, 'storyboard.json'), 'utf8'));
  const shots = Array.isArray(value) ? value : value?.shots;
  if (!Array.isArray(shots) || !shots.length) throw new Error('storyboard.json 应是非空的镜头数组');
  for (const s of shots) {
    if (typeof s?.id !== 'string' || !ID.test(s.id) || s.id === 'music' || s.id === 'captions')
      throw new Error(`镜头编号无效：${s?.id}（小写字母、数字或短横线，music 和 captions 是保留名）`);
    if (!(s.seconds > 0) || typeof s.caption !== 'string') throw new Error(`镜头 ${s.id} 缺少 seconds 或 caption`);
  }
  return shots;
}

/** opts: { W, H, voice: { voice, rate, engine? } | null, music: boolean } */
export function writeFilm(dir, shots, { W = 1080, H = 1920, voice = null, music = true } = {}) {
  mkdirSync(join(dir, 'segments'), { recursive: true });
  for (const s of shots) {
    const dur = toFrames(s.seconds);
    writeFileSync(join(dir, 'segments', s.id + '.mjs'), `import * as scene from '../shared/${s.id}.mjs';
import { caption } from '../shared/captions.mjs';
export const dur = ${dur};
export const voice = ${JSON.stringify(voice ? [[.12, dur - .12, s.caption]] : [])};
export function frame(c,t) {
  c.save(); scene.frame(c,t,dur); c.restore();
  c.beginPath(); c.save(); caption(c,t,dur,${JSON.stringify(s.caption)},${JSON.stringify(s.id)}); c.restore();
}
`);
  }
  writeFileSync(join(dir, 'project.mjs'), 'export default ' + JSON.stringify({
    name: 'film', W, H, FPS, sub: 2, globalTime: false, segments: shots.map(s => s.id),
    voice: { ...voice, bed: -26 }, audio: music && existsSync(join(dir, 'shared/music.mjs')) ? { music: 'shared/music.mjs' } : {},
  }));
}

function preview(dir, which, times) {
  const shots = readBoard(dir);
  for (const f of ['captions', ...shots.map(s => s.id)])
    if (!existsSync(join(dir, 'shared', f + '.mjs'))) throw new Error(`缺少 shared/${f}.mjs`);
  // Keep the current canvas size if the host already chose one.
  let size = {};
  try { const p = readFileSync(join(dir, 'project.mjs'), 'utf8').match(/"W":(\d+),"H":(\d+)/); if (p) size = { W: +p[1], H: +p[2] }; } catch {}
  writeFilm(dir, shots, size);
  const picked = which === 'all' ? shots : shots.filter(s => s.id === which);
  if (!picked.length) throw new Error(`没有镜头 ${which}；可选：${shots.map(s => s.id).join('、')}`);
  let failed = false;
  for (const s of picked) {
    const dur = toFrames(s.seconds);
    const at = times ?? [.15, .5, .85].map(k => (dur * k).toFixed(2)).join(',');
    const r = spawnSync('bun', ['lib/build.mjs', 'preview', 'film', s.id, at], {
      cwd: ROOT, encoding: 'utf8', env: { ...process.env, VIDEO_RENDER_REMOTES: '/dev/null' },
    });
    if (r.status !== 0) { failed = true; console.error(`镜头 ${s.id} 预览失败：\n${(r.stderr || r.stdout).slice(-2000)}`); continue; }
    const files = r.stdout.trim().split('\n').filter(Boolean).map(f => relative(dir, resolve(join(dir, f))));
    console.log(`${s.id}（${dur}s @ ${at}）\n  ` + files.join('\n  '));
  }
  if (failed) process.exit(1);
}

if (import.meta.main) {
  const [cmd, which, times] = process.argv.slice(2);
  const dir = process.cwd();
  if (cmd !== 'preview' || !which) {
    console.error('用法（在作品目录执行）：bun ../../../tools/film.mjs preview <镜头id|all> [t1,t2,…]');
    process.exit(2);
  }
  if (resolve(dir, '../../..') !== ROOT) {
    console.error('请在 projects/demo/film 目录里执行');
    process.exit(2);
  }
  try { preview(dir, which, times); } catch (e) { console.error(e.message); process.exit(1); }
}
