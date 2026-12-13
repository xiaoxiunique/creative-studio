import { closeSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCommand } from '../agents/run';
import type { Segment, Version } from '../types';
import type { Mention } from '../reviewMentions';

const BYTES = 32768, RATE = 24000;

async function decode(file: string, dir: string, name: string, signal: AbortSignal) {
  const { stdout } = await runCommand(['ffprobe', '-v', 'error', '-select_streams', 'a:0', '-show_entries',
    'stream=index', '-of', 'csv=p=0', file], dir, 60000, undefined, signal);
  const video = join(dir, name + '.md5'), audio = join(dir, name + '.pcm');
  await runCommand(['ffmpeg', '-v', 'error', '-i', file, '-map', '0:v:0', '-fps_mode', 'passthrough',
    '-enc_time_base', '1:1000000', '-f', 'framemd5', video,
    ...(stdout.trim() ? ['-map', '0:a:0', '-af', 'aresample=async=1:first_pts=0', '-ac', '2', '-ar', String(RATE), '-f', 's16le', audio] : [])],
  dir, 600000, undefined, signal);
  // Preserve presentation timestamps, including VFR frames and very short shots.
  const frames = readFileSync(video, 'utf8').split('\n').filter(line => line && !line.startsWith('#'));
  const times = frames.map(line => Number(line.split(',')[2]) / 1e6);
  const valid = times.length && times.every((t, i) => Number.isFinite(t) && t >= 0 && (!i || t > times[i - 1]));
  let i = 0;
  function until(end: number) {
    const start = i;
    while (i < times.length && times[i] < end) i++;
    return frames.slice(start, i).join('\n');
  }
  return { valid, until, audio: stdout.trim() ? audio : undefined };
}

function different(a: number, b: number, start: number, end: number) {
  const size = 4;
  const x = Buffer.alloc(BYTES), y = Buffer.alloc(BYTES);
  for (let pos = start * size; pos < end * size; pos += BYTES) {
    const len = Math.min(BYTES, end * size - pos);
    const n = readSync(a, x, 0, len, pos);
    if (n !== readSync(b, y, 0, len, pos)) return true;
    if (!n) break;
    if (!x.subarray(0, n).equals(y.subarray(0, n))) return true;
  }
  return false;
}

export async function compareFilm(base: Version, video: string, segments: Segment[], refs: Mention[], signal: AbortSignal) {
  const dir = mkdtempSync(join(dirname(video), '.compare-'));
  const files: number[] = [];
  const open = (path: string) => { const fd = openSync(path, 'r'); files.push(fd); return fd; };
  try {
    const a = await decode(base.video!, dir, 'before', signal);
    const b = await decode(video, dir, 'after', signal);
    const pcm = a.audio && b.audio ? [open(a.audio), open(b.audio)] : null;
    const requested = refs.filter(r => r.at != null && ['shot', 'region', 'frame', 'range'].includes(r.kind));
    const outside: string[] = [], changed: string[] = [];
    let cursor = 0;
    for (const [i, s] of segments.entries()) {
      const { start, end } = s.src;
      const old = base.edit.segments[i]?.src;
      const was = cursor;
      if (old) cursor += old.end - old.start;
      const limit = i === segments.length - 1 ? Infinity : end;
      const before = a.until(limit), after = b.until(limit);
      if (!old || Math.abs(was - start) > .001 || Math.abs(cursor - end) > .001 ||
          !a.valid || !b.valid || !before || before !== after ||
          !!a.audio !== !!b.audio || (pcm && different(pcm[0], pcm[1], Math.round(start * RATE), Math.round(end * RATE)))) {
        changed.push(s.id);
        if (requested.length && !requested.some(r => r.at! < end && (r.end ?? r.at! + .0001) > start)) outside.push(s.id);
      }
    }
    return { frameChecked: !!(a.valid && b.valid), changedSegmentIds: changed, outsideSegmentIds: outside, removedSegments: Math.max(0, base.edit.segments.length - segments.length) };
  } finally {
    files.forEach(fd => closeSync(fd));
    rmSync(dir, { recursive: true, force: true });
  }
}
