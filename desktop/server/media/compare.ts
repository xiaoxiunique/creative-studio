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
  const data = readFileSync(video, 'utf8');
  const frames = data.split('\n').filter(line => line && !line.startsWith('#'));
  const times = frames.map(line => Number(line.split(',')[2]) / 1e6);
  const valid = times.length && times.every((t, i) => Number.isFinite(t) && t >= 0 && (!i || t > times[i - 1]));
  return { valid, times, frames, size: data.match(/#dimensions.*$/m)?.[0], audio: stdout.trim() ? audio : undefined };
}

// Measure absolute differences BEFORE shrinking, so thin strokes cannot cancel
// one another. Use both local (~6x6) peaks and area-wide changes, on every frame.
async function visibleChanges(left: string, right: string, dir: string, signal: AbortSignal) {
  const filter = '[0:v:0]settb=1/30,setpts=N[a];[1:v:0]settb=1/30,setpts=N[b];' +
    '[a][b]blend=all_mode=difference:shortest=1,format=yuv420p,' +
    'scale=ceil(iw/6):ceil(ih/6):flags=area:in_range=full:out_range=full,' +
    'signalstats,metadata=mode=print:file=delta.log';
  await runCommand(['ffmpeg', '-v', 'error', '-i', left, '-i', right, '-filter_complex', filter, '-an', '-f', 'null', '-'],
    dir, 600000, undefined, signal);
  return readFileSync(join(dir, 'delta.log'), 'utf8').split(/^frame:/m).slice(1).map(block => {
    const values = [...block.matchAll(/signalstats\.([YUV])(MAX|AVG)=([^\n]+)/g)];
    return values.length !== 6 || values.some(([, channel, metric, value]) =>
      !Number.isFinite(+value) || +value >= (metric === 'AVG' ? 4 : channel === 'Y' ? 25 : 20));
  });
}

function different(a: number, b: number, start: number, end: number) {
  const size = 4;
  const x = Buffer.alloc(BYTES), y = Buffer.alloc(BYTES);
  for (let pos = start * size; pos < end * size; pos += BYTES) {
    const len = Math.min(BYTES, end * size - pos);
    const n = readSync(a, x, 0, len, pos);
    if (n !== readSync(b, y, 0, len, pos)) return true;
    if (!n) break;
    // AAC re-encoding changes PCM samples. Compare energy over 20 ms windows.
    for (let offset = 0; offset < n; offset += 1920) {
      const limit = Math.min(offset + 1920, n);
      let energy = 0, noise = 0;
      for (let i = offset; i < limit; i += 2) {
        const l = x.readInt16LE(i), r = y.readInt16LE(i);
        energy += l * l + r * r;
        noise += (l - r) ** 2;
      }
      if (noise > Math.max((limit - offset) / 2 * 64 ** 2, energy * .015)) return true;
    }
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
    const aligned = a.valid && b.valid && a.size === b.size && a.times.length === b.times.length &&
      a.times.every((t, i) => Math.abs(t - b.times[i]) < .001);
    const delta = aligned && a.frames.some((f, i) => f !== b.frames[i])
      ? await visibleChanges(base.video!, video, dir, signal) : undefined;
    const checked = !!aligned && (!delta || delta.length === a.times.length);
    let frame = 0;
    const requested = refs.filter(r => r.at != null && ['shot', 'region', 'frame', 'range'].includes(r.kind));
    const outside: string[] = [], changed: string[] = [];
    let cursor = 0;
    for (const [i, s] of segments.entries()) {
      const { start, end } = s.src;
      const old = base.edit.segments[i]?.src;
      const was = cursor;
      if (old) cursor += old.end - old.start;
      const limit = i === segments.length - 1 ? Infinity : end;
      const first = frame;
      while (frame < a.times.length && a.times[frame] < limit) frame++;
      const visual = !checked || first === frame || delta?.slice(first, frame).some(Boolean);
      if (!old || Math.abs(was - start) > .001 || Math.abs(cursor - end) > .001 ||
          visual ||
          !!a.audio !== !!b.audio || (pcm && different(pcm[0], pcm[1], Math.round(start * RATE), Math.round(end * RATE)))) {
        changed.push(s.id);
        if (requested.length && !requested.some(r => r.at! < end && (r.end ?? r.at! + .0001) > start)) outside.push(s.id);
      }
    }
    return { frameChecked: checked, changedSegmentIds: changed, outsideSegmentIds: outside, removedSegments: Math.max(0, base.edit.segments.length - segments.length) };
  } finally {
    files.forEach(fd => closeSync(fd));
    rmSync(dir, { recursive: true, force: true });
  }
}
