// 「放大招」cut-in（DNF 觉醒技风格），首次用于 projects/demo/lockscreen-year 的节日大招。
// 一次大招 = 时停 F 秒：闪白 + 震屏，整屏压暗染色，上下黑边合拢，放射速度线；一条斜色带横切画面，
// 左边斜切面板里是「立绘」（emoji 或图片，裁掉透明边后 cover 铺满面板，带残影甩进来再慢慢推近），
// 右边标签 + 日期，技能名（默认优设标题黑）砸下来，可带副标题和左上角连击标签；最后色带收成一道光消失。
//
//   import { createCutIns } from '../../kits/cut-in/cutin.mjs';           // project.mjs 里加 deps: ['../../kits/cut-in']
//   const cuts = createCutIns([
//     { T0: 9.375, F: .9375, tag: '春节', date: '2.17', skill: '万家灯火', art: '🧧', c1: '#ff2a3a', c2: '#ffb347', ink: '#5a0010' },
//     { T0: 0, F: 1.17, tag: '元旦', date: '1.01', skill: '2026 开局', sub: '满血 365 天', art: '🧨', instant: true, … },
//     { …, badge: ['2 连击', '双节 COMBO'] },
//   ]);
//   cuts.shake(T) → [dx, dy]   世界层的震屏偏移（画背景 / 主体前 translate 一下）
//   cuts.draw(c, T)             画 cut-in（压在主体和字幕之上；HUD、颗粒可以再盖在上面）
//   cuts.at(T) → { item, a }    当前是哪一个大招、进行了多久（没有就是 null）
//
// 每一项：T0 开始时刻（建议落在拍点上）、F 时停时长（建议整拍数）、tag 标签、date 日期文字、skill 技能名、sub 副标题（可选）、
// art 立绘（emoji 字符串，或 Image / Canvas）、c1 / c2 色带两端色（#rrggbb）、ink 深色描边、
// instant（可选：第一帧色带就在、闪白放在大字落地时——放在片头当首帧用）、badge（可选：[大字, 小字] 左上角标签）、
// seed（可选：速度线 / 震屏的随机种子，默认按 T0 算）。
// 坐标按 1080 宽设计；其他画幅传 { W, H }，会整体按 W / 1080 缩放，bandY 是色带中心（画布像素）。
import { createCanvas } from '@napi-rs/canvas';
import { useFonts } from '../../lib/fonts.mjs';
import { clamp, inv, eOutCubic, rng } from '../../lib/math.mjs';

useFonts('ysbth', 'emoji');

const eOutBack = u => { const c = 1.9; return 1 + (c + 1) * Math.pow(u - 1, 3) + c * Math.pow(u - 1, 2); };

