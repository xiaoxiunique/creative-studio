import { existsSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { runCommand } from '../agents/run';
import type { FilmStyle } from '../types';

export const styles: FilmStyle[] = [
  { name: '纸页手记', layout: 'journal', background: '#FAF3E5', ink: '#302822', accent: '#BF4D29', grade: 'warm', size: 68 },
  { name: '数码终端', layout: 'terminal', background: '#0B191D', ink: '#EDFFF9', accent: '#5CF6BE', grade: 'cool', size: 64 },
  { name: '黑白影志', layout: 'cinema', background: '#16161A', ink: '#FAF9F4', accent: '#E4BC75', grade: 'mono', size: 56 },
];

export function readStyle(value: unknown): FilmStyle | undefined {
  if (!value || typeof value !== 'object') return;
  const { name, layout, background, ink, accent, grade, size } = value as FilmStyle;
  if (typeof name !== 'string' || !name.trim() || name.length > 20 ||
    !['journal', 'terminal', 'cinema'].includes(layout) || !['natural', 'warm', 'cool', 'mono'].includes(grade) ||
    ![background, ink, accent].every(c => typeof c === 'string' && /^#[\da-f]{6}$/i.test(c)) ||
    !Number.isInteger(size) || size < 48 || size > 80) return;
  return { name: name.trim(), layout, background, ink, accent, grade, size };
}

export const grades = {
  natural: 'null', warm: 'colorbalance=rm=0.06:bm=-0.05', cool: 'colorbalance=rm=-0.05:bm=0.07', mono: 'hue=s=0',
};

// Balance short Chinese captions without starting a line with punctuation or splitting English names.
function wrap(text: string, width: number, pt: number) {
  const measure = (s: string) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) < 128 ? 0.6 : 1), 0);
  const capacity = width / pt;
  const words = new Intl.Segmenter('zh', { granularity: 'word' });
  return text.split('\n').map(line => {
    if (measure(line) <= capacity) return line;
    const result: string[] = [];
    let current = '';
    for (const { segment } of words.segment(line)) {
      const rest = measure(line) - measure(result.join(''));
      const target = rest / Math.max(1, Math.ceil(rest / capacity));
      if (current && !/^[，。！？、；：,.!?）”」\s]/.test(segment) &&
        (measure(current + segment) > capacity || (rest > capacity && measure(current) >= target - 0.5))) {
        result.push(current);
        current = '';
      }
      current += segment;
    }
    return [...result, current].map(s => s.trim()).join('\n');
  }).join('\n');
}

// A single transparent plate for footage; a complete type-led frame for a narrated slide.
export async function stylePlate(style: FilmStyle, title: string, caption: string, slide: boolean,
  index: number, count: number, file: string) {
  const { layout, background, ink, accent, size } = style;
  const song = '/System/Library/Fonts/Supplemental/Songti.ttc';
  const font = process.env.SHIZHEN_FONT || (layout === 'journal' && existsSync(song) ? song : '/System/Library/Fonts/Hiragino Sans GB.ttc');
  const args = ['magick', '-size', '1080x1920', 'xc:' + (slide ? background : 'none')];
  const draw = (color: string, shape: string) => args.push('-fill', color, '-draw', shape);
  let layer = 0;
  const text = (s: string, x: number, y: number, w: number, h: number, pt: number, color: string, align = 'West') => {
    if (!s) return;
    const path = file + '.' + layer++ + '.txt';
    writeFileSync(path, wrap(s, w, pt));
    args.push('(', '-background', 'none', '-font', font, '-fill', color, '-gravity', align,
      '-pointsize', String(pt), '-interline-spacing', String(Math.round(pt * 0.22)), '+size', 'label:@' + path, '-resize', w + 'x' + h + '>',
      '-gravity', align, '-extent', w + 'x' + h, ')', '-gravity', 'NorthWest', '-geometry', '+' + x + '+' + y, '-composite');
  };
  const no = String(index + 1).padStart(2, '0');
  const total = String(count).padStart(2, '0');
  const end = Math.round(88 + 904 * (index + 1) / count);
  if (!slide) {
    if (caption) {
      draw(background + 'EB', 'roundrectangle 48,1330 1032,1702 28,28');
      draw(accent, 'rectangle 90,1368 196,1377');
      text(caption, 90, 1392, 900, 278, size, ink, layout === 'cinema' ? 'Center' : 'West');
    }
    draw(background, 'roundrectangle 60,110 280,192 12,12');
    text(no + ' / ' + total, 60, 110, 220, 82, 36, ink, 'Center');
  } else if (layout === 'journal') {
    draw(accent, 'rectangle 88,175 102,254');
    text(title, 134, 132, 850, 168, 44, ink);
    draw(ink + '40', 'rectangle 88,343 992,346');
    text('“', 68, 424, 360, 290, 280, accent);
    text(caption, 88, 622, 896, 780, size + 25, ink);
    text(no + '   /   ' + total, 88, 1520, 600, 106, 42, accent);
  } else if (layout === 'terminal') {
    for (const x of [102, 145, 188]) draw(accent, `circle ${x},180 ${x + 11},180`);
    draw(accent + '60', 'rectangle 88,238 992,241');
    text(title, 88, 268, 904, 155, 42, ink);
    text('>  FRAME_' + no, 88, 534, 900, 115, 55, accent);
    text(caption, 88, 664, 904, 695, size + 17, ink);
    draw(accent, 'rectangle 88,1460 156,1480');
    text(no + ' / ' + total, 710, 1430, 282, 92, 39, accent, 'East');
  } else {
    draw(accent, 'rectangle 480,413 600,419');
    text(title, 88, 470, 904, 188, 45, accent, 'Center');
    text(caption, 78, 689, 924, 574, size + 13, ink, 'Center');
    text(no + '   /   ' + total, 88, 1430, 904, 94, 37, accent, 'Center');
  }
  draw(ink + '40', 'rectangle 88,1760 992,1767');
  draw(accent, 'rectangle 88,1760 ' + end + ',1767');
  await runCommand([...args, 'PNG32:' + file], dirname(file), 60000);
}
