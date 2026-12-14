import { createHash } from 'node:crypto';
import { extractJson } from './agents/json';
import { getAgent } from './agents/registry';
import type { AgentAdapter } from './agents/types';
import { database } from './db';
import { emit } from './events';
import { creativeSpace } from './freeplay';
import { listMaterials } from './materials';
import { cachedScan } from './media/footage';
import { HttpError } from './http/router';
import type { Material, MaterialCategoryGroup, MaterialDayGroup, MaterialGroupsResult, MaterialScan } from './types';

interface MaterialFeature {
  material: Material;
  day: string;
  labels: string[];
  ocr: string;
  text: string;
  scan?: MaterialScan;
}

const RULE_PATTERNS: [RegExp, string][] = [
  [/\b(person|people|portrait|face|human|selfie|crowd|child|adult|man|woman|girl|boy)\b/i, '人物'],
  [/\b(landscape|mountain|sky|sea|ocean|beach|nature|sunset|sunrise|forest|tree|flower|cloud|river|lake|park|outdoor|snow|grass|hill)\b/i, '风景'],
  [/\b(food|drink|coffee|meal|dish|restaurant|cake|fruit|dessert|tea|beverage|cuisine|bread|noodle|soup)\b/i, '美食'],
  [/\b(animal|pet|cat|dog|bird|wildlife|horse|fish)\b/i, '宠物与动物'],
  [/\b(document|screenshot|screen|monitor|laptop|computer|text|handwriting|receipt|book|notebook|whiteboard|display|phone)\b/i, '截图与文档'],
  [/\b(building|architecture|city|street|bridge|urban|skyline|road|house|interior|room|office|furniture)\b/i, '场景与建筑'],
  [/\b(car|vehicle|train|airplane|bicycle|bus|ship|traffic|subway)\b/i, '出行'],
];

const inFlight = new Map<string, Promise<MaterialGroupsResult>>();

export function normalizeTzOffset(raw?: number | string | null): number {
  if (raw === undefined || raw === null || raw === '') return -new Date().getTimezoneOffset();
  const n = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(n)) return -new Date().getTimezoneOffset();
  return Math.max(-840, Math.min(840, Math.trunc(n)));
}

export function dayKey(material: Pick<Material, 'capturedAt' | 'createdAt'>, tzOffsetMinutes: number): string {
  for (const raw of [material.capturedAt, material.createdAt]) {
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) {
      return new Date(ms + tzOffsetMinutes * 60_000).toISOString().slice(0, 10);
    }
  }
  return '未知日期';
}

function extractFeatures(items: Material[], tzOffset: number): MaterialFeature[] {
  return items.map((material) => {
    const scan = cachedScan(material);
    const labels = [...new Set((scan?.frames ?? []).flatMap((f) => f.labels ?? []).map((s) => s.trim()).filter(Boolean))].slice(0, 12);
    const ocr = [...new Set((scan?.frames ?? []).map((f) => (f.text ?? '').trim()).filter(Boolean))].join(' / ').slice(0, 240);
    const text = material.understanding ?? (material.text ?? '').trim().slice(0, 240);
    return { material, day: dayKey(material, tzOffset), labels, ocr, text, scan };
  });
}

export function inferRuleCategory(feature: Pick<MaterialFeature, 'material' | 'labels' | 'ocr'>): string {
  const { material, labels, ocr } = feature;
  if (material.kind === 'voice') return '语音';
  if (material.kind === 'screenshot') return '截图';
  if (material.kind === 'note') return '随记';
  if (material.kind === 'link') return '链接';
  const joined = labels.join(' ');
  for (const [pattern, name] of RULE_PATTERNS) {
    if (pattern.test(joined)) return name;
  }
  if (ocr.length >= 12) return '截图与文档';
  return material.kind === 'video' ? '视频' : '照片';
}

function scopeKey(projectId: string | undefined, tzOffset: number): string {
  return `${projectId || '__all__'}:${tzOffset}`;
}

