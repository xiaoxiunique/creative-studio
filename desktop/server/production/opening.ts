import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { HttpError } from '../http/router';
import { sentences } from '../sentences';
import { stores } from '../store';
import type { Original } from '../types';

export function checkOpening(input: Original[] | undefined, files: Map<string, string>, refs: string[]) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 2) throw new HttpError(400, '请选择一段视频或最多两张图片');
  const seen = new Set(refs);
  return input.map(item => {
    if (!item || !files.has(item.materialId)) throw new HttpError(400, '项目中的原件已缺失，请替换素材或取消选择');
    const { materialId, kind, start, end } = item;
    if (seen.has(materialId)) throw new HttpError(400, '同一素材请勿重复选择');
    seen.add(materialId);
    const source = stores.materials.get(materialId)!;
    if (kind === 'video' && source.kind === 'video' && input.length === 1) {
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end - start < 0.5 || end - start > 15)
        throw new HttpError(400, '请截取 0.5–15 秒视频');
    } else if (kind !== 'image' || !['photo', 'screenshot'].includes(source.kind) || start !== 0 || end !== 2) {
      throw new HttpError(400, '请选择一段视频或最多两张图片');
    }
    return { materialId, kind, start, end };
  });
}

export function checkInserts(input: Original[] | undefined, script: string, files: Map<string, string>, refs: string[], opening: Original[]) {
  if (input === undefined) return [];
  if (!Array.isArray(input) || input.length > 12) throw new HttpError(400, '正文最多搭配 12 份素材');
  const lines = sentences(script);
  const taken = new Set<number>();
  const seen = [...refs, ...opening.map(c => c.materialId)];
  return input.map(item => {
    const sentence = item?.sentence;
    if (typeof sentence !== 'number' || !Number.isInteger(sentence) || !lines[sentence] || taken.has(sentence))
      throw new HttpError(400, '请选择有效的脚本句子，每句只能搭配一份素材');
    const [clip] = checkOpening([item], files, seen);
    taken.add(sentence);
    seen.push(clip.materialId);
    return { ...clip, sentence };
  }).sort((a, b) => a.sentence - b.sentence);
}

// Match character offsets rather than text alone: the same sentence can occur twice.
export function locateInserts(script: string, shots: { caption: string }[], clips: Original[]) {
  const compact = (s: string) => s.replace(/\s/g, '');
  const lines = sentences(script).map(compact);
  const starts = new Map<number, number>();
  let pos = 0;
  shots.forEach((shot, i) => { starts.set(pos, i); pos += compact(shot.caption).length; });
  return clips.map(clip => {
    const line = clip.sentence!;
    const shot = starts.get(lines.slice(0, line).join('').length);
    if (shot === undefined || compact(shots[shot].caption) !== lines[line])
      throw new Error('请将第 ' + (line + 1) + ' 句单独作为一个完整镜头，保留标点，不要合并或拆分');
    return { shot, clip };
  });
}

export const clipDuration = (s: Original) => Math.round((s.end - s.start) * 30) / 30;
const videoEncode = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p'];
const encode = [...videoEncode, '-c:a', 'aac', '-ar', '48000', '-ac', '2'];
const scale = (width: number, height: number) => `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=0x16171a,setsar=1`;

