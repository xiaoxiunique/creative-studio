// 时间列表 + 地图联动：上方一块事件列表，背后是固定不动的地图。一条事件写一次，列表文字、国家上色、箭头都从它来。
//
//   import { timelineMap } from '../../../../kits/world-map/timeline.mjs';
//   const shot = timelineMap(eu, {                       // eu = createMap(…) 的返回值
//     view: [15, 49, 30], title: '1914 · 一个月里的宣战连锁',
//     events: [['6.28', 'bs', null, '萨拉热窝：奥匈皇储遇刺'], ['7.28', 'ah', 'rs', '奥匈对塞尔维亚宣战'], …],
//     at: [S.at[3], S.at[4], …],                          // 每条事件亮起的时刻（片段内时间 x.t），一般对着台词
//     sides: { ah: 'C', de: 'C', rs: 'E', ru: 'E', … },  // 卷进来的国家 / 地点按阵营上色（blocs 的 key）
//   });                                                  // → 镜头 draw(c, u, lt, x)
//
// 事件 = [日期, 发起, 对象, 文字]：对象为 null 时画成那个点的脉冲（刺杀、起义这种）；有对象画一支箭头，箭头上标日期。
// 当前事件：列表那一行琥珀底 + 竖条，箭头粗而亮；之前的：行变暗、箭头变细变淡但留着；之后的还没出现。
// 列表最多 rows 行（默认 5），多了往上滚。镜头不动（用户 2026-11-08 要求），view 要把所有国家都框进去；列表占上方，createMap 的 mid 放低一点（3:4 约 930）。
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)), lerp = (a, b, t) => a + (b - a) * t;
const eo = x => 1 - Math.pow(1 - clamp(x), 3), eio = x => { x = clamp(x); return x < .5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };

export function timelineMap(wm, { view, title, events, at, sides = {}, rows = 5, legend = true, W = 1080, top = 70, rowH = 78,
  accent = '#E9A54A', arrow = '#E2462F', arrowText = '#FFB3A6' }) {
  if (at.length !== events.length) throw new Error(`timelineMap：${events.length} 条事件，at 给了 ${at.length} 个时刻`);
  for (const [, a, b] of events) for (const id of [a, b]) if (id && !wm.places[id]) throw new Error(`timelineMap：没有地点 ${id}（places / meta 里加）`);
  const F = wm.font, pr = wm.project(view), PX = 60, PW = W - 2 * PX;
  return (c, u, lt, x) => {
    const t = x.t, cur = events.findLastIndex((_, i) => t >= at[i]), ev = events[cur];
    // 地图：卷进来的按阵营上色，没对象的事件给那个点加脉冲
    const nodes = {}, ats = {};
    events.forEach(([, a, b], i) => { if (t < at[i]) return; for (const id of [a, b]) if (id && !(id in nodes)) { nodes[id] = sides[id]; ats[id] = at[i]; } });
    wm.map({ view, nodes, at: ats, hi: ev && !ev[2] ? [ev[1]] : [], legend })(c, u, lt, x);
    // 箭头
    events.forEach(([d, a, b], i) => {
      if (!b || t < at[i]) return;
      const now = i === cur, g = eio((t - at[i]) / .5), h = now ? 1 : .7;
      const [x0, y0] = pr(wm.places[a][1]), [x1, y1] = pr(wm.places[b][1]), ang = Math.atan2(y1 - y0, x1 - x0), len = Math.hypot(x1 - x0, y1 - y0);
      const sx = x0 + Math.cos(ang) * 26, sy = y0 + Math.sin(ang) * 26, ex = sx + Math.cos(ang) * (len - 56) * g, ey = sy + Math.sin(ang) * (len - 56) * g;
      c.save(); c.globalAlpha = now ? 1 : .38; c.strokeStyle = c.fillStyle = arrow; c.lineWidth = now ? 9 : 5; c.lineCap = 'round';
      c.shadowColor = 'rgba(0,0,0,.7)'; c.shadowBlur = 8; c.beginPath(); c.moveTo(sx, sy); c.lineTo(ex, ey); c.stroke();
      c.translate(ex, ey); c.rotate(ang); c.beginPath(); c.moveTo(14 * h, 0); c.lineTo(-18 * h, -16 * h); c.lineTo(-18 * h, 16 * h); c.closePath(); c.fill(); c.restore();
      if (now && g > .7) {
        const mx = (sx + ex) / 2, my = (sy + ey) / 2 - 34; c.font = F(32, 800); const tw = c.measureText(d).width + 24;
        c.fillStyle = 'rgba(12,22,29,.9)'; c.fillRect(mx - tw / 2, my - 23, tw, 46); c.fillStyle = arrowText; c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(d, mx, my);
      }
    });
    // 列表
    const shown = Math.min(rows, Math.max(1, cur + 1)), panelH = 84 + shown * rowH;
    const sc = cur >= rows ? lerp(cur - rows, cur - rows + 1, eio((t - at[cur]) / .5)) : 0;
    c.save(); c.fillStyle = 'rgba(8,14,19,.86)'; c.beginPath(); c.roundRect(PX, top, PW, panelH, 26); c.fill();
    c.strokeStyle = 'rgba(233,165,74,.35)'; c.lineWidth = 2; c.stroke();
    c.textBaseline = 'middle';
    if (title) { c.fillStyle = accent; c.font = F(36, 800); c.textAlign = 'left'; c.fillText(title, PX + 34, top + 44); }
    c.beginPath(); c.rect(PX, top + 80, PW, panelH - 84); c.clip();
    events.forEach(([d, , , txt], i) => {
      if (t < at[i]) return;
      const y = top + 80 + (i - sc + .5) * rowH, a = eo((t - at[i]) / .35), now = i === cur;
      if (y < top + 40 || y > top + panelH + 40) return;
      c.save(); c.globalAlpha = a * (now ? 1 : .5); c.translate((1 - a) * 40, 0);
      if (now) { c.fillStyle = 'rgba(233,165,74,.14)'; c.fillRect(PX + 14, y - rowH / 2 + 6, PW - 28, rowH - 12); c.fillStyle = accent; c.fillRect(PX + 14, y - rowH / 2 + 6, 6, rowH - 12); }
      c.fillStyle = now ? accent : '#C9B48A'; c.font = F(36, 800); c.textAlign = 'right'; c.fillText(d, PX + 140, y);
      c.fillStyle = now ? '#FFFFFF' : '#C8D2D6'; c.font = F(36, now ? 700 : 500); c.textAlign = 'left'; c.fillText(txt, PX + 170, y);
      c.restore();
    });
    c.restore();
  };
}
