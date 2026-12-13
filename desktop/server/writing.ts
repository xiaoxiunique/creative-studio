import { coverSize } from './coverSize';
import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractJson } from './agents/json';
import { getAgent } from './agents/registry';
import type { AgentAdapter } from './agents/types';
import { emit } from './events';
import { newId } from './ids';
import { listMaterials, materialPath } from './materials';
import { coverPath, extractCover } from './media/cover';
import { segmentOffsets } from './media/edit';
import { transcribe } from './media/transcribe';
import { workDir } from './paths';
import { loadWork } from './production/produce';
import { publishPrompt, topicsPrompt } from './production/prompts';
import { creativeSpace } from './freeplay';
import { stores, transaction } from './store';
import type { Project, Topic } from './types';

function project(id: string): Project {
  const p = creativeSpace(id);
  if (!p) throw new Error(`未找到项目 ${id}`);
  return p;
}
const agentFor = (p: Project, agent?: AgentAdapter) => agent ?? getAgent(p.settings.production);

export async function generateTopics(projectId: string, agent?: AgentAdapter): Promise<Topic[]> {
  const p = project(projectId);
  const mats = listMaterials(projectId).slice(0, 30);
  if (!mats.length) throw new Error('这个项目还没有素材，先收几条再出选题');
  const ids = new Set(mats.map((m) => m.id));
  const raw = extractJson<{ topics?: { title?: string; why?: string; materialIds?: string[] }[] }>(
    await agentFor(p, agent).ask(topicsPrompt(p, mats), { model: p.settings.production.model }));
  const topics = transaction(() => (raw.topics ?? [])
    .filter((t) => t.title && (t.materialIds ?? []).length && t.materialIds!.every((id) => ids.has(id)))
    .slice(0, 3)
    .map((t) => stores.topics.put({
      id: newId('top'), projectId, title: t.title!.trim(), why: (t.why ?? '').trim(), materialIds: t.materialIds!,
      status: 'new', createdAt: new Date().toISOString(),
    })));
  topics.forEach((t) => emit({ type: 'topic', id: t.id }));
  return topics;
}

export interface PublishPackage { title: string; body: string; tags: string[]; cover: string }

export async function generatePublish(workId: string,
  deps: { agent?: AgentAdapter; cover?: typeof extractCover } = {}): Promise<PublishPackage> {
  const { work, project: p } = loadWork(workId);
  const v = work.versions.find((x) => x.n === work.currentVersion);
  if (!v?.video) throw new Error('还没有可以发布的成片');
  const { destination } = p.settings;
  const raw = v.publish ?? extractJson<{ title?: string; body?: string; tags?: string[] }>(
    await agentFor(p, deps.agent).ask(publishPrompt({ title: work.title, turns: stores.works.conversation(workId).filter(t => t.versionN === v.n) }, v.edit.segments.map((s) => s.caption), destination), { model: p.settings.production.model }));
  const first = v.edit.segments[0];
  const cover = coverPath(workId, v.n);
  if (!existsSync(cover)) await (deps.cover ?? extractCover)(v.video, segmentOffsets(v.edit)[0] + (first.src.end - first.src.start) / 2, cover, coverSize(v, destination));
  const pkg: PublishPackage = {
    title: [...(raw.title ?? work.title).trim()].slice(0, 20).join(''),
    body: [...(raw.body ?? '').trim()].slice(0, 1000).join(''),
    tags: (raw.tags ?? []).map((t) => t.replace(/^#+/, '').trim()).filter(Boolean).slice(0, 8),
    cover,
  };
  if (creativeSpace(p.id)?.settings.destination !== destination)
    throw new Error('发布平台已变化，请重新准备发布包');
  const path = join(workDir(workId), 'publish.json');
  writeFileSync(path + '.tmp', JSON.stringify({ ...pkg, versionN: v.n, destination }, null, 1));
  renameSync(path + '.tmp', path);
  stores.works.update(workId, w => ({ ...w, preparedVersion: v.n }));
  emit({ type: 'work', id: workId });
  return pkg;
}

export async function transcribeVoice(materialId: string, fn: typeof transcribe = transcribe): Promise<void> {
  const m = stores.materials.get(materialId);
  if (!m || m.kind !== 'voice' || !m.file || m.text) return;
  const words = await fn(materialPath(m));
  stores.materials.update(materialId, (x) => ({ ...x, text: x.text || words.map((w) => w.text).join('') }));
  emit({ type: 'material', id: materialId });
}
