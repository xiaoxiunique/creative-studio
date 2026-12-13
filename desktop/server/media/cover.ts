import { existsSync } from 'node:fs';
import { coverFilter, coverSize } from '../coverSize';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { workDir } from '../paths';
import type { ProjectSettings, Version } from '../types';

export const coverPath = (id: string, n: number) => join(workDir(id), 'cover-v' + n + '.jpg');

export async function extractCover(videoPath: string, atSec: number, outPath: string, size = { width: 1080, height: 1440 }): Promise<void> {
  await runCommand(['ffmpeg', '-y', '-loglevel', 'error', '-ss', String(atSec), '-i', videoPath, '-frames:v', '1',
    '-vf', coverFilter(size), '-q:v', '3', outPath], tmpdir(), 60000);
}

const pending = new Map<string, Promise<void>>();

/** 版本渲染完就地取一帧做封面；没有封面时打开列表也能拿到第一帧。 */
export function ensureCover(work: { id: string }, v: Version, destination?: ProjectSettings['destination']) {
  const file = coverPath(work.id, v.n);
  if (existsSync(file) || !v.video || !existsSync(v.video)) return Promise.resolve();
  const running = pending.get(file);
  if (running) return running;
  const duration = v.edit.segments.reduce((total, s) => total + s.src.end - s.src.start, 0);
  const task = extractCover(v.video, Math.max(0, Math.min(1, duration - 0.2)), file, coverSize(v, destination))
    .catch(() => {})
    .finally(() => pending.delete(file));
  pending.set(file, task);
  return task;
}
