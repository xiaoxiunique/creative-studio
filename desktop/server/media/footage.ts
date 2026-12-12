import { statSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { sentences } from '../sentences';
import { database } from '../db';
import { listMaterials, materialPath } from '../materials';
import { home } from '../paths';
import type { FootageMatch, FootageResult, Material, Work } from '../types';

type Scan = { duration?: number; frames: { time: number; text: string; labels: string[] }[] };
type Input = { item: Material; fingerprint: string };
const pending = new Map<string, Promise<void>>();

function fingerprint(item: Material) {
  const s = statSync(materialPath(item), { bigint: true, throwIfNoEntry: false });
  return s?.isFile() ? ['vision2', item.kind, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':') : '';
}

async function recognize(batch: Input[]) {
  const { stdout } = await runCommand(['swift', join(import.meta.dir, 'readFrames.swift'),
    ...batch.flatMap(({ item }) => [item.kind, materialPath(item)])], home(), 140000);
  const results: (Scan | null)[] = JSON.parse(stdout);
  const db = database();
  const write = db.query('INSERT OR REPLACE INTO material_scans(material_id,fingerprint,data) VALUES (?,?,?)');
  db.transaction(() => {
    batch.forEach(({ item, fingerprint: key }, i) => {
      if (results[i] && key === fingerprint(item)) write.run(item.id, key, JSON.stringify(results[i]));
    });
  })();
}

// Coalesce simultaneous phone and desktop requests, including partially overlapping batches.
async function index(items: Material[]) {
  const read = database().query<{ data: string }, [string, string]>(
    'SELECT data FROM material_scans WHERE material_id=? AND fingerprint=?');
  const inputs = items.map(item => ({ item, fingerprint: fingerprint(item) }));
  const waiting = new Set<Promise<void>>();
  const fresh = inputs.filter(({ item, fingerprint: key }) => {
    if (!key || read.get(item.id, key)) return false;
    const active = pending.get(item.id);
    if (active) waiting.add(active);
    return !active;
  });
  if (fresh.length) {
    const task = recognize(fresh).finally(() => fresh.forEach(({ item }) => pending.delete(item.id)));
    fresh.forEach(({ item }) => pending.set(item.id, task));
    waiting.add(task);
  }
  await Promise.all(waiting);
  return inputs.flatMap(({ item, fingerprint: key }) => {
    if (!key || key !== fingerprint(item)) return [];
    const row = read.get(item.id, key);
    return row ? [{ item, scan: JSON.parse(row.data) as Scan }] : [];
  });
}

const noise = new Set('这个 那个 一个 这些 你们 他们 我们 可以 不能 如果 已经 什么 怎么 如何 然后 就是 还是 这样 一下 现在 这里 一直 里面 时候 开始 之后 之前 需要 今天 打开 点击 查看 知道 直接 通过 the and for this with from'.split(' '));

// Use adjacent Han characters so OCR word boundaries don't need to match the script's.
function terms(text: string) {
  const normalized = text.normalize('NFKC').toLowerCase().replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu, '');
  const set = new Set<string>();
  for (const [token] of normalized.matchAll(/\p{Script=Han}{2,}|[a-z][a-z0-9]{1,}/gu)) {
    if (/^[a-z]/.test(token)) set.add(token);
    else for (let i = 1; i < token.length; i++) set.add(token.slice(i - 1, i + 1));
  }
  return [...set].filter(t => !noise.has(t));
}

function snippet(line: string, term: string) {
  const start = Math.max(0, line.toLowerCase().indexOf(term) - 20);
  return (start ? '…' : '') + line.slice(start, start + 76) + (line.length > start + 76 ? '…' : '');
}

