import { existsSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runCommand } from '../agents/run';
import { emit } from '../events';
import { HttpError } from '../http/router';
import { startSpeech } from '../media/speech';
import { compareFilm } from '../media/compare';
import { probeMovie } from '../media/render';
import { currentPackage } from '../publish/publish';
import { workDir } from '../paths';
import { stores, transaction } from '../store';
import type { Version, Work } from '../types';
import { enqueue } from './jobs';

export function hasShots(v: Version) {
  // Earlier Agent deliveries used these IDs exclusively for validated shots.json rows.
  const rows = v.edit.segments;
  return !!v.video && !v.motion && !v.dub && rows.length > 0 &&
    (v.shotBased ?? ['codex', 'claude', 'bp'].includes(v.by.agent)) &&
    rows.every(({ id, src }, i) => id === 'shot-' + (i + 1) && src.start === (rows[i - 1]?.src.end ?? 0) &&
      Number.isFinite(src.end) && src.end > src.start);
}

export function selectedShots(w: Work, input: { versionN?: number; picks?: unknown }) {
  const base = w.versions.find(v => v.n === w.currentVersion);
  if (!base || base.n !== input?.versionN) throw new HttpError(409, '版本已变化，请重新选段');
  const picks = input.picks;
  if (!hasShots(base) || !Array.isArray(picks) || picks.length !== base.edit.segments.length)
    throw new HttpError(400, '请按当前分段逐段选择有分镜记录的版本');
  const sources = picks.map((n, i) => {
    const v = w.versions.find(v => v.n === n);
    if (!v || !hasShots(v) || !v.edit.segments[i] || !existsSync(v.video!))
      throw new HttpError(400, '第 ' + (i + 1) + ' 段缺少有效分镜或视频');
    return v;
  });
  if (new Set(picks).size < 2) throw new HttpError(400, '请选择至少两个版本，或直接使用已有版本');
  return { base, sources };
}

async function render(base: Version, sources: Version[], file: string, signal: AbortSignal) {
  const inputs = [...new Set(sources)];
  const run = async (args: string[]) => (await runCommand(args, dirname(file), 600000, undefined, signal)).stdout;
  const tracks = await Promise.all(inputs.map(async v => {
    const { streams } = JSON.parse(await run(['ffprobe', '-v', 'error', '-show_entries',
      'stream=codec_type,width,height,avg_frame_rate', '-of', 'json', v.video!]));
    const video = streams.find((s: { codec_type: string }) => s.codec_type === 'video');
    const audio = streams.some((s: { codec_type: string }) => s.codec_type === 'audio');
    return { ...video, audio: audio ? await run(['ffmpeg', '-v', 'error', '-i', v.video!, '-map', '0:a:0',
      '-af', 'aresample=48000:async=1:first_pts=0', '-ac', '2', '-f', 'hash', '-']) : null };
  }));
  const layout = tracks[Math.max(0, inputs.indexOf(base))];
  const { width, height, avg_frame_rate: rate } = layout;
  const [a, b] = rate.split('/').map(Number);
  const fps = a / b;
  if (!Number.isFinite(fps) || fps <= 0) throw Error('无法读取原片帧率');
  const sound = tracks.some(t => t.audio);
  const shared = tracks.every(t => t.audio === tracks[0].audio) && sources.every((v, i) => {
    const row = v.edit.segments[i].src;
    return !i || sources[i - 1].edit.segments[i - 1].src.end === row.start;
  });
  const filters: string[] = [];
  let time = 0, frame = 0;
  const segments = sources.map((v, i) => {
    const input = inputs.indexOf(v);
    const shot = v.edit.segments[i];
    const { start, end } = shot.src;
    // Round cumulative boundaries once, never accumulate one frame of drift per cut.
    time += end - start;
    const next = Math.round(time * fps);
    if (next <= frame) throw Error('第 ' + (i + 1) + ' 段不足一帧，无法拼接');
    const src = { start: frame / fps, end: next / fps };
    filters.push('[' + input + ':v:0]trim=start=' + start + ':end=' + end + ',setpts=PTS-STARTPTS,' +
      'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease:force_divisible_by=2,' +
      'pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,' +
      'tpad=stop_mode=clone:stop_duration=0.15,fps=' + rate + ',trim=end_frame=' + (next - frame) + '[v' + i + ']');
    if (sound && !shared) {
      const samples = Math.round(src.end * 48000) - Math.round(src.start * 48000);
      const fade = Math.min(480, Math.floor(samples / 2));
      const audio = tracks[input].audio ? '[' + input + ':a:0]aresample=48000:async=1:first_pts=0,' +
        'aformat=channel_layouts=stereo,atrim=start_sample=' + Math.round(start * 48000) + ':end_sample=' + Math.round(end * 48000) +
        ',asetpts=PTS-STARTPTS,apad' : 'anullsrc=r=48000:cl=stereo';
      filters.push(audio + ',atrim=end_sample=' + samples +
        (i && sources[i - 1] !== v ? ',afade=t=in:ss=0:ns=' + fade : '') +
        (i + 1 < sources.length && sources[i + 1] !== v ? ',afade=t=out:ss=' + (samples - fade) + ':ns=' + fade : '') +
        '[a' + i + ']');
    }
    frame = next;
    return { ...shot, src };
  });
  const labels = (kind: string) => sources.map((_, i) => '[' + kind + i + ']').join('');
  filters.push(labels('v') + 'concat=n=' + sources.length + ':v=1:a=0[v]');
  if (sound) filters.push(shared
    ? '[0:a:0]aresample=48000:async=1:first_pts=0,apad,atrim=end_sample=' + Math.round(frame / fps * 48000) + '[a]'
    : labels('a') + 'concat=n=' + sources.length + ':v=0:a=1[a]');
  await run(['ffmpeg', '-v', 'error', '-xerror', '-n', ...inputs.flatMap(v => ['-i', v.video!]),
    '-filter_complex', filters.join(';'), '-map', '[v]', '-c:v', 'libx264', '-crf', '15', '-preset', 'veryfast',
    ...(sound ? ['-map', '[a]', '-c:a', 'aac', '-b:a', '192k'] : []), '-movflags', '+faststart', file]);
  const movie = await probeMovie(file, signal);
  if (Math.abs(movie.duration - frame / fps) > .025) throw Error('拼接时长与分镜不符，请检查源视频');
  return { segments, aspectRatio: movie.aspectRatio };
}