// Normalize before calling the agent. The selected recording and sound never enter its workspace.
export async function prepareOpening(root: string, opening: Original[], files: Map<string, string>, signal: AbortSignal, offset = 0,
  size = { width: 1080, height: 1920, inset: 1440 }) {
  const run = (args: string[]) => runCommand(args, root, 120000, undefined, signal);
  for (const [index, clip] of opening.entries()) {
    const i = index + offset;
    const file = files.get(clip.materialId);
    if (!file) throw new Error('原件已缺失，请替换或取消选择');
    const duration = clipDuration(clip);
    const input: string[] = [];
    let audio = false;
    if (clip.kind === 'video') {
      const { stdout } = await run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_type,duration:format=duration', '-of', 'json', file]);
      const info = JSON.parse(stdout);
      const video = info.streams.find((s: { codec_type: string }) => s.codec_type === 'video');
      const total = Number(video?.duration ?? info.format.duration);
      if (!video || !Number.isFinite(total) || clip.end > total + 0.001) throw new Error('所选时间超出视频长度，请重新截取');
      audio = info.streams.some((s: { codec_type: string }) => s.codec_type === 'audio');
      input.push('-ss', String(clip.start), '-t', String(duration), '-i', file);
    } else {
      const png = 'original-' + i + '.png';
      await run(['magick', file + '[0]', '-auto-orient', '-resize', '2160x3840>', png]);
      input.push('-loop', '1', '-framerate', '30', '-i', png);
    }
    if (!audio) input.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    const output = 'original-' + i + '.mp4';
    await run(['ffmpeg', '-y', '-v', 'error', ...input, '-map', '0:v:0', '-map', audio ? '0:a:0' : '1:a:0',
      '-t', String(duration), '-vf', 'fps=30,' + scale(size.width, clip.sentence == null ? size.height : size.inset), '-af', 'apad', ...encode, output]);
    const frames = await run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=nb_frames', '-of', 'csv=p=0', output]);
    if (Number(frames.stdout) !== Math.round(duration * 30)) throw new Error('原片截取不完整，请重新选择起止点');
  }
}

// Keep the renderer's build immutable. QC reads the assembled movie, including the original footage.
export async function assemble(root: string, build: string, movie: string, manifest: {
  duration: number; segments: { id: string; t0: number; dur: number }[];
}, opening: Original[], signal: AbortSignal, inserts: ReturnType<typeof locateInserts> = []) {
  const dir = mkdtempSync(join(build, 'assembled-'));
  const inputs = [...opening.map((_, i) => join(root, 'original-' + i + '.mp4')), movie];
  // Composite only above the caption band. Inline footage never contributes sound.
  const body = opening.length;
  const graph: string[] = [];
  let picture = '[' + body + ':v]';
  for (const [i, { clip, shot }] of inserts.entries()) {
    const { t0, dur } = manifest.segments[shot];
    const first = Math.round(t0 * 30), frames = Math.round(dur * 30);
    inputs.push(join(root, 'original-' + (body + i) + '.mp4'));
    graph.push(`[${body + 1 + i}:v]setpts=(PTS-STARTPTS)*${dur / clipDuration(clip)},fps=30,tpad=stop_mode=clone:stop=${frames},trim=end_frame=${frames},setpts=PTS+${first}[cut${i}]`);
    graph.push(`${picture}[cut${i}]overlay=enable='between(n,${first},${first + frames - 1})':eof_action=pass[placed${i}]`);
    picture = '[placed' + i + ']';
  }
  if (body) {
    const parts = inputs.slice(0, body + 1);
    const filter = parts.map((_, i) => (i === body ? picture : '[' + i + ':v]') + `fps=30,setsar=1,setpts=PTS-STARTPTS[v${i}];` +
    `[${i}:a]aresample=48000,atrim=duration=${i < opening.length ? clipDuration(opening[i]) : manifest.duration},asetpts=PTS-STARTPTS[a${i}];`).join('')
    + parts.map((_, i) => `[v${i}][a${i}]`).join('') + `concat=n=${parts.length}:v=1:a=1[v][a]`;
    graph.push(filter);
  }
  await runCommand(['ffmpeg', '-v', 'error', ...inputs.flatMap(file => ['-i', file]), '-filter_complex', graph.join(';'),
    '-map', body ? '[v]' : picture, '-map', body ? '[a]' : '0:a', ...(body ? encode : [...videoEncode, '-c:a', 'copy']), '-movflags', '+faststart', 'film.mp4'], dir, 600000, undefined, signal);
  let offset = 0;
  const originals = opening.map((clip, i) => {
    const dur = clipDuration(clip), t0 = offset;
    offset += dur;
    return { id: 'original_' + i, t0, dur, voice: [] };
  });
  const segments = [...originals, ...manifest.segments.map(s => ({ ...s, t0: s.t0 + offset }))];
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ ...manifest, duration: manifest.duration + offset, segments }));
  return dir;
}
