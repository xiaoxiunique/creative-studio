// Real device frames (assets/devices/<id>/, downloaded from MockUPhone — see assets/devices/CREDITS.md).
// const dev = await loadDevice('apple-iphone-15-pro-black-titanium');
// drawDevice(c, dev, cx, cy, screenW, content)  — content: an image/canvas, or (c, w, h) => draw in screen pixels
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const DIR = resolve(import.meta.dir, '../assets/devices');

export async function loadDevice(id) {
  const meta = JSON.parse(readFileSync(`${DIR}/${id}/device.json`, 'utf8'));
  const [frame, mask] = await Promise.all(['frame.png', 'mask.png'].map(f => loadImage(`${DIR}/${id}/${f}`)));
  return { ...meta, frame, mask, aspect: meta.screen.h / meta.screen.w, cache: new Map() };
}

// frame + silhouette pre-scaled once per on-screen width (downscaling the 1.4k×2.8k PNG every frame is slow and aliases)
const MAX_CACHE = 32;
function scaled(dev, sw) {
  const key = Math.round(sw * 2) / 2;
  let s = dev.cache.get(key);
  if (s) {
    // LRU touch
    dev.cache.delete(key);
    dev.cache.set(key, s);
    return s;
  }
  const k = key / dev.screen.w, w = Math.ceil(dev.frame.width * k), h = Math.ceil(dev.frame.height * k);
  const mk = img => { const cv = createCanvas(w, h); cv.getContext('2d').drawImage(img, 0, 0, w, h); return cv; };
  s = { k, w, h, frame: mk(dev.frame), mask: mk(dev.mask), screen: createCanvas(w, h) };
  dev.cache.set(key, s);
  if (dev.cache.size > MAX_CACHE) dev.cache.delete(dev.cache.keys().next().value);
  return s;
}

// (cx, cy) = screen centre, sw = screen width in px. shadow: [blur, offsetY, alpha] as fractions of sw / alpha.
export function drawDevice(c, dev, cx, cy, sw, content, { alpha = 1, rot = 0, dim = 0, shadow = [.14, .07, .28], shadowColor = '60,30,20' } = {}) {
  if (alpha <= 0) return; const s = scaled(dev, sw), sh = sw * dev.aspect, ox = -sw / 2 - dev.screen.x * s.k, oy = -sh / 2 - dev.screen.y * s.k;
  c.save(); c.globalAlpha *= alpha; c.translate(cx, cy); c.rotate(rot);
  if (shadow) { c.save(); c.shadowColor = `rgba(${shadowColor},${shadow[2]})`; c.shadowBlur = sw * shadow[0]; c.shadowOffsetY = sw * shadow[1]; c.drawImage(s.mask, ox, oy); c.restore(); }
  // screen content is cut to the device silhouette (a plain rect would poke out past the rounded screen corners)
  const x = s.screen.getContext('2d'), px = dev.screen.x * s.k, py = dev.screen.y * s.k;
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.globalCompositeOperation = 'source-over'; x.clearRect(0, 0, s.w, s.h);
  x.save(); x.beginPath(); x.rect(px, py, sw, sh); x.clip(); x.translate(px, py);
  if (content?.width) x.drawImage(content, 0, 0, sw, sh); else content(x, sw, sh);
  if (dim > 0) { x.fillStyle = `rgba(247,244,240,${dim})`; x.fillRect(0, 0, sw, sh); }
  x.restore(); x.globalCompositeOperation = 'destination-in'; x.drawImage(s.mask, 0, 0); x.globalCompositeOperation = 'source-over';
  c.drawImage(s.screen, ox, oy); c.drawImage(s.frame, ox, oy); c.restore();
}
