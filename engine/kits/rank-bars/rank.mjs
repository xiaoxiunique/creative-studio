// rank-bars：3:4 竖版排行条形图（1080 × 1440；首次用于「看懂世界的一分钟」）。画风照 kits/danger-map：米白底细网格、墨色字、金色高亮。
// 所有名次的空槽一开始就排好（名次 + 灰色轨道 + 「？」），从最后一名往上一根根长出来，最后停在第一名；
// highlight 里的行用金色（「中国」「你的省」），notes 里的行揭晓时弹一句说明并多停一会；第一名红色，片尾放大配一句为什么。
//
// const R = createRank({
//   title: { caption: '世界银行 · 2023', text: '全球谁最长寿？', sub: '各国人均预期寿命' },
//   rows: [{ name: '日本', value: 84.5 }, …],          // 顺序随意，按 value 从高到低排名次；最多 32 行
//   unit: '岁', fmt: v => v.toFixed(1),                 // 数值怎么写（默认千分位整数）
//   highlight: ['中国'], notes: { 中国: '78.6 岁，排第 9' },
//   footnote: '数据：世界银行 WDI，2023 年',
//   step: 1.2,                                          // 每行停多久（秒）；有 note 的行再多停 noteHold（默认 2.4）
// });
// 片段：export const { dur, frame, sfx } = R.intro({ lines: ['全球 30 个国家，', '谁最长寿？'] });
//       R.reveal()（整段揭晓；行多时可 R.reveal({ from: 0, to: 15 }) 拆成几段，from / to 是揭晓顺序的下标）
//       R.finale({ why: '饮食清淡、全民医保……' })
import { useFonts } from '../../lib/fonts.mjs';
import { clamp, lerp, inv, eOutCubic } from '../../lib/math.mjs';

