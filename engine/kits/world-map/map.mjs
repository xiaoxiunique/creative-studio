// 真实世界地图（抽自 p-20261108-1954 一战的 shared/europe.mjs）：真实海岸线和国界按阵营给疆域上色，
// 上面画国家 / 地点节点、同盟虚线、进攻箭头、战线，顶上标题条、底下图例。
// 地图数据用 cut.mjs 从真实国界裁出来（今天的国界 / 某一年的历史疆域），放在项目 shared/ 里，不要手画。
//
//   import GEO, { META } from './geo.mjs';                       // cut.mjs 生成
//   import { createMap } from '../../../../kits/world-map/map.mjs';
//   export const { map, project } = createMap({
//     geo: GEO, meta: META,                                      // meta（今天的国界才有）：key → [中文名, [经, 纬]]，节点不用再写 places
//     places: { paris: ['巴黎', [2.35, 48.85], 'L'], dew: ['德国', [7.6, 50.3], , 'de'] },
//     blocs: { E: { color: '#6F9CC0', label: '协约国' }, C: { color: '#D0563F', label: '同盟国' }, N: { color: '#8E8E86', label: '中立', alpha: .55 } },
//     W: 1080, H: 1440, mid: 680, bg: c => { … },                // 画幅、地图中心的 y、底色（默认深夜蓝）
//   });
//   map({ view: [15, 49, 31], nodes: { fr: 'E', de: 'C' }, at: { de: 1.2 }, links: [['fr', 'ru', 'E', t]],
//         arrows: [['de', 'be', t, '8.4', [dx, dy]]], front: { pts: ['ypres', [3, 49]], at, dur }, hi: ['be'],
//         title: '…', legend: true | ['E', 'C'], fill: { nl: 'N' },
//         disputes: { b89: { at: 1.5, label: '克里米亚', off: [dx, dy] } } | ['b89'] })  // → 镜头 draw(c, u, lt, x)
// disputes：争议地区（cut.mjs --disputes 导出的 DISPUTES 交给 createMap），斜线 + 虚线描边 + 名字牌，at 时刻淡入；label: false 不写名字。
//
// places：id → [名字, [经, 纬], 标签位置, 疆域 key]。标签位置：省略 = 点下方，1 = 点上方，'L' / 'R' = 左 / 右；
//   疆域 key 省略时，id 本身是 geo 里的 key 就给那块疆域上色。有疆域的是「国家」节点（点和字大一号），没有的是城市 / 地名。
// nodes 里的国家给疆域上色并在 at 时刻淡入（x.t = 片段内时间）；fill 只上色不画节点。
// 投影：等距圆柱，经度乘 cos(纬度) 修正（默认 50°，`k` 可改），view = [中心经度, 中心纬度, 每纬度多少像素]。
// project(view)([lon, lat]) → [x, y]，项目要在地图上自己叠东西时用。
import { Path2D } from '@napi-rs/canvas';

