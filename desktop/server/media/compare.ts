import { closeSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCommand } from '../agents/run';
import type { Segment, Version } from '../types';
import type { Mention } from '../reviewMentions';

const FPS = 12, BYTES = 128 * 72 * 3, RATE = 24000;

async function sample(file: string, dir: string, name: string, signal: AbortSignal) {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries',
    'stream=index', '-of', 'csv=p=0', file], dir, 60000, undefined, signal);
  const video = join(dir, name + '.rgb'), audio = join(dir, name + '.pcm');
  await runCommand(['ffmpeg', '-v', 'error', '-i', file, '-map', '0:v:0', '-vf',
    'fps=' + FPS + ':round=up,scale=128:72:flags=area', '-pix_fmt', 'rgb24', '-f', 'rawvideo', video,
    ...(stdout.trim() ? ['-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ac', '2', '-ar', String(RATE), '-f', 's16le', audio] : [])],
  dir, 600000, undefined, signal);
  return { video, audio: stdout.trim() ? audio : undefined };
}

// Compare decoded samples, not compressed bytes. Ignore low-level re-encoding noise.
function different(a: number, b: number, start: number, end: number, audio: boolean) {
  const size = audio ? 4 : BYTES;
  const x = Buffer.alloc(BYTES), y = Buffer.alloc(BYTES);
  for (let pos = start * size; pos < end * size; pos += BYTES) {
    const len = Math.min(BYTES, end * size - pos);
    const n = readSync(a, x, 0, len, pos);
    if (n !== readSync(b, y, 0, len, pos)) return true;
    if (!n) return !audio;
    if (x.subarray(0, n).equals(y.subarray(0, n))) continue;
    if (audio) {
      let energy = 0;
      for (let i = 0; i < n; i += 2) energy += (x.readInt16LE(i) - y.readInt16LE(i)) ** 2;
      if (energy > n / 2 * 40 ** 2) return true;
    } else {
      let count = 0, total = 0;
      for (let i = 0; i < n; i++) {
        const delta = Math.abs(x[i] - y[i]);
        total += delta;
        if (delta > 15 && ++count >= 6) return true;
      }
      if (total > 2 * n) return true;
    }
  }
  return false;
}

export async function compareFilm(base: Version, video: string, segments: Segment[], refs: Mention[], signal: AbortSignal) {
  const dir = mkdtempSync(join(dirname(video), '.compare-'));
  const files: number[] = [];
  const open = (path: string) => { const fd = openSync(path, 'r'); files.push(fd); return fd; };
  try {
    const a = await sample(base.video!, dir, 'before', signal);
    const b = await sample(video, dir, 'after', signal);
    const v1 = open(a.video), v2 = open(b.video);
    const pcm = a.audio && b.audio ? [open(a.audio), open(b.audio)] : null;
    const requested = refs.filter(r => r.at != null && ['shot', 'region', 'frame', 'range'].includes(r.kind));
    const outside: string[] = [], changed: string[] = [];
    let cursor = 0;
    for (const [i, s] of segments.entries()) {
      const { start, end } = s.src;
      const old = base.edit.segments[i]?.src;
      const was = cursor;
      if (old) cursor += old.end - old.start;
      const from = Math.ceil(start * FPS), to = Math.ceil(end * FPS);
      if (!old || Math.abs(was - start) > .001 || Math.abs(cursor - end) > .001 ||
          different(v1, v2, Math.min(from, Math.max(0, to - 1)), to, false) ||
          !!a.audio !== !!b.audio || (pcm && different(pcm[0], pcm[1], Math.round(start * RATE), Math.round(end * RATE), true))) {
        changed.push(s.id);
        if (requested.length && !requested.some(r => r.at! < end && (r.end ?? r.at! + .0001) > start)) outside.push(s.id);
      }
    }
    return { changedSegmentIds: changed, outsideSegmentIds: outside, removedSegments: Math.max(0, base.edit.segments.length - segments.length) };
  } finally {
    files.forEach(fd => closeSync(fd));
    rmSync(dir, { recursive: true, force: true });
  }
}
