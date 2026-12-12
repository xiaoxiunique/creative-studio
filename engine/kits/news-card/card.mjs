// 资讯卡片模板（复刻视频号「AI.Easy」的版式，规律见 projects/pipeline/ai-easy-news/brief.md「账号分析」）：
// 深蓝渐变 + 点阵底，顶部三行大标题（第三行压在满宽高亮条上），中间媒体窗，底部毛玻璃正文卡（粉橙光晕）。
// 标题和正文从第 0 帧起就静止在位；只有媒体窗在动：每 every 秒（默认 1.23s，原号的卡点间隔）换一条，
// 每条都带 trans 秒的进场模糊（含第一条），默认径向变焦，也可以横向甩镜（whip）或硬切（cut）。
//
//   import { createNewsCard, clipAudio } from '../../../kits/news-card/card.mjs';
//   const card = createNewsCard({
//     title: ['GitHub 今日第一爆款仓库！', 'AI 逆向解析任意程序', '开发者直言：软件时代到头了'],  // 末行上高亮条；超宽的行自动缩小
//     body: '第一段……\n第二段……',                                                         // \n 分段，按字折行；放不下自动缩小
//     media: [
//       { img: 'assets/photo.jpg', fit: 'cover' },        // 照片 / 海报：铺满（默认 contain，截图留黑边）
//       { img: 'assets/tweet.png' },                      // 截图
//       { video: 'assets/clip.mp4', from: 12.5, slots: 6 }, // 视频片段：从源视频 from 秒开始播，占 6 格；原声用 clipAudio() 放进 sfx
//       { draw: (c, w, h, t) => { … }, fx: 'whip' },      // 代码画的内容；t 为该条已显示的时间
//     ],                                                  // at 省略时按 every 自动排；slots 是占几格（默认 1）
//   });
//   export const dur = card.dur;                          // = 总格数 × every，取整帧
//   export function frame(c, t, T) { card.draw(c, t, T); }
//   export function sfx(add) { add(card.at(2), clipAudio('assets/clip.mp4', 12.5, 6 * 1.23), .9, 0, 0); }
import { createCanvas, ImageData, loadImage } from '@napi-rs/canvas';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { useFonts } from '../../lib/fonts.mjs';
import { inv, eOutCubic } from '../../lib/math.mjs';

useFonts('pingfang', 'emoji');

const BG0 = '#141a78', BG1 = '#2633c4', HL = '#4c5cff', HL_EDGE = 'rgba(160,175,255,0.9)';
const FT = '600 {}px "PingFang SC", AppleEmoji', FB = '"PingFang SC", AppleEmoji';

function rr(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }

function wrap(c, text, maxW) {
  const lines = [];
  for (const para of text.split('\n')) {
    let cur = '';
    for (const ch of para.match(/[A-Za-z0-9][\w.\-%]*|./gu) ?? []) {
      if (c.measureText(cur + ch).width > maxW && cur) { lines.push(cur); cur = ch; } else cur += ch;
    }
    lines.push(cur);
  }
  return lines;
}

function ffmpeg(args) {
  const p = spawnSync('ffmpeg', ['-v', 'error', ...args], { maxBuffer: 1 << 30 });
  if (p.status !== 0) throw new Error(`ffmpeg 失败：${p.stderr}`);
  return p.stdout;
}

// 视频片段：按帧现取（ffmpeg 精确 seek 出一帧 RGBA → 离屏 canvas）。Image.src 是异步解码，整段预解码 8s 就要 1GB，所以逐帧取
function videoClip(src, from, dur, fps, h) {
  const [sw, sh] = String(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', src]).stdout).trim().split(',').map(Number);
  const vh = Math.min(sh, Math.round(h)) & ~1, vw = Math.round(sw * vh / sh) & ~1, cv = createCanvas(vw, vh), last = Math.floor(dur * fps) - 1;
  let cur = -1;
  return idx => {
    idx = Math.min(last, Math.max(0, idx));
    if (idx !== cur) {
      const raw = ffmpeg(['-ss', (from + idx / fps).toFixed(4), '-i', src, '-frames:v', '1', '-vf', `scale=${vw}:${vh}`, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-']);
      if (raw.length === vw * vh * 4) cv.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(raw.buffer, raw.byteOffset, raw.length), vw, vh), 0, 0);
      cur = idx;
    }
    return cv;
  };
}

// 视频原声 → 单声道 Float32Array，直接交给 sfx 的 add()
export function clipAudio(src, from, dur, SR = 44100) {
  const b = ffmpeg(['-ss', String(from), '-t', String(dur), '-i', src, '-vn', '-ac', '1', '-ar', String(SR), '-f', 'f32le', '-']);
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length));
}

