// 把真实国界裁成项目用的地图数据（shared/ 下的一个 .mjs，default export = { key: [环, …] }，环是 [lon, lat, lon, lat, …]）。
//
// 今天的国界（data/world.geojson，Natural Earth 中国视角版，key = 小写 ISO 两字码：cn / jp / us …）：
//   bun kits/world-map/cut.mjs world --bbox 70,15,150,55 --out projects/demo/<名>/shared/geo.mjs
//   --keys cn,jp,kr,kp,ru,mn   只单独保留这些国家，其余并成 --rest（默认 x，画成暗色的「其他陆地」）
//   --disputes b89,c02,c03     顺带导出这些争议地区（data/disputes.geojson，--list 能看到框里有哪些；all = 框里全部），
//                              生成文件里多一个 DISPUTES，交给 createMap({ disputes })。和中国有关的争议不收（底图按中国视角画）。
// 历史疆域（historical-basemaps 的 world_<年份>.geojson，GPL-3.0，首次运行下载到 ~/.cache/world-map/）：
//   bun kits/world-map/cut.mjs 1914 --bbox -14,28,52,70 --list            先列出框里有哪些名字
//   bun kits/world-map/cut.mjs 1914 --bbox -14,28,52,70 --keys "uk=United Kingdom,fr=France,de=Germany" \
//     --assign "9.1,42.1=fr,9,40=it" --out projects/demo/<名>/shared/europe-1914.mjs
//   --assign lon,lat=key：没名字的岛（科西嘉、撒丁…）按框里一点归给某国
// 历史疆域里中国的各块自动并成一块（并进 --keys 里给 China / Manchu Empire / Chinese Warlords 起的 key，没给就并进 --rest）：
//   西藏、新疆、满洲一直并；台湾除 1895–1945 年都并；香港 1997 年起、澳门 1999 年起并。这几个名字不能单独写进 --keys。
// 其他参数：--tol 简化容差（度，默认 0.02）；--digits 坐标小数位（默认 2）。
// 生成的文件头写明出处和许可；GPL 数据只放在用它的项目里，不放进 kit。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2), src = args[0];
const opt = (k, d) => { const i = args.indexOf('--' + k); return i < 0 ? d : args[i + 1]; };
if (!src || !opt('bbox')) { console.error('用法见文件头：bun kits/world-map/cut.mjs world|<年份> --bbox lon0,lat0,lon1,lat1 [--list] [--keys …] [--out …]'); process.exit(1); }
const [X0, Y0, X1, Y1] = opt('bbox').split(',').map(Number), TOL = +opt('tol', .02), DIG = +opt('digits', 2), REST = opt('rest', 'x');

async function load() {
  if (src === 'world') return { gj: JSON.parse(readFileSync(new URL('./data/world.geojson', import.meta.url), 'utf8')), world: true };
  const dir = join(homedir(), '.cache', 'world-map'), file = join(dir, `world_${src}.geojson`);
  if (!existsSync(file)) {
    const url = `https://raw.githubusercontent.com/aourednik/historical-basemaps/master/geojson/world_${src}.geojson`;
    const r = await fetch(url); if (!r.ok) throw new Error(`下载失败 ${r.status}：${url}`);
    mkdirSync(dir, { recursive: true }); writeFileSync(file, await r.text());
  }
  return { gj: JSON.parse(readFileSync(file, 'utf8')), world: false };
}

