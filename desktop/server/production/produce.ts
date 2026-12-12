import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { getAgent } from '../agents/registry';
import type { AgentAdapter } from '../agents/types';
import { emit } from '../events';
import { listMaterials, materialPath } from '../materials';
import { draftEdit, parseEdit } from '../media/edit';
import { probeDuration, renderEdit } from '../media/render';
import { transcribe } from '../media/transcribe';
import { workDir } from '../paths';
import { creativeSpace } from '../freeplay';
import { stores } from '../store';
import type { AgentChoice, Edit, Job, Maker, Project, Version, Work } from '../types';
import { enqueue, waitForJob } from './jobs';
import { autoPublishVersion } from '../publish/publish';
import { producePrompt } from './prompts';

export interface ProductionDeps {
  agent?: AgentAdapter;
  transcribe?: typeof transcribe;
  render?: typeof renderEdit;
  probe?: typeof probeDuration;
  log?: (l: string) => void;
  signal?: AbortSignal;
}

let overrides: ProductionDeps = {};
/** test hook: defaults merged under every call's deps */
export function setProductionOverrides(d: ProductionDeps) { overrides = d; }
export const withDefaults = (d: ProductionDeps): ProductionDeps => ({ ...overrides, ...d });

export function loadWork(workId: string): { work: Work; project: Project } {
  const work = stores.works.get(workId);
  if (!work) throw new Error(`未找到作品 ${workId}`);
  const project = creativeSpace(work.projectId);
  if (!project) throw new Error(`未找到项目 ${work.projectId}`);
  return { work, project };
}

/** Materials of the project that have a file on disk, keyed by id. */
export function materialFiles(projectId: string): Map<string, string> {
  return new Map(listMaterials(projectId).filter((m) => m.file && existsSync(materialPath(m))).map((m) => [m.id, materialPath(m)]));
}

/** Prepare a working dir, let the agent rewrite edit.json, then validate it. */
export async function runEditAgent(opts: {
  work: Work; project: Project; dirName: string; edit: Edit; prompt: string; choice: AgentChoice; takeDuration: number; deps: ProductionDeps;
}): Promise<Edit> {
  const { work, project, deps } = opts;
  const dir = join(workDir(work.id), opts.dirName);
  mkdirSync(dir, { recursive: true });
  const files = materialFiles(project.id);
  writeFileSync(join(dir, 'transcript.json'), JSON.stringify(work.transcript ?? [], null, 1));
  writeFileSync(join(dir, 'script.md'), work.script || '（没有口播稿）');
  writeFileSync(join(dir, 'materials.json'), JSON.stringify(listMaterials(project.id).map((m) => ({
    id: m.id, kind: m.kind, text: m.text, file: m.file, capturedAt: m.capturedAt, usable: files.has(m.id),
  })), null, 1));
  writeFileSync(join(dir, 'edit.json'), JSON.stringify(opts.edit, null, 1));
  writeFileSync(join(dir, 'task.md'), opts.prompt);
  const agent = deps.agent ?? getAgent(opts.choice);
  deps.log?.(`交给 ${opts.choice.agent}${opts.choice.model ? ` · ${opts.choice.model}` : ''}`);
  await agent.run({ cwd: dir, prompt: opts.prompt, model: opts.choice.model, onLog: deps.log, signal: deps.signal });
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(join(dir, 'edit.json'), 'utf8')); } catch {
    throw new Error('Agent 写出的 edit.json 不是合法的 JSON');
  }
  return parseEdit(raw, { takeDuration: opts.takeDuration, materialIds: new Set(files.keys()) });
}

export function versionTake(work: Work, dub?: Version['dub']) {
  return dub ? join(workDir(work.id), 'narration-v' + dub.n + '.mp4') : work.takeFile!;
}

export async function renderVersion(work: Work, n: number, edit: Edit, deps: ProductionDeps, dub?: Version['dub'],
  out = join(workDir(work.id), `v${n}.mp4`)): Promise<string> {
  deps.log?.('渲染成片');
  await (deps.render ?? renderEdit)({ edit, title: work.title, narrated: work.takeFile?.endsWith('/narration.mp4'),
    takePath: versionTake(work, dub), signal: deps.signal, materials: materialFiles(work.projectId), outPath: out });
  return out;
}

export function addVersion(workId: string, v: Version): Version {
  stores.works.appendVersion(workId, v);
  emit({ type: 'work', id: workId });
  // 正式版一成功就按项目设置自动发布；草稿、没有选账号时这里什么都不做。
  if (!v.motion?.draft) void autoPublishVersion(workId, v.n);
  return v;
}

export async function produceFirstVersion(workId: string, d: ProductionDeps = {}): Promise<Version> {
  const deps = withDefaults(d);
  let { work, project } = loadWork(workId);
  if (!work.takeFile) throw new Error('还没有上传口播');
  if (!work.transcript) {
    deps.log?.('转写口播');
    work = stores.works.update(workId, (w) => ({ ...w, transcript: null }));
    const words = await (deps.transcribe ?? transcribe)(work.takeFile!);
    work = stores.works.update(workId, (w) => ({ ...w, transcript: words }));
  }
  const takeDuration = await (deps.probe ?? probeDuration)(work.takeFile!);
  const choice = project.settings.production;
  const edit = await runEditAgent({
    work, project, dirName: 'v1-agent', edit: draftEdit(work.transcript!, choice),
    prompt: producePrompt(work, project), choice, takeDuration, deps,
  });
  const by: Maker = choice;
  edit.segments = edit.segments.map((s) => ({ ...s, by }));
  const video = await renderVersion(work, 1, edit, deps);
  return addVersion(workId, {
    n: 1, parent: null, createdAt: new Date().toISOString(), edit, video, by, note: '第一版',
    changedSegmentIds: edit.segments.map((s) => s.id),
  });
}

export async function attachTake(workId: string, bytes: Uint8Array, filename: string, clientId: string, deps: ProductionDeps = {}):
  Promise<{ job: Job; created: boolean }> {
  const { work } = loadWork(workId);
  if (work.takeClientId === clientId) {
    const job = stores.jobs.latestProduce(workId);
    if (job) return { job, created: false };
  }
  const takeFile = join(workDir(workId), `take${extname(filename).toLowerCase() || '.mp4'}`);
  writeFileSync(takeFile, bytes);
  stores.works.update(workId, (w) => ({ ...w, takeFile, takeClientId: clientId, transcript: null }));
  emit({ type: 'work', id: workId });
  const job = enqueue('produce', { workId }, (log) => produceFirstVersion(workId, { ...deps, log }).then(() => {}));
  return { job, created: true };
}

export { waitForJob };