export function createNewsCard({ W = 1080, H = 2340, FPS = 30, title, body, media = [], every = 1.23, trans = .4, start = 0 }) {
  const k = W / 720;
  const L = {
    t1: 262 * k, lh: 66 * k, tsz: 46 * k,
    hl: { x: 34 * k, y: 296 * k, w: W - 68 * k, h: 60 * k },
    m: { x: 18 * k, y: 366 * k, w: W - 36 * k, h: 504 * k },
    b: { x: 20 * k, y: 906 * k, w: W - 40 * k, h: 326 * k },
    bsz: 25 * k, blh: 29 * k,
  };
  let slot = 0;
  const items = media.map(m => {
    const at = m.at ?? start + slot * every;
    slot = Math.max(slot, Math.round((at - start) / every)) + (m.slots ?? 1);
    const it = { fit: 'contain', fx: 'zoom', ...m, at };
    if (typeof m.img === 'string') it.img = loadImage(readFileSync(m.img));
    if (m.video) it.clip = videoClip(m.video, m.from ?? 0, (m.slots ?? 1) * every, FPS, L.m.h);
    return it;
  });
  const ready = Promise.all(items.map(async m => { if (m.img) m.img = await m.img; }));
  const total = Math.round((start + slot * every) * FPS) / FPS;
  let bodyLines = null, bodyFont = L.bsz;

  function background(c, T) {
    const g = c.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, BG0); g.addColorStop(.45, BG1); g.addColorStop(1, BG0);
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    const v = c.createRadialGradient(W / 2, H * .45, W * .2, W / 2, H * .45, H * .7);
    v.addColorStop(0, 'rgba(70,90,255,0.25)'); v.addColorStop(1, 'rgba(5,8,50,0.45)');
    c.fillStyle = v; c.fillRect(0, 0, W, H);
    const s = 34 * k, off = (T * 6 * k) % s;
    c.fillStyle = 'rgba(150,170,255,0.10)';
    for (let y = -s + off; y < H; y += s) for (let x = s / 2; x < W; x += s) { c.beginPath(); c.arc(x, y, 1.6 * k, 0, 7); c.fill(); }
  }

  function line(c, s, y, maxW) {
    c.font = FT.replace('{}', L.tsz);
    const w = c.measureText(s).width;
    if (w > maxW) c.font = FT.replace('{}', L.tsz * maxW / w);
    c.strokeText(s, W / 2, y); c.fillText(s, W / 2, y);
  }

  function titles(c) {
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.save(); c.shadowColor = 'rgba(0,0,40,0.5)'; c.shadowBlur = 12 * k; c.shadowOffsetY = 3 * k; c.fillStyle = '#fff';
    c.strokeStyle = '#fff'; c.lineWidth = 1.6 * k; c.lineJoin = 'round';
    title.slice(0, -1).forEach((s, i) => line(c, s, L.t1 - (title.length - 2 - i) * L.lh, W - 24 * k));
    c.restore();
    const { x, y, w, h } = L.hl;
    const pg = c.createRadialGradient(W / 2, y + h, 0, W / 2, y + h, w * .45);
    pg.addColorStop(0, 'rgba(255,140,170,0.55)'); pg.addColorStop(1, 'rgba(255,140,170,0)');
    c.save(); c.translate(W / 2, y + h); c.scale(1, .12); c.translate(-W / 2, -(y + h)); c.fillStyle = pg; c.fillRect(x - 40 * k, y + h - w * .45, w + 80 * k, w * .9); c.restore();
    c.save(); c.shadowColor = 'rgba(60,80,255,0.6)'; c.shadowBlur = 24 * k;
    const g = c.createLinearGradient(x, 0, x + w, 0); g.addColorStop(0, '#3d4cf0'); g.addColorStop(.5, HL); g.addColorStop(1, '#3d4cf0');
    c.fillStyle = g; rr(c, x, y, w, h, 12 * k); c.fill(); c.restore();
    c.strokeStyle = HL_EDGE; c.lineWidth = 1.5 * k; rr(c, x, y, w, h, 12 * k); c.stroke();
    c.fillStyle = '#fff'; c.strokeStyle = '#fff'; c.lineWidth = 1.6 * k; line(c, title.at(-1), y + h / 2 + 2 * k, w - 24 * k);
  }

  function blit(c, img, w, h, fit) {
    const s = (fit === 'cover' ? Math.max : Math.min)(w / img.width, h / img.height), iw = img.width * s, ih = img.height * s;
    c.drawImage(img, (w - iw) / 2, (h - ih) / 2, iw, ih);
  }

  function paintItem(c, m, w, h, lt, base = true) {
    if (base) { c.fillStyle = '#000'; c.fillRect(0, 0, w, h); }
    if (m.img) blit(c, m.img, w, h, m.fit);
    if (m.clip) blit(c, m.clip(Math.floor(lt * FPS + 1e-6)), w, h, m.fit);
    if (m.draw) m.draw(c, w, h, lt);
  }

  function mediaWindow(c, t) {
    const { x, y, w, h } = L.m;
    c.save(); c.shadowColor = 'rgba(90,110,255,0.7)'; c.shadowBlur = 18 * k; c.fillStyle = '#000'; rr(c, x, y, w, h, 14 * k); c.fill(); c.restore();
    c.save(); rr(c, x, y, w, h, 14 * k); c.clip(); c.translate(x, y);
    let i = -1; items.forEach((m, j) => { if (t >= m.at) i = j; });
    if (i >= 0) {
      const m = items[i], lt = t - m.at, u = m.fx === 'cut' ? 1 : inv(0, trans, lt);
      paintItem(c, m, w, h, lt);
      if (u < 1) {
        const z = 1 - eOutCubic(u), n = 8;
        for (let s = 1; s <= n; s++) {
          c.save(); c.globalAlpha = .45 * z;
          if (m.fx === 'whip') c.translate(z * w * .35 * (s / n - .3), 0);
          else { const sc = 1 + z * .35 * (s / n); c.translate(w / 2, h / 2); c.scale(sc, sc); c.translate(-w / 2, -h / 2); }
          paintItem(c, m, w, h, lt, false); c.restore();
        }
        c.fillStyle = `rgba(255,255,255,${.25 * z * z})`; c.fillRect(0, 0, w, h);
      }
    }
    c.restore();
    c.strokeStyle = 'rgba(150,165,255,0.9)'; c.lineWidth = 2.5 * k; rr(c, x, y, w, h, 14 * k); c.stroke();
  }

  function bodyCard(c) {
    const { x, y, w, h } = L.b;
    c.save(); rr(c, x, y, w, h, 22 * k); c.clip();
    for (const [gx, gy, r, col] of [[.62, 1.0, .6, '255,150,140'], [.25, .05, .45, '235,120,200'], [.9, .55, .35, '255,170,150']]) {
      const glow = c.createRadialGradient(x + w * gx, y + h * gy, 0, x + w * gx, y + h * gy, w * r);
      glow.addColorStop(0, `rgba(${col},0.6)`); glow.addColorStop(1, `rgba(${col},0)`);
      c.save(); c.translate(x + w * gx, y + h * gy); c.scale(1, .45); c.translate(-(x + w * gx), -(y + h * gy)); c.fillStyle = glow; c.fillRect(x - w, y - h, w * 3, h * 4); c.restore();
    }
    c.restore();
    const g = c.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, 'rgba(120,140,255,0.22)'); g.addColorStop(1, 'rgba(120,140,255,0.10)');
    c.fillStyle = g; rr(c, x, y, w, h, 22 * k); c.fill();
    c.strokeStyle = 'rgba(190,200,255,0.45)'; c.lineWidth = 1.5 * k; rr(c, x, y, w, h, 22 * k); c.stroke();
    if (!bodyLines) {
      for (bodyFont = L.bsz; ; bodyFont *= .95) {
        c.font = `${bodyFont}px ${FB}`; bodyLines = wrap(c, body, w - 44 * k);
        if (bodyLines.length * bodyFont * 1.16 <= h - 40 * k || bodyFont < L.bsz * .6) break;
      }
    }
    const lh = bodyFont * 1.16;
    c.font = `${bodyFont}px ${FB}`; c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = '#fff';
    const top = y + Math.max(20 * k, (h - bodyLines.length * lh) / 2) + bodyFont * .85;
    bodyLines.forEach((s, i) => c.fillText(s, x + 22 * k, top + i * lh));
  }

  return {
    ready,
    layout: L,
    dur: total,
    at: i => items[i].at,
    draw(c, t, T = t) {
      background(c, T);
      titles(c);
      mediaWindow(c, t);
      bodyCard(c);
    },
  };
}