function computeSignature(features: MaterialFeature[]): string {
  const payload = [...features]
    .sort((a, b) => a.material.id.localeCompare(b.material.id))
    .map((f) => [f.material.id, f.day, f.material.kind, f.text, f.labels.join(','), f.ocr]);
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function groupByDay(features: MaterialFeature[]): Map<string, MaterialFeature[]> {
  const map = new Map<string, MaterialFeature[]>();
  for (const f of features) {
    const list = map.get(f.day) ?? [];
    list.push(f);
    map.set(f.day, list);
  }
  return map;
}

function sortedDays(keys: Iterable<string>): string[] {
  return [...keys].sort((a, b) => {
    if (a === '未知日期') return 1;
    if (b === '未知日期') return -1;
    return b.localeCompare(a);
  });
}

function buildRuleCategories(dayFeatures: MaterialFeature[]): MaterialCategoryGroup[] {
  const buckets = new Map<string, string[]>();
  for (const f of dayFeatures) {
    const name = inferRuleCategory(f);
    const ids = buckets.get(name) ?? [];
    ids.push(f.material.id);
    buckets.set(name, ids);
  }
  return [...buckets.entries()].map(([name, materialIds]) => ({ name, source: 'rule', materialIds }));
}

function readCache(scope: string): { signature: string; days: MaterialDayGroup[] } | undefined {
  const row = database().query<{ signature: string; data: string }, [string]>(
    'SELECT signature, data FROM material_groups WHERE scope = ?'
  ).get(scope);
  if (!row) return undefined;
  try {
    const days = JSON.parse(row.data) as MaterialDayGroup[];
    return Array.isArray(days) ? { signature: row.signature, days } : undefined;
  } catch {
    return undefined;
  }
}

function writeCache(scope: string, signature: string, days: MaterialDayGroup[]): void {
  database().query(
    'INSERT OR REPLACE INTO material_groups(scope, signature, data, updated_at) VALUES (?, ?, ?, ?)'
  ).run(scope, signature, JSON.stringify(days), new Date().toISOString());
}

function mergeWithPreviousCache(
  byDay: Map<string, MaterialFeature[]>,
  cachedDays: MaterialDayGroup[] | undefined,
): MaterialDayGroup[] {
  const prevByDay = new Map<string, Map<string, string>>();
  for (const day of cachedDays ?? []) {
    const assigned = new Map<string, string>();
    for (const cat of day.categories) {
      if (cat.source !== 'ai') continue;
      for (const id of cat.materialIds) assigned.set(id, cat.name);
    }
    prevByDay.set(day.date, assigned);
  }

  return sortedDays(byDay.keys()).map((date) => {
    const features = byDay.get(date)!;
    const prev = prevByDay.get(date);
    const aiBuckets = new Map<string, string[]>();
    const remaining: MaterialFeature[] = [];
    for (const f of features) {
      const prevName = prev?.get(f.material.id);
      if (prevName) {
        const ids = aiBuckets.get(prevName) ?? [];
        ids.push(f.material.id);
        aiBuckets.set(prevName, ids);
      } else {
        remaining.push(f);
      }
    }
    const categories: MaterialCategoryGroup[] = [...aiBuckets.entries()].map(([name, materialIds]) => ({
      name, source: 'ai', materialIds,
    }));
    for (const cat of buildRuleCategories(remaining)) {
      const existing = categories.find((c) => c.name === cat.name);
      if (existing) existing.materialIds.push(...cat.materialIds);
      else categories.push(cat);
    }
    return { date, categories };
  });
}

export function getMaterialGroups(opts: { projectId?: string; tzOffset?: number | string | null } = {}): MaterialGroupsResult {
  const tzOffset = normalizeTzOffset(opts.tzOffset);
  const items = listMaterials(opts.projectId);
  if (!items.length) return { days: [], needsOrganize: false };
  const features = extractFeatures(items, tzOffset);
  const scope = scopeKey(opts.projectId, tzOffset);
  const signature = computeSignature(features);
  const cached = readCache(scope);
  if (cached && cached.signature === signature) {
    return { days: cached.days, needsOrganize: false };
  }
  const byDay = groupByDay(features);
  return { days: mergeWithPreviousCache(byDay, cached?.days), needsOrganize: true };
}

function buildOrganizePrompt(byDay: Map<string, MaterialFeature[]>): string {
  const lines: string[] = [
    '你是创作者的素材整理助手。请根据每条素材的理解、类型、Vision 图像识别标签、画面 OCR 文字和语音转写/随记内容，把同一天内的素材按内容归类，并为每个类目起一个简短自然的中文组名（2-6字，例如：人物、风景、产品截图、语音备忘、咖啡探店、街景随拍）。',
    '规则：',
    '1. 严格按给定的日期分组，不要跨天移动素材。',
    '2. 同一天内，语义相近的素材归入同一组；每条素材只出现一次，不能遗漏也不能捏造不存在的 id。',
    '3. 只返回 JSON，不要解释文字，格式如下：',
    '{"days":[{"date":"YYYY-MM-DD","categories":[{"name":"组名","materialIds":["mat_xxx"]}]}]}',
    '',
    '待整理素材：',
  ];
  for (const date of sortedDays(byDay.keys())) {
    lines.push(`## ${date}`);
    for (const f of byDay.get(date)!) {
      const details: string[] = [`id=${f.material.id}`, `type=${f.material.kind}`];
      if (f.material.filename) details.push(`file=${f.material.filename}`);
      if (!f.material.understanding && f.labels.length) details.push(`vision=[${f.labels.join(', ')}]`);
      if (!f.material.understanding && f.ocr) details.push(`ocr=${JSON.stringify(f.ocr)}`);
      if (f.material.understanding) details.push(`理解=${JSON.stringify(f.material.understanding)}`);
      else if (f.text) details.push(`${f.material.kind === 'voice' ? 'transcript' : 'text'}=${JSON.stringify(f.text)}`);
      lines.push(`- ${details.join(' | ')}`);
    }
  }
  return lines.join('\n');
}

function normalizeAiGroups(
  byDay: Map<string, MaterialFeature[]>,
  raw: { days?: { date?: string; categories?: { name?: string; materialIds?: string[] }[] }[] },
): MaterialDayGroup[] {
  const rawByDate = new Map<string, { name?: string; materialIds?: string[] }[]>();
  for (const d of raw.days ?? []) {
    if (typeof d?.date === 'string' && Array.isArray(d.categories)) {
      rawByDate.set(d.date, d.categories);
    }
  }

  return sortedDays(byDay.keys()).map((date) => {
    const features = byDay.get(date)!;
    const validIds = new Set(features.map((f) => f.material.id));
    const used = new Set<string>();
    const aiBuckets = new Map<string, string[]>();

    for (const cat of rawByDate.get(date) ?? []) {
      const name = typeof cat?.name === 'string' ? [...cat.name.trim()].slice(0, 12).join('') : '';
      if (!name || !Array.isArray(cat.materialIds)) continue;
      for (const id of cat.materialIds) {
        if (typeof id !== 'string' || !validIds.has(id) || used.has(id)) continue;
        used.add(id);
        const list = aiBuckets.get(name) ?? [];
        list.push(id);
        aiBuckets.set(name, list);
      }
    }

    const categories: MaterialCategoryGroup[] = [...aiBuckets.entries()].map(([name, materialIds]) => ({
      name, source: 'ai', materialIds,
    }));
    const missing = features.filter((f) => !used.has(f.material.id));
    for (const fallback of buildRuleCategories(missing)) {
      const existing = categories.find((c) => c.name === fallback.name);
      if (existing) existing.materialIds.push(...fallback.materialIds);
      else categories.push(fallback);
    }
    return { date, categories };
  });
}

export async function organizeMaterialGroups(opts: {
  projectId?: string;
  tzOffset?: number | string | null;
  force?: boolean;
  agent?: AgentAdapter;
  signal?: AbortSignal;
} = {}): Promise<MaterialGroupsResult> {
  const project = typeof opts.projectId === 'string' && opts.projectId.trim() && creativeSpace(opts.projectId);
  if (!project) throw new HttpError(400, '请选择有效的素材项目');
  const tzOffset = normalizeTzOffset(opts.tzOffset);
  const items = listMaterials(opts.projectId);
  if (!items.length) return { days: [], needsOrganize: false };

  const features = extractFeatures(items, tzOffset);
  const scope = scopeKey(opts.projectId, tzOffset);
  const signature = computeSignature(features);
  if (!opts.force) {
    const cached = readCache(scope);
    if (cached && cached.signature === signature) {
      return { days: cached.days, needsOrganize: false };
    }
  }

  const running = inFlight.get(scope);
  if (running && !opts.agent) return running;

  const task = (async (): Promise<MaterialGroupsResult> => {
    const byDay = groupByDay(features);
    const choice = project.settings.production;
    const adapter = opts.agent ?? getAgent(choice);
    const reply = await adapter.ask(buildOrganizePrompt(byDay), { model: choice.model, signal: opts.signal });
    opts.signal?.throwIfAborted();
    const parsed = extractJson<{ days?: { date?: string; categories?: { name?: string; materialIds?: string[] }[] }[] }>(reply);
    const days = normalizeAiGroups(byDay, parsed);
    if (!creativeSpace(project.id)) throw new HttpError(409, '项目已删除');
    writeCache(scope, signature, days);
    emit({ type: 'material', id: 'groups' });
    return { days, needsOrganize: false };
  })();

  if (!opts.agent) {
    inFlight.set(scope, task);
    task.finally(() => { if (inFlight.get(scope) === task) inFlight.delete(scope); }).catch(() => {});
  }
  return task;
}
