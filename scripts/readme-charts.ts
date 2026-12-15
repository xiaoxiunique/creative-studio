#!/usr/bin/env bun
// bun scripts/readme-charts.ts 复现 README 的 2026 年快照。12 月 15 日的全天播放量尚未结算。
// 粉丝和抖音每日播放读薯薯的每日快照；视频号没有每日播放快照，逐条作品的播放从薯薯 MCP 的只读工具 channels_list_posts 取。
// 默认按平台和昵称查账号。账号改名或重名时可用 SHUSHU_CHANNELS_ID、SHUSHU_DOUYIN_ID 指定完整 ID。
import { Database } from 'bun:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const home = process.env.SHUSHU_HOME || join(homedir(), 'Library/Application Support/shushu-desktop');
const file = join(home, 'shushu.sqlite');
using db = new Database(`${pathToFileURL(file)}?mode=ro`, { readonly: true });
const accountName = process.env.README_ACCOUNT_NAME?.trim() || '全占说';
const channels = accountId('channels');
const douyin = accountId('douyin');
const automation = '11-07';

function accountId(platform: 'channels' | 'douyin') {
  const key = `SHUSHU_${platform.toUpperCase()}_ID`;
  const id = process.env[key]?.trim();
  if (id) return id;
  const rows = db.query<{ id: string }, [string, string]>(
    'SELECT id FROM account WHERE platform = ? AND nickname = ?',
  ).all(platform, accountName);
  if (rows.length !== 1) throw new Error(`${platform} 有 ${rows.length} 个「${accountName}」账号，请设置 ${key}`);
  return rows[0].id;
}

type Point = { day: string; value: number };
const query = db.query<Point, [string, string, string, string]>(`
  SELECT substr(day, 6) AS day, value FROM account_metric
  WHERE accountId = ? AND metric = ? AND account_metric.day BETWEEN ? AND ?
  ORDER BY account_metric.day
`);
const dayNumber = (day: string) => Date.parse(`2026-${day}`) / 86_400_000;

function read(account: string, metric: 'followers' | 'daily_views', start: string, end: string) {
  const rows = query.all(account, metric, `2026-${start}`, `2026-${end}`);
  // 粉丝折线从各账号的首笔快照起画。计算日均播放则需要整个区间的数据。
  const first = dayNumber(metric === 'followers' && rows.length ? rows[0].day : start);
  if (rows.length !== dayNumber(end) - first + 1 ||
      rows.some((p, i) => dayNumber(p.day) !== first + i || !Number.isSafeInteger(p.value) || p.value < 0)) {
    throw new Error(`${account} 的 ${metric} 在 ${start} 至 ${end} 数据缺失或异常`);
  }
  return rows;
}

const ink = '#34312D';
const green = '#3D7A5A';
const muted = '#68655F';
const left = 98;
const bottom = 360;
const round = (n: number) => Number(n.toFixed(3));
const count = (n: number) => Math.round(n).toLocaleString('en-US');
const date = (day: string) => day.split('-').map(Number).join(' 月 ') + ' 日';

function card(metric: string, start: string, end: string, description: string, plot: string) {
  const title = `${Bun.escapeHTML(accountName)} · ${metric}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="424" viewBox="0 0 1000 424"
     role="img" aria-labelledby="title desc" font-family="system-ui, -apple-system, 'PingFang SC', 'Microsoft YaHei', sans-serif" font-size="18" fill="${ink}">
  <title id="title">${title}</title>
  <desc id="desc">${description}</desc>
  <rect x="0.5" y="0.5" width="999" height="423" rx="16" fill="white" stroke="#DEDCD7"/>
  <text x="36" y="52" font-weight="700" font-size="26">${title}</text>
  <text x="964" y="51" fill="${muted}" text-anchor="end">2026 年 ${date(start)} – ${date(end)}</text>
${plot}
</svg>
`;
}

function axes(right: number, ticks: number[], y: (v: number) => number, days: string[], x: (day: string) => number) {
  const grid = ticks.map(v => `    <path d="M${left} ${y(v)}H${right}" stroke="${v ? '#E8E6E2' : '#BCB9B3'}"/>
    <text x="${left - 16}" y="${y(v) + 6}" text-anchor="end">${v >= 100_000 ? v / 10_000 + ' 万' : count(v)}</text>`);
  const labels = days.map(day => `    <text x="${x(day)}" y="396" text-anchor="middle">${day}</text>`);
  return `  <g fill="${muted}">
${[...grid, ...labels].join('\n')}
  </g>`;
}

