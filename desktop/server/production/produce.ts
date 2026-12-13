import { join } from 'node:path';
import { emit } from '../events';
import { workDir } from '../paths';
import { creativeSpace } from '../freeplay';
import { ensureCover } from '../media/cover';
import { stores } from '../store';
import type { Project, Version, Work } from '../types';

export function loadWork(workId: string): { work: Work; project: Project } {
  const work = stores.works.get(workId);
  if (!work) throw new Error(`未找到作品 ${workId}`);
  const project = creativeSpace(work.projectId);
  if (!project) throw new Error(`未找到项目 ${work.projectId}`);
  return { work, project };
}

export function versionTake(work: Work, dub?: Version['dub']) {
  return dub ? join(workDir(work.id), 'narration-v' + dub.n + '.mp4') : work.takeFile!;
}

export function addVersion(workId: string, v: Version): Version {
  stores.works.appendVersion(workId, v);
  emit({ type: 'work', id: workId });
  if (v.video) {
    const work = stores.works.get(workId);
    if (work) void ensureCover(work, v, creativeSpace(work.projectId)?.settings.destination);
  }
  return v;
}

export function setCurrent(workId: string, versionN: number): Work {
  const work = stores.works.update(workId, (w) => {
    const version = w.versions.find(v => v.n === versionN);
    if (!version) throw new Error(`作品 ${workId} 没有 v${versionN}`);
    const script = version.motion ? version.edit.segments.map(s => s.caption).join('') : w.script;
    return { ...w, currentVersion: versionN, materialIds: version.materialIds ?? w.materialIds, script };
  });
  emit({ type: 'work', id: workId });
  return work;
}
