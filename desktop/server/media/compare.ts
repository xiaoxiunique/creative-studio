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
async function visibleChanges(left: string, right: string, dir: string, signal: AbortSignal, mask = '') {
  const filter = '[0:v:0]settb=1/30,setpts=N' + mask + '[a];[1:v:0]settb=1/30,setpts=N' + mask + '[b];' +
    '[a][b]blend=all_mode=difference:shortest=1,format=yuv420p,' +
    // Require persistent contrast at the same pixel across adjacent frames.
    // This catches thin strokes straddling grid cells without amplifying codec noise.
    'split[grid][ink];[ink]tblend=all_mode=darken,signalstats,metadata=mode=print:key=lavfi.signalstats.YMAX:file=ink.log,nullsink;' +
    '[grid]scale=ceil(iw/6):ceil(ih/6):flags=area:in_range=full:out_range=full,' +
    'signalstats,metadata=mode=print:file=delta.log';
  await runCommand(['ffmpeg', '-v', 'error', '-i', left, '-i', right, '-filter_complex', filter, '-an', '-f', 'null', '-'],
    dir, 600000, undefined, signal);
  const ink = [...readFileSync(join(dir, 'ink.log'), 'utf8').matchAll(/YMAX=(\d+)/g)].map(m => +m[1] >= 60);
  return readFileSync(join(dir, 'delta.log'), 'utf8').split(/^frame:/m).slice(1).map((block, i) => {
    const values = [...block.matchAll(/signalstats\.([YUV])(MAX|AVG)=([^\n]+)/g)];
    return ink[i] || ink[i - 1] || values.length !== 6 || values.some(([, channel, metric, value]) =>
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
    // Only match frames with the same presentation time. Extra trailing
    // frames change the tail, not every earlier shot.
    const common = Math.min(a.times.length, b.times.length);
    let prefix = 0;
    if (a.valid && b.valid && a.size === b.size) {
      while (prefix < common && Math.abs(a.times[prefix] - b.times[prefix]) < .001) prefix++;
    }
    const delta = prefix && a.frames.slice(0,prefix).some((f,i) => f !== b.frames[i])
      ? await visibleChanges(base.video!, video, dir, signal) : undefined;
    if (delta && delta.length !== common) prefix = 0;
    // Mask the union of boxes on BOTH streams, only for the referenced shot.
    // The same difference thresholds then test what is left outside the boxes.
    const covered = new Set<string>();
    const masks: string[] = [];
    for (const ref of refs) {
      if (ref.kind !== 'region' || ref.at == null || ref.box?.length !== 4) continue;
      const s = segments.find(s => s.src.start <= ref.at! && ref.at! < s.src.end);
      if (!s) continue;
      const first = b.times.findIndex(t => t >= s.src.start);
      const next = b.times.findIndex(t => t >= s.src.end);
      const [x,y,w,h] = ref.box;
      if (first < 0 || ![x,y,w,h].every(Number.isFinite)) continue;
      covered.add(s.id);
      masks.push(",drawbox=x=iw*" + x + "/1000:y=ih*" + y + "/1000:w=ceil(iw*" + w +
        "/1000):h=ceil(ih*" + h + "/1000):color=black:t=fill:enable='between(n," + first + "," +
        ((next < 0 ? b.times.length : next) - 1) + ")'");
    }
    const masked = masks.length && prefix && delta?.some(Boolean)
      ? await visibleChanges(base.video!, video, dir, signal, masks.join('')) : undefined;
    if (masked && masked.length !== common) prefix = 0;
    const outsideBoxSegmentIds: string[] = [];
    const aligned = prefix > 0 && prefix === common;
    const uncertainFrom = aligned ? Infinity : Math.min(a.times[prefix] ?? 0, b.times[prefix] ?? 0);
    const tail = aligned && b.times.length > common ? b.times[common] : Infinity;
    const previousEnd = base.edit.segments.reduce((sum, s) => sum + s.src.end - s.src.start, 0);
    const missing = previousEnd - (segments.at(-1)?.src.end ?? 0);
    const missingTailSeconds = missing > .001 ? Math.round(missing * 1000) / 1000 : 0;
    const uncheckedSegmentIds: string[] = [];
    let frame = 0;
    const requested = refs.filter(r => r.at != null && ['shot', 'region', 'frame', 'range'].includes(r.kind));
    const outside: string[] = [], changed: string[] = [];
    const ranges = requested.filter(r => r.kind === 'range' && r.end != null).sort((a,b) => a.at! - b.at!);
    let cursor = 0;
    for (const [i, s] of segments.entries()) {
      const { start, end } = s.src;
      const old = base.edit.segments[i]?.src;
      const was = cursor;
      if (old) cursor += old.end - old.start;
      const limit = end;
      const first = frame;
      while (frame < prefix && a.times[frame] < limit) frame++;
      const beyondBox = covered.has(s.id) && masked?.slice(first, frame).some(Boolean);
      if (beyondBox) outsideBoxSegmentIds.push(s.id);
      const visual = beyondBox || delta?.slice(first, frame).some(Boolean) || tail < limit;
      const unknown = end > uncertainFrom || (first === frame && !visual);
      if (!old || Math.abs(was - start) > .001 || Math.abs(cursor - end) > .001 ||
          visual ||
          !!a.audio !== !!b.audio || (pcm && different(pcm[0], pcm[1], Math.round(start * RATE), Math.round(end * RATE)))) {
        changed.push(s.id);
        const wholeShot = requested.some(r => r.kind !== 'range' && r.at! < end && (r.end ?? r.at! + .0001) > start);
        if (beyondBox) outside.push(s.id);
        else if (requested.length && !wholeShot) {
          // Inspect the complement of all requested half-open intervals. Never
          // let a 20 ms audio window straddle the boundary of a permitted edit.
          const gaps: [number,number][] = [];
          let t = start;
          for (const r of ranges) {
            if (r.at! >= end) break;
            if (r.at! > t) gaps.push([t, r.at!]);
            t = Math.max(t, r.end!);
          }
          if (t < end) gaps.push([t, end]);
          if (!ranges.some(r => r.at! < end && r.end! > start) || gaps.some(([lo,hi]) =>
            !!a.audio !== !!b.audio || (pcm && different(pcm[0], pcm[1], Math.round(lo * RATE), Math.round(hi * RATE))) ||
            (tail < hi && b.times.at(-1)! >= lo) ||
            delta?.slice(first, frame).some((diff,k) => diff && a.times[first+k] >= lo && a.times[first+k] < hi)
          )) outside.push(s.id);
        }
      }
      // A confirmed cut or audio edit does not verify an unaligned picture.
      if (unknown) uncheckedSegmentIds.push(s.id);
    }
    return { outsideBoxSegmentIds, missingTailSeconds, frameChecked: aligned && !uncheckedSegmentIds.length, uncheckedSegmentIds, changedSegmentIds: changed, outsideSegmentIds: outside, removedSegments: Math.max(0, base.edit.segments.length - segments.length) };
  } finally {
    files.forEach(fd => closeSync(fd));
    rmSync(dir, { recursive: true, force: true });
  }
}
