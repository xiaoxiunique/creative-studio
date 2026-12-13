import { existsSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractJson } from './agents/json';
import { getAgent } from './agents/registry';
import type { AgentAdapter } from './agents/types';
import { filmOptions, type FilmOptions } from './filmFormat';
import { HttpError } from './http/router';
import { emit } from './events';
import { newId } from './ids';
import { listMaterials, materialPath } from './materials';
import { coverPath, extractCover } from './media/cover';
import { segmentOffsets } from './media/edit';
import { transcribe } from './media/transcribe';
import { workDir } from './paths';
import { loadWork } from './production/produce';
import { publishPrompt, scriptPrompt, topicsPrompt } from './production/prompts';
import { creativeSpace } from './freeplay';
import { stores, transaction } from './store';
import type { Project, Topic, Work } from './types';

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

export async function createWorkFromTopic(topicId: string, agent?: AgentAdapter): Promise<Work> {
  const topic = stores.topics.get(topicId);
  if (!topic) throw new Error(`未找到选题 ${topicId}`);
  return writeScript(topic, agent);
}

export async function writeScript(topic: Topic, agent?: AgentAdapter, chat = false): Promise<Work> {
  const topicId = topic.id;
  const p = project(topic.projectId);
  const mats = topic.materialIds.map((id) => stores.materials.get(id)).filter((m) => !!m);
  const prompt = scriptPrompt(p, topic, mats) + (chat ? '\n同一 JSON 内补充 options 字段。' + optionPrompt : '');
  const raw = extractJson<{ title?: string; script?: string; options?: Partial<FilmOptions> }>(
    await agentFor(p, agent).ask(prompt, { model: p.settings.production.model }));
  if (!raw.script?.trim()) throw new Error('Agent 没有写出口播稿');
  const work: Work = {
    creation: chat ? { brief: topic.title, options: filmOptions(raw.options ?? {}), turns: [] } : undefined,
    id: newId('wrk'), projectId: p.id, topicId, title: (raw.title ?? topic.title).trim(), script: raw.script.trim(),
    takeFile: null, transcript: null, currentVersion: null, versions: [], comments: [], createdAt: new Date().toISOString(),
  };
  transaction(() => {
    stores.works.put(work);
    stores.topics.put({ ...topic, status: 'used' });
  });
  emit({ type: 'topic', id: topicId });
  emit({ type: 'work', id: work.id });
  return work;
}

const optionPrompt = 'options 只包含用户明确指定的选项：ratio 为 9:16、16:9 或 1:1，music 为背景音乐布尔值，仅在指定音色时填写 voice：podcast（真人播客女）、xiaoxiao（晓晓）、yunxi（云希）、mac（离线婷婷）或 none（无配音），普通话旁白不指定音色时省略 voice，direction 为完整画面要求（最多800字）。未指定的键省略。';

export async function creationReply(id: string, message: string, options: FilmOptions) {
  if (typeof message !== 'string' || !message.trim() || message.length > 2000) throw new HttpError(400, '请输入 1–2000 字');
  const { work, project } = loadWork(id);
  if (!work.creation || work.currentVersion) throw new HttpError(409, '请打开当前作品继续对话');
  const running = () => stores.jobs.active().some(j => j.workId === id);
  const readonly = running();
  const current = filmOptions(options ?? {}, work.creation.options);
  const prompt = '你是拾帧的创作搭档。根据资料回复最后的 message，简短自然。仅输出 JSON {"reply":"回复"}。'
    + (readonly ? '视频正在制作，仅讨论创意，不声称已修改。' :
      '只有明确要求改写时才增加 script 字段，给出完整新口播稿，不含镜头说明，保留事实。调整制作要求时增加 options 字段。' + optionPrompt)
    + '\n' + JSON.stringify({ brief: work.creation.brief, script: work.script, options: current, turns: work.creation.turns.slice(-8), message });
  const answer = extractJson<{ reply: string; script?: string; options?: Partial<FilmOptions> }>(
    await agentFor(project).ask(prompt, { model: project.settings.production.model }));
  if (!answer?.reply?.trim() || (answer.script != null && (typeof answer.script !== 'string' || !answer.script.trim() || answer.script.length > 2000)))
    throw new HttpError(422, '回复或脚本格式不正确，请重试');
  const saved = stores.works.update(id, w => {
    const creation = w.creation!;
    if (w.script !== work.script || creation.turns.length !== work.creation!.turns.length || (!readonly && (running() || w.currentVersion)))
      throw new HttpError(409, '作品已更新，请刷新后再试');
    const turn = { message: message.trim(), reply: answer.reply.trim() };
    stores.works.addTurn(id, turn);
    return { ...w, script: readonly ? w.script : answer.script?.trim() ?? w.script,
      creation: { ...creation, options: readonly ? creation.options : filmOptions(answer.options ?? {}, current),
        turns: [...creation.turns, turn] } };
  });
  emit({ type: 'work', id });
  return saved.creation;
}

export interface PublishPackage { title: string; body: string; tags: string[]; cover: string }

export async function generatePublish(workId: string,
  deps: { agent?: AgentAdapter; cover?: typeof extractCover } = {}): Promise<PublishPackage> {
  const { work, project: p } = loadWork(workId);
  const v = work.versions.find((x) => x.n === work.currentVersion);
  if (!v?.video) throw new Error('还没有可以发布的成片');
  const { destination } = p.settings;
  const raw = extractJson<{ title?: string; body?: string; tags?: string[] }>(
    await agentFor(p, deps.agent).ask(publishPrompt(work, v.edit.segments.map((s) => s.caption), destination), { model: p.settings.production.model }));
  const first = v.edit.segments[0];
  const cover = coverPath(workId, v.n);
  if (!existsSync(cover)) await (deps.cover ?? extractCover)(v.video, segmentOffsets(v.edit)[0] + (first.src.end - first.src.start) / 2, cover);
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
  stores.materials.update(materialId, (x) => ({ ...x, text: words.map((w) => w.text).join('') }));
  emit({ type: 'material', id: materialId });
}