const TAU = Math.PI * 2;
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const prog = (t, t0, d = .4) => clamp((t - t0) / d);
const eo = x => 1 - Math.pow(1 - clamp(x), 3);
const eio = x => { x = clamp(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
const appear = (t, at, d = .35) => at == null ? 1 : eo(prog(t, at, d));
function withA(c, a, fn) { if (a <= 0) return; c.save(); c.globalAlpha *= clamp(a); fn(); c.restore(); }
function text(c, s, x, y, font, color, align = 'center') { c.font = font; c.fillStyle = color; c.textAlign = align; c.textBaseline = 'middle'; c.fillText(s, x, y); }
function shadowText(c, s, x, y, font, { color = '#fff', blur = 14, stroke = 0, align = 'center' } = {}) {
  c.save(); c.font = font; c.textAlign = align; c.textBaseline = 'middle';
  if (stroke) { c.lineJoin = 'round'; c.lineWidth = stroke; c.strokeStyle = 'rgba(0,0,0,.55)'; c.strokeText(s, x, y); }
  c.shadowColor = 'rgba(0,0,0,.85)'; c.shadowBlur = blur; c.shadowOffsetY = 3; c.fillStyle = color; c.fillText(s, x, y); c.restore();
}

export function nightBg(W, H, mid) {
  return c => {
    let g = c.createLinearGradient(0, 0, 0, H); [[0, '#0A141B'], [.55, '#12222C'], [1, '#080E12']].forEach(([k, col]) => g.addColorStop(k, col));
    c.fillStyle = g; c.fillRect(0, 0, W, H);
    c.save(); c.globalCompositeOperation = 'lighter';
    g = c.createRadialGradient(W * .5, mid - 60, 0, W * .5, mid - 60, 760); g.addColorStop(0, 'rgba(233,165,74,.10)'); g.addColorStop(1, 'rgba(233,165,74,0)');
    c.fillStyle = g; c.fillRect(0, 0, W, H); c.restore();
  };
}

export function createMap({
  geo, meta = {}, places = {}, blocs = {}, disputes: DISP = {}, disputeColor = '#F2C14E', W = 1080, H = 1440, mid = Math.round(H * .47), k: lat = 50,
  bg = nightBg(W, H, mid), font = (s, w = 600) => `${w} ${s}px "PingFang SC"`, rest = 'x',
  land = '#22313A', restLand = '#1A272E', border = 'rgba(200,215,220,.32)', fog = '#9FB0B4', arrow = '#C8402F', arrowText = '#FFB3A6',
  accent = '#E9A54A', panel = 'rgba(10,18,24,.78)', titleY = 211, legendY = 1236, alpha = .6,
}) {
  const K = Math.cos(lat * Math.PI / 180);
  const PLACES = { ...Object.fromEntries(Object.entries(meta).map(([id, [name, pt]]) => [id, [name, pt]])), ...places };
  const terr = id => PLACES[id]?.[3] ?? (geo[id] ? id : null);
  const toPath = rings => {
    const p = new Path2D();
    for (const r of rings) { p.moveTo(r[0] * K, -r[1]); for (let i = 2; i < r.length; i += 2) p.lineTo(r[i] * K, -r[i + 1]); p.closePath(); }
    return p;
  };
  const PATHS = Object.fromEntries(Object.entries(geo).map(([key, rings]) => [key, toPath(rings)]));
  const DPATHS = Object.fromEntries(Object.entries(DISP).map(([key, d]) => [key, toPath(d.rings)]));
  const color = bl => blocs[bl]?.color ?? fog;
  const project = ([lon0, lat0, s]) => ([lon, la]) => [W / 2 + (lon - lon0) * K * s, mid + (lat0 - la) * s];

  function map({ view, nodes = {}, at = {}, links = [], arrows = [], front, hi = [], title: tt, legend = false, fill = {}, disputes = {} }) {
    const disp = Array.isArray(disputes) ? Object.fromEntries(disputes.map(key => [key, {}])) : disputes;
    for (const key of Object.keys(disp)) if (!DISP[key]) throw new Error(`world-map：没有争议地区 ${key}（cut.mjs --disputes 导出，交给 createMap({ disputes })）`);
    const s = view[2], pr = project(view);
    const pos = id => { if (!PLACES[id]) throw new Error(`world-map：没有地点 ${id}（places / meta 里加）`); return pr(PLACES[id][1]); };
    return (c, u, lt, x) => {
      bg(c);
      // 疆域
      c.save(); c.translate(W / 2, mid); c.scale(s, s); c.translate(-view[0] * K, view[1]);
      c.lineJoin = 'round';
      for (const [key, p] of Object.entries(PATHS)) { c.fillStyle = key === rest ? restLand : land; c.fill(p); }
      const colored = {};
      Object.entries(fill).forEach(([key, bl]) => { colored[key] = [bl, 1]; });
      Object.entries(nodes).forEach(([id, bl]) => { const key = terr(id); if (key) colored[key] = [bl, Math.max(colored[key]?.[1] ?? 0, appear(x.t, at[id] ?? -1, .5))]; });
      for (const [key, [bl, a]] of Object.entries(colored)) {
        if (!PATHS[key] || a <= 0) continue;
        c.globalAlpha = a * (blocs[bl]?.alpha ?? alpha); c.fillStyle = color(bl); c.fill(PATHS[key]); c.globalAlpha = 1;
      }
      c.strokeStyle = border; c.lineWidth = 1.6 / s;
      for (const [key, p] of Object.entries(PATHS)) if (key !== rest) c.stroke(p);
      c.restore();
      // 争议地区：区域里画斜线（屏幕坐标，粗细不随缩放变）、虚线描边、名字牌
      for (const [key, o] of Object.entries(disp)) {
        const a = appear(x.t, o.at ?? -1, .5); if (a <= 0) continue;
        const col = o.color ?? disputeColor, d = DISP[key], T0 = c.getTransform();
        const pts = d.rings.flatMap(r => r.flatMap((v, i) => i % 2 ? [] : [pr([v, r[i + 1]])]));
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
        withA(c, a, () => {
          c.save(); c.translate(W / 2, mid); c.scale(s, s); c.translate(-view[0] * K, view[1]);
          c.globalAlpha *= .22; c.fillStyle = col; c.fill(DPATHS[key]); c.globalAlpha /= .22;
          c.save(); c.clip(DPATHS[key]); c.setTransform(T0);
          c.strokeStyle = col; c.lineWidth = 3; c.globalAlpha *= .85; c.beginPath();
          for (let k = x0 - (y1 - y0); k < x1; k += 13) { c.moveTo(k, y1); c.lineTo(k + (y1 - y0), y0); }
          c.stroke(); c.restore();
          c.strokeStyle = col; c.lineWidth = 3 / s; c.setLineDash([10 / s, 7 / s]); c.stroke(DPATHS[key]); c.setLineDash([]);
          c.restore();
          if (o.label === false) return;
          const lab = o.label ?? d.zh, [lx, ly] = pr(d.label), off = o.off ?? [0, 0], f = font(30, 800);
          c.font = f; const tw = c.measureText(lab).width + 24, mx = lx + off[0], my = ly + off[1];
          c.fillStyle = 'rgba(12,22,29,.9)'; c.beginPath(); c.roundRect(mx - tw / 2, my - 23, tw, 46, 10); c.fill();
          c.strokeStyle = col; c.lineWidth = 2; c.stroke(); text(c, lab, mx, my, f, col);
        });
      }
      // 同盟连线
      links.forEach(([a, b, bl, t0]) => {
        const k = eio(prog(x.t, t0 ?? -1, .5)); if (k <= 0) return;
        const [x0, y0] = pos(a), [x1, y1] = pos(b);
        c.strokeStyle = color(bl); c.lineWidth = 6; c.setLineDash([16, 10]); c.lineCap = 'round';
        c.save(); c.shadowColor = 'rgba(0,0,0,.8)'; c.shadowBlur = 6;
        c.beginPath(); c.moveTo(x0, y0); c.lineTo(lerp(x0, x1, k), lerp(y0, y1, k)); c.stroke(); c.restore(); c.setLineDash([]);
      });
      // 战线
      if (front) {
        const k = eio(prog(x.t, front.at ?? 0, front.dur ?? 1.5)), pts = front.pts.map(p => typeof p === 'string' ? pos(p) : pr(p));
        const segs = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1])), tot = segs.reduce((a, b) => a + b, 0);
        let rem = tot * k; c.strokeStyle = front.color ?? '#E8DCC0'; c.lineWidth = 9; c.lineJoin = 'round'; c.lineCap = 'round';
        c.save(); c.shadowColor = 'rgba(233,165,74,.7)'; c.shadowBlur = 18; c.beginPath(); c.moveTo(...pts[0]);
        for (let i = 0; i < segs.length && rem > 0; i++) { const f = Math.min(1, rem / segs[i]); c.lineTo(lerp(pts[i][0], pts[i + 1][0], f), lerp(pts[i][1], pts[i + 1][1], f)); rem -= segs[i]; }
        c.stroke(); c.restore();
      }
      // 箭头（标签可带偏移 [dx, dy]，免得几支箭头的标签叠在一起）
      arrows.forEach(([a, b, t0, lab, off = [0, 0]]) => {
        const k = eio(prog(x.t, t0, .45)); if (k <= 0) return;
        const [x0, y0] = pos(a), [x1, y1] = pos(b), ang = Math.atan2(y1 - y0, x1 - x0), d = Math.hypot(x1 - x0, y1 - y0);
        const sx = x0 + Math.cos(ang) * 26, sy = y0 + Math.sin(ang) * 26, ex = sx + Math.cos(ang) * (d - 56) * k, ey = sy + Math.sin(ang) * (d - 56) * k;
        c.save(); c.shadowColor = 'rgba(0,0,0,.7)'; c.shadowBlur = 8;
        c.strokeStyle = arrow; c.fillStyle = arrow; c.lineWidth = 8; c.lineCap = 'round';
        c.beginPath(); c.moveTo(sx, sy); c.lineTo(ex, ey); c.stroke();
        c.translate(ex, ey); c.rotate(ang); c.beginPath(); c.moveTo(14, 0); c.lineTo(-18, -16); c.lineTo(-18, 16); c.closePath(); c.fill(); c.restore();
        if (lab && k > .6) withA(c, (k - .6) / .4, () => {
          const mx = (sx + ex) / 2 + off[0], my = (sy + ey) / 2 + off[1];
          c.fillStyle = 'rgba(12,22,29,.88)'; c.font = font(30, 800); const tw = c.measureText(lab).width + 20; c.fillRect(mx - tw / 2, my - 22, tw, 44); text(c, lab, mx, my, font(30, 800), arrowText);
        });
      });
      // 节点
      Object.entries(nodes).forEach(([id, bl]) => {
        const k = appear(x.t, at[id] ?? -1, .3); if (k <= 0) return;
        const [name, , up] = PLACES[id] ?? [], [px, py] = pos(id), col = color(bl), big = !!terr(id);
        withA(c, k, () => {
          if (hi.includes(id)) { const p = (x.t * 1.4) % 1; c.strokeStyle = `rgba(233,165,74,${1 - p})`; c.lineWidth = 4; c.beginPath(); c.arc(px, py, 22 + 50 * p, 0, TAU); c.stroke(); }
          c.beginPath(); c.arc(px, py, (big ? 14 : 11) * (.6 + .4 * k), 0, TAU); c.fillStyle = col; c.fill(); c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 3; c.stroke();
          const f = font(big ? 40 : 34, 800), o = { blur: 10, stroke: 6, color: big ? '#fff' : '#F0E6CF' };
          if (up === 'L' || up === 'R') shadowText(c, name, px + (up === 'L' ? -1 : 1) * 24, py, f, { ...o, align: up === 'L' ? 'right' : 'left' });
          else shadowText(c, name, px, py + (up ? -1 : 1) * (big ? 44 : 36), f, o);
        });
      });
      if (tt) withA(c, appear(lt, 0, .3), () => {
        c.font = font(46, 800); const tw = c.measureText(tt).width + 48;
        c.fillStyle = panel; c.beginPath(); c.roundRect(W / 2 - tw / 2, titleY - 35, tw, 70, 35); c.fill();
        text(c, tt, W / 2, titleY, font(46, 800), accent);
      });
      if (legend) {
        const items = (legend === true ? Object.keys(blocs) : legend).map(bl => [color(bl), blocs[bl]?.label ?? bl]), gap = 240, x0 = W / 2 - (items.length - 1) * gap / 2 - 50;
        c.fillStyle = panel; c.beginPath(); c.roundRect(x0 - 50, legendY - 36, (items.length - 1) * gap + 230, 72, 36); c.fill();
        items.forEach(([col, s2], i) => { const lx = x0 + i * gap; c.fillStyle = col; c.fillRect(lx - 14, legendY - 14, 28, 28); text(c, s2, lx + 26, legendY, font(36, 700), '#EEE', 'left'); });
      }
    };
  }
  return { map, project, places: PLACES, font };
}