// emoji → 裁掉透明边的位图；图片原样用
function portrait(art) {
  if (typeof art !== 'string') return art;
  const S0 = 1000, cv = createCanvas(S0, S0), g = cv.getContext('2d');
  g.font = '760px AppleEmoji'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(art, S0 / 2, S0 / 2);
  const px = g.getImageData(0, 0, S0, S0).data;
  let x0 = S0, y0 = S0, x1 = 0, y1 = 0;
  for (let y = 0; y < S0; y++) for (let x = 0; x < S0; x++) if (px[(y * S0 + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const out = createCanvas(x1 - x0 + 1, y1 - y0 + 1);
  out.getContext('2d').drawImage(cv, -x0, -y0);
  return out;
}

export function createCutIns(items, { W: CW = 1080, H: CH = 1920, bandY, font = 'YouSheBiaoTiHei' } = {}) {
  const K = CW / 1080, W = 1080, H = CH / K;            // 设计坐标：宽 1080
  const BY = (bandY ?? CH * 11 / 24) / K, BH = 500;     // 色带中心 / 高度（1920 高时中心在 880）
  const ANG = -.17, PL = -600, PR = -70;                // 色带倾角；立绘面板左右（色带坐标）
  const FT = font;
  const list = items.map(it => ({ seed: Math.round(it.T0 * 1000), ...it, P: portrait(it.art) }));

  // 放射速度线：预渲染一张，每个大招转一个角度
  const RAD = createCanvas(Math.ceil(W), Math.ceil(H));
  {
    const g = RAD.getContext('2d'), r = rng(77);
    g.translate(W / 2, BY);
    for (let i = 0; i < 90; i++) {
      const a = r() * 6.283, w = .004 + r() * .012, r0 = 380 + r() * 260;
      g.fillStyle = `rgba(255,255,255,${.05 + r() * .16})`;
      g.beginPath(); g.moveTo(Math.cos(a - w) * r0, Math.sin(a - w) * r0); g.lineTo(Math.cos(a) * 2400, Math.sin(a) * 2400);
      g.lineTo(Math.cos(a + w) * r0, Math.sin(a + w) * r0); g.closePath(); g.fill();
    }
  }

  function at(T) {
    for (const item of list) { const a = T - item.T0; if (a >= -.02 && a < item.F + .08) return { item, a }; }
    return null;
  }

  // 进场 0.1s 弹开（instant 的第一帧就在），退场最后 0.14s 收成一条线
  const openK = (a, h) => h.instant || a >= .1 ? 1 : eOutBack(clamp(a / .1));
  const closeK = (a, F) => 1 - eOutCubic(inv(F - .16, F - .02, a));

  function shake(T) {
    const k = at(T); if (!k || k.a < 0) return [0, 0];
    const e = 18 * K * Math.exp(-k.a * 11), r = rng(Math.floor(T * 60) + k.item.seed);
    return [(r() - .5) * 2 * e, (r() - .5) * 2 * e];
  }

  function draw(c, T) {
    const k = at(T); if (!k) return;
    const h = k.item, a = Math.max(0, k.a), cl = closeK(a, h.F);
    const env = Math.min(h.instant ? 1 : clamp(a / .06), cl);

    c.save();
    if (K !== 1) c.scale(K, K);
    // 压暗 + 主色染一层
    c.fillStyle = `rgba(0,0,0,${.6 * env})`; c.fillRect(0, 0, W, H);
    c.globalCompositeOperation = 'lighter';
    const tg = c.createRadialGradient(W / 2, BY, 0, W / 2, BY, 1100);
    tg.addColorStop(0, h.c1 + '55'); tg.addColorStop(1, h.c1 + '00');
    c.globalAlpha = env; c.fillStyle = tg; c.fillRect(0, 0, W, H);
    // 放射速度线
    c.save(); c.translate(W / 2, BY); c.rotate((h.seed % 7) * .3 + a * .25); c.translate(-W / 2, -BY);
    c.globalAlpha = env * .9; c.drawImage(RAD, 0, 0);
    c.restore();
    c.globalCompositeOperation = 'source-over'; c.globalAlpha = 1;

    // 上下黑边
    const lb = 170 * (h.instant ? 1 : eOutCubic(clamp(a / .12))) * cl;
    c.fillStyle = '#000'; c.fillRect(0, 0, W, lb); c.fillRect(0, H - lb, W, lb);

    // 斜色带
    const hh = BH * openK(a, h) * cl;
    c.translate(W / 2, BY); c.rotate(ANG);
    if (hh > 1) {
      c.save(); c.beginPath(); c.rect(-W, -hh / 2, 3 * W, hh); c.clip();
      const bg = c.createLinearGradient(-W * .7, 0, W * .7, 0);
      bg.addColorStop(0, h.ink); bg.addColorStop(.35, h.c1); bg.addColorStop(1, h.c2);
      c.fillStyle = bg; c.fillRect(-W * 1.5, -hh / 2, W * 3, hh);
      // 斜纹
      c.globalAlpha = .12; c.fillStyle = '#fff';
      for (let x = -1600 + ((a * 900) % 60); x < 1600; x += 60) { c.beginPath(); c.moveTo(x, -hh / 2); c.lineTo(x + 26, -hh / 2); c.lineTo(x + 26 - hh * .5, hh / 2); c.lineTo(x - hh * .5, hh / 2); c.fill(); }
      c.globalAlpha = 1;
      // 横向速度线（从右往左飞）
      const r = rng(h.seed * 13);
      c.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 46; i++) {
        const y = (r() - .5) * hh, len = 120 + r() * 420, sp = 2600 + r() * 3200, x0 = r() * 2400;
        const x = 1300 - ((x0 + a * sp) % 2600);
        c.fillStyle = `rgba(255,255,255,${.12 + r() * .4})`;
        c.fillRect(x, y, len, 1.5 + r() * 3.5);
      }
      c.globalCompositeOperation = 'source-over';
      // 立绘面板：cover 铺满，带残影甩进来，之后慢慢推近
      const slide = -900 * Math.pow(1 - clamp(a / .12), 3);
      const P = h.P, PW = PR - PL;
      c.save();
      c.translate(slide, 0);
      c.beginPath(); c.moveTo(-W * 1.5, -hh / 2); c.lineTo(PR + hh * .22, -hh / 2); c.lineTo(PR - hh * .22, hh / 2); c.lineTo(-W * 1.5, hh / 2); c.closePath();
      c.save(); c.clip();
      const pg = c.createRadialGradient((PL + PR) / 2, 0, 0, (PL + PR) / 2, 0, PW * .8);
      pg.addColorStop(0, h.c2); pg.addColorStop(.6, h.c1); pg.addColorStop(1, h.ink);
      c.fillStyle = pg; c.fillRect(-W * 1.5, -hh / 2, W * 1.5 + PR + hh * .3, hh);
      const s = Math.max((PW + 60) / P.width, (BH + 40) / P.height) * (1.02 + .07 * a / h.F);
      const pw = P.width * s, ph = P.height * s, cx = (PL + PR) / 2 + 30 * a;
      c.globalAlpha = .3; c.drawImage(P, cx - pw / 2 - 90, -ph / 2, pw, ph);    // 残影
      c.globalAlpha = 1; c.drawImage(P, cx - pw / 2, -ph / 2, pw, ph);
      c.restore();
      c.strokeStyle = 'rgba(255,255,255,.95)'; c.lineWidth = 8; c.stroke();     // 面板描边
      c.restore();
      c.restore();
      // 色带上下亮边
      c.fillStyle = 'rgba(255,255,255,.95)';
      c.fillRect(-W * 1.5, -hh / 2 - 4, W * 3, 6); c.fillRect(-W * 1.5, hh / 2 - 2, W * 3, 6);
    } else if (a > h.F / 2) {
      // 收尾那一道光
      const fl = 1 - inv(h.F - .02, h.F + .08, a);
      c.fillStyle = `rgba(255,255,255,${fl})`; c.fillRect(-W * 1.5, -3 * fl, W * 3, 6 * fl);
    }

    // 标签 + 日期，然后技能名砸下来
    const ts = a - .08;
    if (ts > 0 && hh > 4) {
      const s = 1 + 1.3 * Math.pow(1 - clamp(ts / .11), 3), al = clamp(ts / .05) * cl;
      c.save(); c.translate(130, 40); c.transform(1, 0, -.2, 1, 0, 0); c.globalAlpha = al;
      c.font = `64px ${FT}`; c.textBaseline = 'alphabetic'; c.textAlign = 'left';
      const tw = c.measureText(h.tag).width;
      c.fillStyle = '#fff'; c.beginPath(); c.roundRect(-150, -170, tw + 44, 84, 10); c.fill();
      c.fillStyle = h.ink; c.fillText(h.tag, -128, -104);
      if (h.date) { c.fillStyle = '#fff'; c.font = `56px ${FT}`; c.fillText(h.date, -150 + tw + 64, -106); }
      c.font = `150px ${FT}`; c.textAlign = 'center';
      const fit = Math.min(1, 600 / c.measureText(h.skill).width);   // 长技能名缩到色带里
      c.translate(40, 0); c.scale(s * fit, s * fit); c.translate(-40, 0);
      c.lineJoin = 'round';
      c.lineWidth = 22; c.strokeStyle = h.ink; c.strokeText(h.skill, 40, 70);
      c.shadowColor = h.c2; c.shadowBlur = 40;
      const tf = c.createLinearGradient(0, -50, 0, 80);
      tf.addColorStop(0, '#ffffff'); tf.addColorStop(.55, '#fff6d8'); tf.addColorStop(1, h.c2);
      c.fillStyle = tf; c.fillText(h.skill, 40, 70);
      c.shadowBlur = 0;
      if (h.sub) {
        c.font = `58px ${FT}`; c.lineWidth = 10; c.strokeStyle = h.ink; c.strokeText(h.sub, 40, 160);
        c.fillStyle = h.c2; c.fillText(h.sub, 40, 160);
      }
      c.restore();
    }
    c.restore();

    // 左上角连击标签
    if (h.badge && a > .1) {
      const ca = clamp((a - .1) / .08) * cl, s = 1 + .6 * Math.pow(1 - clamp((a - .1) / .12), 3);
      c.save(); if (K !== 1) c.scale(K, K);
      c.globalAlpha = ca; c.translate(80, 330); c.transform(1, 0, -.2, 1, 0, 0); c.scale(s, s);
      c.textAlign = 'left'; c.font = `92px ${FT}`;
      c.lineWidth = 14; c.strokeStyle = '#000'; c.lineJoin = 'round'; c.strokeText(h.badge[0], 0, 0);
      c.fillStyle = '#ffd700'; c.fillText(h.badge[0], 0, 0);
      c.font = `44px ${FT}`; c.lineWidth = 9; c.strokeText(h.badge[1], 0, 60); c.fillStyle = '#fff'; c.fillText(h.badge[1], 0, 60);
      c.restore();
    }

    // 闪白：普通大招在第一帧，instant 放在大字落地那一下（第一帧不是白屏）
    const hit = h.instant ? a - .19 : a;
    const fl = hit >= 0 ? .7 * Math.exp(-hit * 22) : 0;
    if (fl > .01) { c.fillStyle = `rgba(255,255,255,${fl})`; c.fillRect(0, 0, CW, CH); }
  }

  return { at, shake, draw };
}
