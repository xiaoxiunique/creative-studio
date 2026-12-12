import { emit } from '../events';
import { assertOnlyChanged, parseEdit } from '../media/edit';
import { probeDuration } from '../media/render';
import { stores } from '../store';
import type { AgentChoice, Segment, Version, Work } from '../types';
import { addVersion, loadWork, materialFiles, renderVersion, runEditAgent, withDefaults, type ProductionDeps } from './produce';
import { revisePrompt } from './prompts';

function baseVersion(work: Work, n: number): Version {
  const v = work.versions.find((x) => x.n === n);
  if (!v) throw new Error(`作品 ${work.id} 没有 v${n}`);
  return v;
}
const nextN = (work: Work) => Math.max(0, ...work.versions.map((v) => v.n)) + 1;

export async function reviseSegments(workId: string,
  req: { versionN: number; segmentIds: string[]; instruction: string; agent?: AgentChoice }, d: ProductionDeps = {}): Promise<Version> {
  const deps = withDefaults(d);
  const { work, project } = loadWork(workId);
  const base = baseVersion(work, req.versionN);
  if (!req.segmentIds.length) throw new Error('要先选中要改的片段');
  const missing = req.segmentIds.filter((id) => !base.edit.segments.some((s) => s.id === id));
  if (missing.length) throw new Error(`v${base.n} 里没有这些片段：${missing.join('、')}`);
  const choice = req.agent ?? project.settings.production;
  const n = nextN(work);
  const takeDuration = await (deps.probe ?? probeDuration)(work.takeFile!);
  const next = await runEditAgent({
    work, project, dirName: `v${n}-agent`, edit: base.edit, prompt: revisePrompt(req.segmentIds, req.instruction),
    choice, takeDuration, deps,
  });
  assertOnlyChanged(base.edit, next, req.segmentIds);
  const untouched = new Map(base.edit.segments.filter((s) => !req.segmentIds.includes(s.id)).map((s) => [s.id, s]));
  next.segments = next.segments.map((s) => untouched.get(s.id) ?? { ...s, by: choice });
  const changed = next.segments.filter((s) => !untouched.has(s.id)).map((s) => s.id);
  const video = await renderVersion(work, n, next, deps);
  return addVersion(workId, {
    n, parent: base.n, createdAt: new Date().toISOString(), edit: next, video, by: choice,
    note: req.instruction, changedSegmentIds: changed,
  });
}

/** Manual fallback: only caption and src of the given segments may change. */
export async function applyManualEdit(workId: string, req: { versionN: number; segments: Segment[] }, d: ProductionDeps = {}): Promise<Version> {
  const deps = withDefaults(d);
  const { work } = loadWork(workId);
  const base = baseVersion(work, req.versionN);
  const patches = new Map(req.segments.map((s) => [s.id, s]));
  const merged = {
    segments: base.edit.segments.map((s) => {
      const p = patches.get(s.id);
      return p ? { ...s, caption: p.caption, src: p.src, by: { agent: 'manual' as const } } : s;
    }),
  };
  const takeDuration = await (deps.probe ?? probeDuration)(work.takeFile!);
  const edit = parseEdit(merged, { takeDuration, materialIds: new Set(materialFiles(work.projectId).keys()) });
  assertOnlyChanged(base.edit, edit, [...patches.keys()]);
  const changed = edit.segments.filter((s) => patches.has(s.id)).map((s) => s.id);
  const n = nextN(work);
  const video = await renderVersion(work, n, edit, deps);
  return addVersion(workId, {
    n, parent: base.n, createdAt: new Date().toISOString(), edit, video, by: { agent: 'manual' },
    note: '手动修改', changedSegmentIds: changed,
  });
}

export function setCurrent(workId: string, versionN: number): Work {
  const work = stores.works.update(workId, (w) => {
    if (!w.versions.some((v) => v.n === versionN)) throw new Error(`作品 ${workId} 没有 v${versionN}`);
    return { ...w, currentVersion: versionN };
  });
  emit({ type: 'work', id: workId });
  return work;
}