function followersChart() {
  const start = '11-01';
  const end = '12-15';
  const wx = read(channels, 'followers', start, end);
  const dy = read(douyin, 'followers', start, end);
  const right = 846;
  const step = (right - left) / (dayNumber(end) - dayNumber(start));
  const x = (day: string) => round(left + (dayNumber(day) - dayNumber(start)) * step);
  const y = (v: number) => round(bottom - v / 15_000 * 265);
  const grid = axes(right, [0, 3000, 6000, 9000, 12000, 15000], y,
    [start, '11-08', '11-15', '11-22', '11-29', '12-06', end], x);

  function line(name: string, color: string, points: Point[]) {
    const first = points[0];
    const last = points.at(-1)!;
    const path = points.map(p => `${x(p.day)},${y(p.value)}`).join(' ');
    return `  <g fill="${color}">
    <polyline points="${path}" stroke="${color}" stroke-width="4" stroke-linejoin="round" fill="none"/>
    <circle cx="${x(first.day)}" cy="${y(first.value)}" r="5"/>
    <text x="${x(first.day)}" y="${y(first.value) - 14}" font-weight="600" text-anchor="middle">${count(first.value)}</text>
    <circle cx="${right}" cy="${y(last.value)}" r="6"/>
    <text x="${right + 18}" y="${y(last.value) - 5}" font-weight="600">${name}</text>
    <text x="${right + 18}" y="${y(last.value) + 24}" font-size="26" font-weight="700">${count(last.value)}</text>
  </g>`;
  }
  const change = (points: Point[]) =>
    `从 ${points[0].day} 的 ${count(points[0].value)} 人增至 ${count(points.at(-1)!.value)} 人`;
  return card('粉丝数（人）', start, end, `视频号${change(wx)}，抖音${change(dy)}。`,
    [grid, line('视频号', green, wx), line('抖音', ink, dy)].join('\n'));
}

function viewsChart() {
  const start = '09-30';
  const end = '12-14';
  const views = read(douyin, 'daily_views', start, end);
  const peak = views.reduce((a, b) => a.value > b.value ? a : b);
  const right = 950;
  const step = (right - left) / views.length;
  const x = (day: string) => round(left + (dayNumber(day) - dayNumber(start) + 0.5) * step);
  const y = (v: number) => round(bottom - v / 400_000 * 256);
  const grid = axes(right, [0, 100_000, 200_000, 300_000, 400_000], y,
    [start, '10-10', '10-20', '10-30', automation, '11-17', '11-27', '12-07', end], x);

  const split = views.findIndex(p => p.day === automation);
  const boundary = left + step * split;
  const average = (rows: Point[]) => count(rows.reduce((sum, p) => sum + p.value, 0) / rows.length);
  const before = average(views.slice(0, split));
  const after = average(views.slice(split));
  const bars = views.map(({ day, value }) =>
    `  <rect x="${round(x(day) - 4)}" y="${y(value)}" width="8" height="${round(bottom - y(value))}" fill="${day < automation ? muted : ink}"/>`);
  return card('抖音每日播放量（次）', start, end,
    `${automation} 开始自动化运营，之前 ${split} 天日均 ${before} 次，之后 ${views.length - split} 天日均 ${after} 次。`,
    `${grid}
${bars.join('\n')}
  <path d="M${boundary} 98V${bottom}" stroke="${green}" stroke-width="2" stroke-dasharray="5 5"/>
  <text x="${boundary}" y="89" text-anchor="middle" fill="${green}" font-weight="600">${automation} 开始自动化运营</text>
  <text x="${x(peak.day) - 14}" y="${y(peak.value) + 7}" text-anchor="end">${peak.day} · ${count(peak.value)} 次</text>
  <g text-anchor="middle" font-size="21" font-weight="600">
    <text x="${(left + boundary) / 2}" y="208" fill="${muted}">日均 ${before} 次</text>
    <text x="${(boundary + right) / 2}" y="208">日均 ${after} 次</text>
  </g>`);
}