// Sutherland–Hodgman：把一个环裁进框里
function clip(ring) {
  const edges = [[p => p[0] >= X0, (a, b) => at(a, b, 0, X0)], [p => p[0] <= X1, (a, b) => at(a, b, 0, X1)], [p => p[1] >= Y0, (a, b) => at(a, b, 1, Y0)], [p => p[1] <= Y1, (a, b) => at(a, b, 1, Y1)]];
  let out = ring;
  for (const [inside, cross] of edges) {
    const inp = out; out = [];
    inp.forEach((p, i) => { const q = inp[(i + inp.length - 1) % inp.length]; if (inside(p)) { if (!inside(q)) out.push(cross(q, p)); out.push(p); } else if (inside(q)) out.push(cross(q, p)); });
    if (!out.length) break;
  }
  return out;
}
const at = (a, b, ax, v) => { const t = (v - a[ax]) / (b[ax] - a[ax]); return ax ? [a[0] + (b[0] - a[0]) * t, v] : [v, a[1] + (b[1] - a[1]) * t]; };
function simplify(pts) {
  if (pts.length < 4) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(), [x0, y0] = pts[a], [x1, y1] = pts[b], dx = x1 - x0, dy = y1 - y0, L = Math.hypot(dx, dy);
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) { const [x, y] = pts[i]; const d = L ? Math.abs(dy * (x - x0) - dx * (y - y0)) / L : Math.hypot(x - x0, y - y0); if (d > best) { best = d; bi = i; } }
    if (best > TOL) { keep[bi] = 1; st.push([a, bi], [bi, b]); }
  }
  return pts.filter((_, i) => keep[i]);
}
const area = r => Math.abs(r.reduce((s, p, i) => { const q = r[(i + r.length - 1) % r.length]; return s + q[0] * p[1] - p[0] * q[1]; }, 0)) / 2;
const inRing = ([x, y], r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
// 中国立场：历史数据里分开画的中国各块并成一块
const YEAR = /^\d+$/.test(src) ? +src : null;
const CHINA_MAIN = ['China', 'Manchu Empire', 'Chinese Warlords', 'Chinese warlords', 'Qing Empire', 'Ming Empire'];
const CHINA_PARTS = { Tibet: () => true, Xinjiang: () => true, Manchuria: () => true, Taiwan: y => y < 1895 || y >= 1945, 'Hong Kong': y => y >= 1997, Macau: y => y >= 1999, Macao: y => y >= 1999 };
const chinaPart = n => YEAR != null && CHINA_PARTS[n]?.(YEAR);
const outers = g => g.type === 'Polygon' ? [g.coordinates[0]] : g.type === 'MultiPolygon' ? g.coordinates.map(p => p[0]) : [];

const { gj, world } = await load();
const nameOf = f => world ? f.properties.key : f.properties.NAME;
const feats = gj.features.map(f => ({ f, rings: outers(f.geometry).map(clip).filter(r => r.length >= 3 && area(r) > 1e-4) })).filter(x => x.rings.length);

function disputesIn() {
  const gj2 = JSON.parse(readFileSync(new URL('./data/disputes.geojson', import.meta.url), 'utf8'));
  return gj2.features.map(f => ({ f, rings: outers(f.geometry).map(clip).filter(r => r.length >= 3 && area(r) > 1e-6) })).filter(x => x.rings.length);
}
if (args.includes('--list')) {
  for (const { f, rings } of feats.sort((a, b) => String(nameOf(a.f)).localeCompare(String(nameOf(b.f)))))
    console.log(world ? `${f.properties.key}\t${f.properties.zh}\t${f.properties.name}` : `${f.properties.NAME ?? '（无名）'}\t${rings.length} 块${chinaPart(f.properties.NAME) ? '\t（并进中国）' : ''}`);
  if (world) for (const d of disputesIn()) console.log(`争议 ${d.f.properties.key}\t${d.f.properties.zh}\t${d.f.properties.note}`);
  process.exit(0);
}

// 名字 → key
const keyArg = opt('keys');
let pick;
if (world) { const only = keyArg ? new Set(keyArg.split(',')) : null; pick = f => !only || only.has(f.properties.key) ? f.properties.key : REST; }
else {
  if (!keyArg) { console.error('历史疆域要用 --keys "key=名字,…" 指定保留哪些国家（先 --list 看名字）'); process.exit(1); }
  const byName = Object.fromEntries(keyArg.split(',').map(s => s.split('=').map(x => x.trim())).map(([k, n]) => [n, k]));
  const miss = Object.keys(byName).filter(n => !feats.some(x => x.f.properties.NAME === n));
  if (miss.length) { console.error('框里没有这些名字：', miss.join(' / ')); process.exit(1); }
  const split = Object.keys(byName).filter(chinaPart);
  if (split.length) { console.error(`${split.join(' / ')} 在 ${src} 年按中国的一部分画，不能单独给 key（会自动并进中国）`); process.exit(1); }
  const china = CHINA_MAIN.map(n => byName[n]).find(Boolean) ?? REST;
  pick = f => byName[f.properties.NAME] ?? (CHINA_MAIN.includes(f.properties.NAME) || chinaPart(f.properties.NAME) ? china : REST);
}
const assign = (opt('assign') ?? '').split(',').reduce((acc, s, i, a) => i % 2 ? acc : (s && acc.push([[+s, +a[i + 1].split('=')[0]], a[i + 1].split('=')[1]]), acc), []);

const out = {}, r2 = v => +v.toFixed(DIG);
for (const { f, rings } of feats) for (const ring of rings) {
  let k = pick(f);
  if (!world && f.properties.NAME == null) k = assign.find(([p]) => inRing(p, ring))?.[1] ?? REST;
  const flat = simplify(ring).map(([x, y]) => [r2(x), r2(y)]).filter((p, i, a) => !i || p[0] !== a[i - 1][0] || p[1] !== a[i - 1][1]).flat();
  if (flat.length >= 8) (out[k] ??= []).push(flat);
}
const used = Object.keys(out).filter(k => k !== REST);
const want = opt('disputes');
let disputes = '';
if (want) {
  if (!world) { console.error('--disputes 只能和 world 一起用'); process.exit(1); }
  const all = disputesIn(), ks = want === 'all' ? all.map(d => d.f.properties.key) : want.split(',');
  const miss = ks.filter(k => !all.some(d => d.f.properties.key === k));
  if (miss.length) { console.error('框里没有这些争议地区：', miss.join(' / '), '（--list 看有哪些）'); process.exit(1); }
  const r3 = v => +v.toFixed(Math.max(DIG, 3));
  disputes = `export const DISPUTES = ${JSON.stringify(Object.fromEntries(all.filter(d => ks.includes(d.f.properties.key)).map(({ f, rings }) => [f.properties.key, {
    zh: f.properties.zh, note: f.properties.note, label: f.properties.label, rings: rings.map(r => r.map(([x, y]) => [r3(x), r3(y)]).flat()) }])))};\n`;
}
const head = world
  ? `// 今天的国界（Natural Earth 1:10m admin-0 中国视角版，Public domain）。由 kits/world-map/cut.mjs 生成：\n//   bun kits/world-map/cut.mjs ${args.filter(a => a !== '--out' && a !== opt('out')).join(' ')}\n${want ? '// 争议地区：Natural Earth 1:10m admin-0 disputed areas（Public domain）。\n' : ''}// key = 小写 ISO 两字码，${REST} = 其他陆地。每个环是 [lon, lat, lon, lat, …]。\n`
  : `// ${src} 年疆域（示意）。数据：historical-basemaps（André Ourednik，github.com/aourednik/historical-basemaps）world_${src}.geojson，GPL-3.0。\n// 由 kits/world-map/cut.mjs 生成：bun kits/world-map/cut.mjs ${args.filter(a => a !== '--out' && a !== opt('out')).map(a => /[ ,=]/.test(a) ? JSON.stringify(a) : a).join(' ')}\n// ${REST} = 其他陆地。每个环是 [lon, lat, lon, lat, …]。\n`;
const meta = world ? `export const META = ${JSON.stringify(Object.fromEntries(gj.features.filter(f => used.includes(f.properties.key)).map(f => [f.properties.key, [f.properties.zh, f.properties.label]])))};\n` : '';
const body = `${head}${meta}${disputes}export default ${JSON.stringify(out)};\n`;
const dest = opt('out');
if (!dest) { console.log(`${used.length} 个国家 + ${REST}，${(body.length / 1024).toFixed(0)} KB（加 --out 写文件）：${used.join(' ')}`); process.exit(0); }
writeFileSync(dest, body);
console.log(`→ ${dest}：${used.length} 个国家 + ${REST}，${(body.length / 1024).toFixed(0)} KB`);