// Score a single visible line against a single sentence, never unrelated hits across a screen.
function matcher(text: string, search: boolean) {
  const lines = search ? [text] : sentences(text);
  const quotes = lines.map((line, i) => ({ line, sentence: search ? undefined : i, tokens: new Set(terms(line)) }));
  return (source: string) => {
    let best: { score: number; quote: string; evidence: string; sentence?: number } | undefined;
    for (const row of source.split(/[\n。！？]+/)) {
      const words = terms(row);
      if (!words.length) continue;
      for (const { line, sentence, tokens } of quotes) {
        const hits = words.filter(t => tokens.has(t));
        if (!hits.length || (search && hits.length < tokens.size)) continue;
        const score = hits.reduce((sum, term) => sum + Math.min(4, term.length - 1), 0);
        if ((!search && score < 2) || score <= (best?.score ?? 0)) continue;
        best = { score, sentence, quote: snippet(line, hits[0]), evidence: snippet(row.trim(), hits[0]) };
      }
    }
    return best;
  };
}

// Localize common Vision categories; match other identifiers in English as whole words.
const objects: Record<string, string> = {
  laptop: '笔记本电脑', computer: '电脑', computer_monitor: '显示器', computer_keyboard: '键盘',
  computer_mouse: '鼠标', screenshot: '截图', mobile_phone: '手机', camera: '相机', desk: '书桌',
  book: '书本', bookshelf: '书架', guitar: '吉他', piano: '钢琴', bicycle: '自行车', car: '汽车',
  kitchen: '厨房', balcony: '阳台', bedroom: '卧室', dining_room: '餐厅', living_room: '客厅',
  bathroom_room: '卫生间', apartment: '公寓', refrigerator: '冰箱', sofa: '沙发', window: '窗户',
  coffee: '咖啡', coffee_bean: '咖啡豆', hamburger: '汉堡', bread: '面包', pizza: '披萨', cake: '蛋糕',
  fruit: '水果', vegetable: '蔬菜', food: '食物', banana: '香蕉', apple: '苹果', strawberry: '草莓',
  flower: '鲜花', sunflower: '向日葵', plant: '植物', soccer: '足球', basketball: '篮球',
  beach: '海滩', mountain: '山峰', sunset_sunrise: '日落', dog: '小狗', cat: '小猫', sneaker: '运动鞋',
};

function matchObjects(labels: string[], lines: string[], search: boolean) {
  for (const label of labels) {
    const word = label.replaceAll('_', ' ');
    const english = new RegExp('\\b' + word + '\\b', 'i');
    const name = objects[label];
    const i = lines.findIndex(line => (name && line.includes(name)) || english.test(line));
    if (i === -1) continue;
    return { score: 2, quote: snippet(lines[i], name && lines[i].includes(name) ? name : word),
      sentence: search ? undefined : i, evidence: name || word, visual: true };
  }
}

export async function findFootage(work: Work, query = ''): Promise<FootageResult> {
  const items = work.projectId ? listMaterials(work.projectId) : [];
  const media = items.filter(m => m.file && ['screenshot', 'photo', 'video'].includes(m.kind)).slice(0, 24);
  const scans = await index(media);
  const text = query.trim() || work.script || work.title;
  const match = matcher(text, !!query.trim());
  const lines = query.trim() ? [text] : sentences(text);
  const picks: (FootageMatch & { score: number })[] = [];
  for (const { item, scan } of scans) {
    const best = scan.frames.flatMap(frame => {
      const hit = match(frame.text) ?? matchObjects(frame.labels, lines, !!query.trim());
      return hit ? [{ ...hit, time: Math.round(frame.time * 100) / 100 }] : [];
    }).sort((a, b) => b.score - a.score)[0];
    if (!best) continue;
    const duration = scan.duration ? Math.floor(scan.duration * 30) / 30 : 2;
    const start = Math.round(Math.max(0, Math.min(duration - 5, best.time - 2)) * 100) / 100;
    picks.push({ ...best, clip: { materialId: item.id, kind: item.kind === 'video' ? 'video' : 'image',
      start, end: Math.min(Math.floor(duration * 100) / 100, Math.round((start + 5) * 100) / 100) } });
  }
  const note = items.flatMap(m => {
    const hit = m.kind === 'note' && m.text && match(m.text.slice(0, 4000));
    return hit ? [{ materialId: m.id, ...hit }] : [];
  }).sort((a, b) => b.score - a.score)[0];
  return {
    matches: picks.sort((a, b) => b.score - a.score).map(({ score, ...match }) => match),
    note: note && { materialId: note.materialId, evidence: note.evidence },
    scanned: scans.length, skipped: media.length - scans.length,
  };
}