type Post = { publishedAt: string | null; metrics: { views?: number | null } };
async function channelsPosts(): Promise<Post[]> {
  const token = process.env.SHUSHU_TOKEN ?? (await Bun.file(join(homedir(), '.config/amux/config.toml'))
    .text().catch(() => '')).match(/shushu[\s\S]*?token\s*=\s*"([^"]+)"/)?.[1];
  const posts: Post[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 40; page++) {
    const res = await fetch('http://127.0.0.1:8792/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'channels_list_posts', arguments: cursor ? { accountId: channels, cursor } : { accountId: channels } } }),
    });
    const reply = await res.json() as { result?: { isError?: boolean; content?: { text: string }[] } };
    const text = reply.result?.content?.[0]?.text;
    if (!text || reply.result?.isError) throw new Error(`读视频号作品失败：${text ?? res.status}`);
    const body = JSON.parse(text) as { posts: Post[]; nextCursor?: string };
    posts.push(...body.posts);
    if (!body.nextCursor || body.posts.length === 0) break;
    cursor = body.nextCursor;
  }
  return posts;
}

// 按北京时间的发布周（周一起）汇总当周发布作品至今的累计播放
function channelsChart(posts: Post[]) {
  const start = '10-26';
  const end = '12-13';
  const weeks: { day: string; views: number; posts: number }[] = [];
  for (let d = dayNumber(start); d <= dayNumber(end); d += 7) {
    weeks.push({ day: new Date(d * 86_400_000).toISOString().slice(5, 10), views: 0, posts: 0 });
  }
  for (const p of posts) {
    if (!p.publishedAt) continue;
    const local = new Date(Date.parse(p.publishedAt) + 8 * 3_600_000).toISOString().slice(5, 10);
    if (!local.startsWith('1') || dayNumber(local) < dayNumber(start) || dayNumber(local) > dayNumber(end)) continue;
    const week = weeks[Math.floor((dayNumber(local) - dayNumber(start)) / 7)];
    week.views += p.metrics.views ?? 0;
    week.posts += 1;
  }
  const right = 950;
  const slot = (right - left) / weeks.length;
  const x = (i: number) => round(left + slot * (i + 0.5));
  const y = (v: number) => round(bottom - v / 1_000_000 * 256);
  const ticks = [0, 250_000, 500_000, 750_000, 1_000_000];
  const grid = ticks.map(v => `    <path d="M${left} ${y(v)}H${right}" stroke="${v ? '#E8E6E2' : '#BCB9B3'}"/>
    <text x="${left - 16}" y="${y(v) + 6}" text-anchor="end">${v ? v / 10_000 + ' 万' : 0}</text>`);
  const label = (day: string) => day.split('-').map(Number).join('/');
  const bars = weeks.map((w, i) => `  <rect x="${round(x(i) - slot * 0.32)}" y="${y(w.views)}" width="${round(slot * 0.64)}" height="${round(bottom - y(w.views))}" rx="4" fill="${i === weeks.length - 1 ? muted : green}"/>
  <text x="${x(i)}" y="${y(w.views) - 30}" text-anchor="middle" font-weight="700">${(w.views / 10_000).toFixed(1)} 万</text>
  <text x="${x(i)}" y="${y(w.views) - 8}" text-anchor="middle" fill="${muted}" font-size="15">${w.posts} 条</text>
  <text x="${x(i)}" y="396" text-anchor="middle" fill="${muted}">${label(w.day)} 周</text>`);
  const total = weeks.reduce((sum, w) => sum + w.views, 0);
  return card('视频号每周发布作品的播放（次）', start, end,
    `按发布周汇总，${weeks.length} 周共 ${count(total)} 次播放；最近一周的作品还在继续涨。`,
    `  <g fill="${muted}">
${grid.join('\n')}
  </g>
${bars.join('\n')}
  <text x="964" y="80" text-anchor="end" fill="${muted}" font-size="15">按发布周汇总，播放累计到采集当天；最近一周还在涨</text>`);
}

const followers = followersChart();
const channelsViews = channelsChart(await channelsPosts());
const views = viewsChart();
const output = join(import.meta.dir, '../assets/readme');
mkdirSync(output, { recursive: true });
await Bun.write(join(output, 'growth-followers.svg'), followers);
await Bun.write(join(output, 'growth-views.svg'), views);
await Bun.write(join(output, 'growth-channels.svg'), channelsViews);
