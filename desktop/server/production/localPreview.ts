import { copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HttpError } from '../http/router';
import { totalDuration } from '../media/edit';
import { workDir } from '../paths';
import { readPlan } from '../reviewChat';
import { selectedShots, selectionMention } from '../reviewMentions';
import type { ReviewPlan, Version, Work } from '../types';
import { enqueue } from './jobs';
import { makeMotion } from './motion';
import { addVersion } from './produce';
import { retakeRequest } from './retake';
import { reviseSegments } from './revise';

const previews = new Map<string, { id: string; version: Version; cleanup(keep?: boolean): void }>();

export function startPreview(work: Work, input: { versionN: number; plan: ReviewPlan }) {
  const { id } = work;
  const v = work.versions.find(x => x.n === work.currentVersion && x.n === input?.versionN);
  if (!v) throw new HttpError(409, '版本已切换，请重新选择');
  const request = input.plan;
  const ids = request?.kind === 'shots' ? request.selections : [];
  if (!Array.isArray(ids) || ids.length > 6) throw new HttpError(400, '请选择有效范围');
  const refs = ids.map(key => {
    const ref = typeof key === 'string' && selectionMention(key, totalDuration(v.edit));
    if (!ref) throw new HttpError(400, '选区已失效');
    return ref;
  });
  const plan = readPlan(v, request, refs);
  if (!plan || plan.kind === 'whole') throw new HttpError(400, '请选择局部修改方案');
  const shots = plan.kind === 'shot' ? [plan.shot] : plan.shots;
  const segmentIds = shots.map(n => v.edit.segments[n - 1].id);
  const options = plan.kind !== 'segments' && retakeRequest(work, {
    versionN: v.n, segmentId: segmentIds[0], instruction: plan.instruction,
    lockCaptions: v.motion?.separateCaptions && !plan.changeCaptions,
    referenceFrame: request.kind === 'shot' || request.kind === 'shots' ? request.referenceFrame : undefined,
  });
  return enqueue('revise', { workId: id, videoAction: 'preview' }, async (log, signal, key) => {
    const dir = 'preview-' + key;
    const save = (version: Version) => {
      const cleanup = (applied = false) => {
        clearTimeout(timer);
        previews.delete(key);
        if (!version.motion || !applied) rmSync(version.motion?.source ?? join(workDir(id), dir), { recursive: true, force: true });
      };
      const timer = setTimeout(() => cleanup(), 30 * 60_000);
      timer.unref();
      previews.set(key, { id, version, cleanup });
    };
    if (options) {
      const targets = refs.length ? selectedShots(v, refs) : segmentIds.map(id => ({ id }));
      await makeMotion(id, { ...options, retake: { ...options.retake, targets } }, key, log, false, signal, save);
    } else {
      try {
        const version = await reviseSegments(id, { versionN: v.n, segmentIds, instruction: plan.instruction }, { signal, log }, dir);
        signal.throwIfAborted();
        save(version);
      } catch (e) {
        rmSync(join(workDir(id), dir), { recursive: true, force: true });
        throw signal.aborted ? signal.reason : e;
      }
    }
  });
}

export function previewFor(id: string, key: string) {
  const item = previews.get(key);
  if (!item || item.id !== id) throw new HttpError(404, '预览已失效，请重新预览');
  return item;
}

export function applyPreview(work: Work, key: string) {
  const { version, cleanup } = previewFor(work.id, key);
  if (version.parent !== work.currentVersion || work.versions.some(v => v.n >= version.n))
    throw new HttpError(409, '版本已变化，请重新预览');
  const video = join(workDir(work.id), 'v' + version.n + '.mp4');
  copyFileSync(version.video!, video);
  addVersion(work.id, { ...version, video, createdAt: new Date().toISOString() });
  cleanup(true);
  return { n: version.n };
}
