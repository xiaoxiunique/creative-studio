import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractJson } from './agents/json';
import { getAgent } from './agents/registry';
import type { AgentAdapter } from './agents/types';
import { emit } from './events';
import { newId } from './ids';
import { listMaterials, materialPath } from './materials';
import { extractCover } from './media/cover';
import { segmentOffsets } from './media/edit';
import { transcribe } from './media/transcribe';
import { workDir } from './paths';
import { loadWork } from './production/produce';
import { publishPrompt, scriptPrompt, topicsPrompt } from './production/prompts';
import { stores } from './store';
import type { Project, Topic, Work } from './types';

function project(id: string): Project {
  const p = stores.projects.get(id);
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
  const topics = (raw.topics ?? [])
    .filter((t) => t.title && (t.materialIds ?? []).length && t.materialIds!.every((id) => ids.has(id)))
    .slice(0, 3)
    .map((t) => stores.topics.put({
      id: newId('top'), projectId, title: t.title!.trim(), why: (t.why ?? '').trim(), materialIds: t.materialIds!,
      status: 'new', createdAt: new Date().toISOString(),
    }));
  topics.forEach((t) => emit({ type: 'topic', id: t.id }));
  return topics;
}

export async function createWorkFromTopic(topicId: string, agent?: AgentAdapter): Promise<Work> {
  const topic = stores.topics.get(topicId);
  if (!topic) throw new Error(`未找到选题 ${topicId}`);
  const p = project(topic.projectId);
  const mats = topic.materialIds.map((id) => stores.materials.get(id)).filter((m) => !!m);
  const raw = extractJson<{ title?: string; script?: string }>(
    await agentFor(p, agent).ask(scriptPrompt(p, topic, mats), { model: p.settings.production.model }));
  if (!raw.script?.trim()) throw new Error('Agent 没有写出口播稿');
  const work = stores.works.put({
    id: newId('wrk'), projectId: p.id, topicId, title: (raw.title ?? topic.title).trim(), script: raw.script.trim(),
    takeFile: null, transcript: null, currentVersion: null, versions: [], comments: [], createdAt: new Date().toISOString(),
  });
  stores.topics.update(topicId, (t) => ({ ...t, status: 'used' }));
  emit({ type: 'topic', id: topicId });
  emit({ type: 'work', id: work.id });
  return work;
}

export interface PublishPackage { title: string; body: string; tags: string[]; cover: string }

export async function generatePublish(workId: string,
  deps: { agent?: AgentAdapter; cover?: typeof extractCover } = {}): Promise<PublishPackage> {
  const { work, project: p } = loadWork(workId);
  const v = work.versions.find((x) => x.n === work.currentVersion);
  if (!v?.video) throw new Error('还没有可以发布的成片');
  const raw = extractJson<{ title?: string; body?: string; tags?: string[] }>(
    await agentFor(p, deps.agent).ask(publishPrompt(work, v.edit.segments.map((s) => s.caption)), { model: p.settings.production.model }));
  const first = v.edit.segments[0];
  const cover = join(workDir(workId), `cover-v${v.n}.jpg`);
  await (deps.cover ?? extractCover)(v.video, segmentOffsets(v.edit)[0] + (first.src.end - first.src.start) / 2, cover);
  const pkg: PublishPackage = {
    title: [...(raw.title ?? work.title).trim()].slice(0, 20).join(''),
    body: [...(raw.body ?? '').trim()].slice(0, 1000).join(''),
    tags: (raw.tags ?? []).map((t) => t.replace(/^#+/, '').trim()).filter(Boolean).slice(0, 8),
    cover,
  };
  writeFileSync(join(workDir(workId), 'publish.json'), JSON.stringify({ ...pkg, versionN: v.n }, null, 1));
  emit({ type: 'work', id: workId });
  return pkg;
}

export async function transcribeVoice(materialId: string, fn: typeof transcribe = transcribe): Promise<void> {
  const m = stores.materials.get(materialId);
  if (!m || m.kind !== 'voice' || !m.file || m.text) return;
  const words = await fn(materialPath(m));
  stores.materials.update(materialId, (x) => ({ ...x, text: words.map((w) => w.text).join('') }));
  emit({ type: 'material', id: materialId });
}
