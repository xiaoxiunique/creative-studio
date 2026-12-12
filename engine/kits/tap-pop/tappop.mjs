// 点按弹字（「功德 +1」那种）：每点一下，点按处弹出一个「发财」，放大回弹 → 往上飘 → 淡出，四周迸出几颗小星星。首次用于 projects/pipeline/bxs-appstore；projects/demo/free-databases 用它给每张卡片飘「免费」。
//
//   import { createTapPops } from '../../kits/tap-pop/tappop.mjs';      // project.mjs 里加 deps: ['../../kits/tap-pop']
//   const pops = createTapPops({ size: 64 });                             // 选项见下
//   pops.draw(c, t, [[1.0, 300, 820], [1.6, 420, 900]]);                  // [点按时刻, x, y]，坐标就是当前画布变换下的坐标
//
// 选项：words 文字列表（第 i 次点按用 words[i % n]，默认 ['发财']）、size 字号、font 字体（默认优设标题黑）、
// fill 渐变两端色、stroke 内描边色、outline 外描边色、life 每个弹字持续秒数、rise 上飘距离（和 size 同单位）、
// lift 弹字起点在点按处上方多少、seed 随机种子（漂移方向、倾斜、星星都按 种子 + 点按序号 算，同样的输入出同样的画面）。
import { useFonts } from '../../lib/fonts.mjs';
import { clamp, inv, rng } from '../../lib/math.mjs';

useFonts('ysbth');

const eo = u => 1 - Math.pow(1 - clamp(u), 3);
const bo = u => { u = clamp(u); const a = 2.2, b = a + 1; return 1 + b * Math.pow(u - 1, 3) + a * Math.pow(u - 1, 2); };

function star(c, x, y, r) {
  c.beginPath();
  for (let i = 0; i < 8; i++) { const a = -Math.PI / 2 + i * Math.PI / 4, rr = i % 2 ? r * .38 : r; c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr); }
  c.closePath(); c.fill();
}

export function createTapPops({ words = ['发财'], size = 64, font = 'YSBTH', fill = ['#FFE680', '#FF8A1F'], stroke = '#C81E1E', outline = '#FFFFFF',
  life = .95, rise = 2.2, lift = .6, seed = 8 } = {}) {
  function one(c, a, x, y, i) {
    const r = rng(seed * 1000 + i), drift = (r() - .5) * size * 1.2, tilt = (r() - .5) * .35, word = words[i % words.length];
    const s = bo(inv(0, .24, a)), alpha = 1 - inv(life - .3, life, a), up = eo(a / life);
    // 星星：前 0.45s 从点按处往外迸
    const sp = inv(0, .45, a);
    if (sp > 0 && sp < 1) {
      for (let k = 0; k < 6; k++) {
        const an = k / 6 * Math.PI * 2 + r() * .6, d = size * (.5 + 1.1 * eo(sp)) * (.8 + r() * .5);
        c.fillStyle = k % 2 ? '#FFC23D' : stroke; c.globalAlpha = 1 - sp;
        star(c, x + Math.cos(an) * d, y + Math.sin(an) * d * .8, size * (.16 + .08 * (k % 3)) * (1 - sp * .5));
      }
      c.globalAlpha = 1;
    }
    if (alpha <= 0 || s <= 0) return;
    c.save(); c.globalAlpha = alpha;
    c.translate(x + drift * up, y - size * lift - size * rise * up); c.rotate(tilt * (1 - up * .5)); c.scale(s, s);
    c.font = `${size}px ${font}`; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    c.shadowColor = 'rgba(120,20,0,0.35)'; c.shadowBlur = size * .25; c.shadowOffsetY = size * .08;
    c.strokeStyle = outline; c.lineWidth = size * .26; c.strokeText(word, 0, 0);
    c.shadowColor = 'transparent';
    c.strokeStyle = stroke; c.lineWidth = size * .12; c.strokeText(word, 0, 0);
    const g = c.createLinearGradient(0, -size * .45, 0, size * .45); g.addColorStop(0, fill[0]); g.addColorStop(1, fill[1]);
    c.fillStyle = g; c.fillText(word, 0, 0);
    c.restore();
  }
  return {
    draw(c, t, taps) { taps.forEach(([at, x, y], i) => { const a = t - at; if (a >= 0 && a < life) one(c, a, x, y, i); }); },
    life,
  };
}
