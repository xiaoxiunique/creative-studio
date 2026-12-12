// Frame loop shared by every project: a pure frame(ctx, t) → optional motion blur → preview PNGs, or raw RGBA piped to ffmpeg/x264.
// Single-file projects: bun render.mjs [out.mp4] [--sub N] [--preview t1,t2,...]   (previews land in prev/p_<t>.png)
// Segment projects go through lib/build.mjs, which uses sampler() + encode() per segment.
import { createCanvas } from '@napi-rs/canvas';
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

export const args = process.argv.slice(2);

// fi → canvas. sub: samples per frame; shutter: blur window in frames; clampT: never sample t < 0
export function sampler({ W, H, FPS, frame, sub = 1, shutter = .5, clampT = true }) {
  const canvas = createCanvas(W, H), ctx = canvas.getContext('2d');
  if (sub === 1) return fi => { frame(ctx, fi / FPS); return canvas; };
  const acc = createCanvas(W, H), actx = acc.getContext('2d');
  return fi => {
    actx.globalAlpha = 1;
    actx.clearRect(0, 0, W, H);
    for (let s = 0; s < sub; s++) {
      const t = (fi + (s / sub - .5) * shutter) / FPS;
      frame(ctx, clampT ? Math.max(0, t) : t);
      actx.globalAlpha = 1 / (s + 1);
      actx.drawImage(canvas, 0, 0);
    }
    actx.globalAlpha = 1;
    return acc;
  };
}

// Apple 芯片自带的硬件编码器：比 x264 slow 快 4–5 倍、几乎不占 CPU（CPU 留给画帧），q 75 的画质接近 crf 17，文件大约 1.4 倍。
// 平台都会再转码，这点差别看不出来。VIDEO_ENCODER=hw / x264 指定用哪个：build 定一次传给所有 worker（包括远程的），
// 同一段的几块拼接时不转码，编码器必须一样；没指定时看本机 ffmpeg 有没有 h264_videotoolbox。
const ffmpegHasHw = () => /\bh264_videotoolbox\b/.test(spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout ?? '');
export function useHwEncoder(env = process.env.VIDEO_ENCODER, probe = ffmpegHasHw) {
  if (env === 'x264') return false;
  if (env === 'hw') return true;
  return probe();
}

export function videoCodecArgs({ hw, preset, crf }) {
  // 草稿（preset veryfast）在硬件上就是低一档的质量
  if (hw) return ['-c:v', 'h264_videotoolbox', '-q:v', preset === 'veryfast' ? '65' : '75', '-allow_sw', '0'];
  return ['-c:v', 'libx264', '-preset', preset, '-crf', String(crf)];
}

export async function encode({ W, H, FPS, frames, renderAt, out, crf = 16, preset = 'slow', label = '' }) {
  const codec = videoCodecArgs({ hw: useHwEncoder(), preset, crf });
  const ff = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-', ...codec, '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: ['pipe', 'inherit', 'inherit'] });
  // ffmpeg 中途退出（比如磁盘满）或启动失败时，等 drain 的同时也等退出/错误，避免挂起
  let spawnErr = null;
  const closed = new Promise(r => {
    ff.on('error', err => { spawnErr = err; r(-1); });
    ff.on('close', r);
  });
  const t0 = Date.now();
  ff.stdin.on('error', () => {});
  try {
    for (let fi = 0; fi < frames; fi++) {
      const d = renderAt(fi).getContext('2d').getImageData(0, 0, W, H).data;
      if (spawnErr) throw new Error(`启动 ffmpeg 失败：${spawnErr.message}`);
      if (ff.exitCode !== null) throw new Error(`ffmpeg 在第 ${fi}/${frames} 帧退出了（exit ${ff.exitCode}），看上面的 ffmpeg 报错，常见是磁盘满`);
      if (!ff.stdin.write(Buffer.from(d.buffer, d.byteOffset, d.byteLength))) await Promise.race([new Promise(r => ff.stdin.once('drain', r)), closed]);
      if (fi % 30 === 0) process.stdout.write(`\r${label}frame ${fi}/${frames}  ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    }
  } catch (err) {
    try { ff.kill('SIGKILL'); } catch {}
    throw err;
  }
  ff.stdin.end();
  const code = await closed;
  process.stdout.write('\n');
  if (spawnErr) throw new Error(`启动 ffmpeg 失败：${spawnErr.message}`);
  if (code !== 0) throw new Error(`ffmpeg 编码 ${out} 失败（exit ${code}）`);
}

export async function render({ W, H, FPS, DUR, frame, shutter = .5, clampT = true, crf = 16 }) {
  const OUT = args.find(a => a.endsWith('.mp4')) || 'video_silent.mp4';
  const sub = args.includes('--sub') ? +args[args.indexOf('--sub') + 1] : 1;
  const PREVIEW = args.includes('--preview') ? args[args.indexOf('--preview') + 1].split(',').map(Number) : null;
  const renderAt = sampler({ W, H, FPS, frame, sub, shutter, clampT });
  if (PREVIEW) { mkdirSync('prev', { recursive: true }); for (const t of PREVIEW) writeFileSync(`prev/p_${t.toFixed(2)}.png`, renderAt(Math.round(t * FPS)).toBuffer('image/png')); return; }
  await encode({ W, H, FPS, frames: FPS * DUR, renderAt, out: OUT, crf });
  console.log(`done → ${OUT}`);
}