export function spliceFilm(w: Work, input: Parameters<typeof selectedShots>[1]) {
  const { base, sources } = selectedShots(w, input);
  return enqueue('produce', { workId: w.id, projectId: w.projectId, videoAction: 'splice' }, async (log, signal, jobId) => {
    const n = w.versions.at(-1)!.n + 1;
    const video = join(workDir(w.id), 'v' + n + '-' + jobId + '.mp4');
    try {
      log('正在拼接画面和声音');
      const { segments, aspectRatio } = await render(base, sources, video, signal);
      log('正在核对拼接结果');
      for (const shot of segments) { delete shot.speech; shot.speechPending = true; }
      const changes = await compareFilm(base, video, segments, [], signal);
      signal.throwIfAborted();
      const pickedFrom = sources.map(v => v.n);
      const materialIds = [...new Set(sources.flatMap(v => v.materialIds ?? []))];
      transaction(() => {
        if (stores.works.get(w.id)?.currentVersion !== base.n) throw Error('作品已切换，未覆盖旧版');
        const copy = currentPackage(w) ?? base.publish ?? sources.find(v => v.publish)?.publish;
        const publish = copy && { title: copy.title, body: copy.body, tags: copy.tags };
        stores.works.appendVersion(w.id, { n, parent: base.n, video, aspectRatio, shotBased: true, pickedFrom, publish, inheritedPublish: !!publish,
          by: { agent: 'manual' }, edit: { segments }, createdAt: new Date().toISOString(), materialIds, ...changes,
          note: '挑段拼版 · ' + pickedFrom.map((v, i) => '第 ' + (i + 1) + ' 段 v' + v).join('、') });
        stores.works.update(w.id, item => ({ ...item, materialIds }));
      });
      startSpeech(w.id, n, video, segments);
    } catch (e) {
      rmSync(video, { force: true });
      throw e;
    }
    emit({ type: 'work', id: w.id });
    return { resultWorkId: w.id };
  });
}