useFonts('pingfang');
export const W = 1080, H = 1440;
export const F = 'PingFang SC';
export const BG = '#F6F5EF', INK = '#1E2A33', MUTED = '#9A9A9A', BAR = '#6D89AD', GOLD = '#E8C04A', TOP = '#8E2323', TRACK = '#E6E3D8';
const eBack = t => { const c = 1.9; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
const MAX_ROWS = 32;
const CHART = [262, 1330];                                  // 图表区上下沿
const RANK_X = 96, NAME_X = 300, BAR_X = 318, BAR_MAX = 560;

export function rrect(c, x, y, w, h, r) { c.beginPath(); c.roundRect(x, y, w, h, r); }

// 按宽度断行（中文逐字、英文数字整词），最多 max 行，超了报错
export function wrap(c, text, w, max = 3) {
  const toks = text.match(/[A-Za-z0-9.,%\-]+|./gu) ?? [];
  const lines = [''];
  for (const s of toks) {
    if (c.measureText(lines.at(-1) + s).width > w && lines.at(-1)) lines.push('');
    lines[lines.length - 1] += s;
  }
  if (lines.length > max) throw new Error(`文字太长，超过 ${max} 行：${text.slice(0, 12)}…`);
  return lines;
}

export function background(c) {
  c.fillStyle = BG; c.fillRect(0, 0, W, H);
  c.strokeStyle = 'rgba(0,0,0,.035)'; c.lineWidth = 1;
  for (let x = 0; x <= W; x += 36) { c.beginPath(); c.moveTo(x + .5, 0); c.lineTo(x + .5, H); c.stroke(); }
  for (let y = 0; y <= H; y += 36) { c.beginPath(); c.moveTo(0, y + .5); c.lineTo(W, y + .5); c.stroke(); }
}

export function createRank(cfg) {
  const { unit = '', highlight = [], notes = {}, footnote = '', step = 1.2, noteHold = 2.4 } = cfg;
  const fmt = cfg.fmt ?? (v => Math.round(v).toLocaleString('zh-CN'));
  const rows = [...cfg.rows].sort((a, b) => b.value - a.value);          // 名次：0 = 第一名
  const n = rows.length;
  if (!n) throw new Error('rows 是空的');
  if (n > MAX_ROWS) throw new Error(`${n} 行太多，最多 ${MAX_ROWS} 行：挑前后各几名`);
  for (const k of [...highlight, ...Object.keys(notes)]) if (!rows.some(r => r.name === k)) throw new Error(`不在 rows 里：${k}`);
  if (rows.at(-1).value < 0) throw new Error('数值不能是负数');
  const vmax = rows[0].value;
  const rowH = Math.min(72, (CHART[1] - CHART[0]) / n), barH = rowH * .62;
  const top = CHART[0] + ((CHART[1] - CHART[0]) - rowH * n) / 2;        // 行少时整体居中
  const rowY = r => top + r * rowH + rowH / 2;                           // 第 r 名这一行的中线
  const fs = clamp(rowH * .6, 20, 32);

  // 揭晓顺序：最后一名先出，第一名最后；每行开始时刻
  const order = rows.map((_, r) => n - 1 - r);
  const start = [];
  let acc = 0;
  for (const r of order) { start.push(acc); acc += step + (notes[rows[r].name] ? noteHold : 0); }
  const REVEAL = acc + .6;                                               // 第一名长完再留一会
  const at = r => start[order.indexOf(r)];

  function title(c, a = 1) {
    const T = cfg.title;
    c.save(); c.globalAlpha = a; c.textBaseline = 'alphabetic';
    c.fillStyle = MUTED; c.font = `400 22px "${F}"`; c.textAlign = 'left'; c.fillText(T.caption ?? '', 40, 52);
    c.fillStyle = INK; c.font = `600 60px "${F}"`; c.textAlign = 'center'; c.fillText(T.text, W / 2, 148);
    if (T.sub) { c.fillStyle = '#5D666D'; c.font = `400 28px "${F}"`; c.fillText(T.sub, W / 2, 204); }
    c.restore();
  }
  function foot(c, a = 1) {
    c.save(); c.globalAlpha = a; c.fillStyle = '#8A8A8A'; c.font = `400 20px "${F}"`; c.textAlign = 'center'; c.textBaseline = 'alphabetic';
    c.fillText(footnote, W / 2, 1400); c.restore();
  }
  const colorOf = r => (r === 0 ? TOP : highlight.includes(rows[r].name) ? GOLD : BAR);

  // g：揭晓时间轴上的时刻（<0 = 全没揭晓）；dim：除第一名以外的行变淡
  function chart(c, g, { dim = 0, tracks = 1 } = {}) {
    c.textBaseline = 'middle';
    for (let r = 0; r < n; r++) {
      const y = rowY(r), t0 = at(r), p = eOutCubic(inv(t0, t0 + .5, g)), shown = g >= t0;
      const hi = highlight.includes(rows[r].name);
      c.save(); c.globalAlpha = (r === 0 ? 1 : 1 - .65 * dim);
      c.fillStyle = MUTED; c.font = `500 ${fs * .8}px "${F}"`; c.textAlign = 'right';
      c.globalAlpha *= tracks; c.fillText(String(r + 1), RANK_X, y);
      rrect(c, BAR_X, y - barH / 2, BAR_MAX, barH, barH / 2); c.fillStyle = TRACK; c.globalAlpha *= .6; c.fill();
      c.restore();
      c.save(); c.globalAlpha = (r === 0 ? 1 : 1 - .65 * dim);
      c.textAlign = 'right';
      if (!shown) { c.globalAlpha *= tracks; c.fillStyle = '#C4C0B5'; c.font = `500 ${fs}px "${F}"`; c.fillText('？', NAME_X, y); c.restore(); continue; }
      const w = Math.max(barH, BAR_MAX * rows[r].value / vmax * p);
      c.save(); if (r === 0 || hi) { c.shadowColor = 'rgba(0,0,0,.18)'; c.shadowBlur = 10; c.shadowOffsetY = 3; }
      rrect(c, BAR_X, y - barH / 2, w, barH, barH / 2); c.fillStyle = colorOf(r); c.fill(); c.restore();
      c.globalAlpha *= inv(t0, t0 + .25, g);
      c.fillStyle = INK; c.font = `${hi || r === 0 ? 700 : 500} ${fs}px "${F}"`; c.fillText(rows[r].name, NAME_X, y);
      c.textAlign = 'left'; c.fillStyle = r === 0 ? TOP : '#3A4650'; c.font = `600 ${fs * .9}px "${F}"`;
      c.fillText(fmt(rows[r].value * p) + unit, BAR_X + w + 12, y);
      c.restore();
    }
  }

  // 有 note 的行揭晓后弹一个白色说明框，停到下一行开始
  function bubble(c, g) {
    for (let i = 0; i < order.length; i++) {
      const r = order[i], text = notes[rows[r].name];
      if (!text) continue;
      const t0 = start[i] + .45, t1 = (start[i + 1] ?? REVEAL) - .05;
      if (g < t0 || g > t1 + .2) continue;
      const a = Math.min(inv(t0, t0 + .2, g), 1 - inv(t1, t1 + .2, g)), s = Math.min(eBack(inv(t0, t0 + .3, g)), 1.08);
      c.font = `600 30px "${F}"`;
      const lines = wrap(c, text, 420, 3), bw = Math.max(...lines.map(l => c.measureText(l).width)) + 48, bh = lines.length * 42 + 30;
      const y = rowY(r), bx = W - 40 - bw, by = clamp(y < 700 ? y + rowH * .8 : y - rowH * .8 - bh, CHART[0], CHART[1] - bh);
      c.save(); c.globalAlpha = a; c.translate(bx + bw / 2, by + bh / 2); c.scale(s, s); c.translate(-(bx + bw / 2), -(by + bh / 2));
      c.shadowColor = 'rgba(0,0,0,.2)'; c.shadowBlur = 18; c.shadowOffsetY = 6;
      rrect(c, bx, by, bw, bh, 16); c.fillStyle = '#fff'; c.fill(); c.shadowColor = 'transparent';
      c.fillStyle = highlight.includes(rows[r].name) ? GOLD : INK; c.fillRect(bx, by + 14, 6, bh - 28);
      c.fillStyle = INK; c.textAlign = 'left'; c.textBaseline = 'alphabetic';
      lines.forEach((l, j) => c.fillText(l, bx + 26, by + 50 + j * 42));
      c.restore();
    }
  }

  // 片头：标题 + 空槽，中间两行大字抛问题
  function intro({ lines = [`${n} 个上榜，`, '第一名是谁？'], dur = 3.6 } = {}) {
    function frame(c, t) {
      background(c); title(c, inv(.1, .6, t));
      chart(c, -1, { tracks: inv(.3, 1, t) });
      const a = inv(.5, .9, t) * (1 - inv(dur - .45, dur - .05, t));
      c.save(); c.globalAlpha = a;
      rrect(c, 140, 600, W - 280, 220, 24); c.fillStyle = 'rgba(30,42,51,.92)'; c.fill();
      c.fillStyle = '#fff'; c.font = `600 54px "${F}"`; c.textAlign = 'center'; c.textBaseline = 'middle';
      c.fillText(lines[0], W / 2, 672); c.fillStyle = GOLD; c.fillText(lines[1] ?? '', W / 2, 750);
      c.restore();
      foot(c, inv(.3, 1, t));
    }
    return { dur, frame, sfx: (add, k) => { add(.05, k.whoosh(), .35); add(.5, k.pop(700), .4); } };
  }

  // 揭晓：from / to 是揭晓顺序的下标（默认整段）
  function reveal({ from = 0, to = n } = {}) {
    const g0 = start[from], g1 = to >= n ? REVEAL : start[to];
    const dur = Math.round((g1 - g0) * 10) / 10;
    function frame(c, t) { background(c); title(c); const g = g0 + t; chart(c, g); bubble(c, g); foot(c); }
    function sfx(add, k) {
      for (let i = from; i < Math.min(to, n); i++) {
        const r = order[i], t = start[i] - g0;
        add(t + .02, k.pop(lerp(520, 1250, 1 - r / Math.max(1, n - 1))), r === 0 ? .7 : .45);   // 名次越靠前音越高
        if (highlight.includes(rows[r].name) || r === 0) add(t, k.whoosh(), .3);
        if (r === 0) add(t + .05, k.thud(), .5);
      }
    }
    return { dur, frame, sfx };
  }

  // 片尾：其余变淡，第一名下方一张卡写名字、数值和为什么
  function finale({ why = '', dur = 6 } = {}) {
    function frame(c, t) {
      background(c); title(c);
      chart(c, REVEAL, { dim: eOutCubic(inv(0, .6, t)) });
      foot(c);
      const a = inv(.4, .9, t), s = Math.min(eBack(inv(.4, .8, t)), 1.06);
      c.save(); c.font = `400 32px "${F}"`;
      const lines = why ? wrap(c, why, W - 280, 3) : [];
      const bh = 150 + lines.length * 46, by = 1300 - bh;
      c.globalAlpha = a; c.translate(W / 2, by + bh / 2); c.scale(s, s); c.translate(-W / 2, -(by + bh / 2));
      c.shadowColor = 'rgba(0,0,0,.25)'; c.shadowBlur = 24; c.shadowOffsetY = 8;
      rrect(c, 100, by, W - 200, bh, 24); c.fillStyle = '#fff'; c.fill(); c.shadowColor = 'transparent';
      c.textAlign = 'center'; c.textBaseline = 'alphabetic';
      c.fillStyle = MUTED; c.font = `500 26px "${F}"`; c.fillText('第一名', W / 2, by + 50);
      c.fillStyle = TOP; c.font = `700 52px "${F}"`; c.fillText(`${rows[0].name}  ${fmt(rows[0].value)}${unit}`, W / 2, by + 116);
      c.fillStyle = '#3A4650'; c.font = `400 32px "${F}"`; lines.forEach((l, j) => c.fillText(l, W / 2, by + 168 + j * 46));
      c.restore();
    }
    return { dur, frame, sfx: (add, k) => { add(.35, k.whoosh(), .3); add(.45, k.pop(1300), .5); } };
  }

  return { intro, reveal, finale, rows, order, start, REVEAL, W, H };
}
