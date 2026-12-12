import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from '../agents/run';
import { HttpError } from '../http/router';
import { probeDuration, renderEdit } from '../media/render';
import { workDir } from '../paths';
import { stores } from '../store';
import type { AssetTarget, Segment, Version, Work } from '../types';
import { macVoices } from './narrate';
import { enqueue } from './jobs';
import { addVersion, materialFiles, renderVersion, versionTake, withDefaults } from './produce';
import { formats } from '../filmFormat';
import { makeMotion, motionRequest, motionSample } from './motion';
import { prepareOpening } from './opening';

export function assetTarget(v: Version, s: Segment, overlayIndex?: number): AssetTarget | undefined {
  const segmentId = s.id;
  if (v.motion) {
    if (!s.original) return { segmentId, action: 'shot' };
    if (s.original.kind === 'image') return { segmentId, materialId: s.original.materialId, action: 'image' };
    return;
  }
  if (!s.overlays.length && overlayIndex === undefined) return { segmentId, action: 'add' };
  const index = overlayIndex ?? (s.overlays.length === 1 ? 0 : -1);
  const link = s.overlays[index];
  if (link) return { segmentId, overlayIndex: index, materialId: link.materialId, action: 'image' };
}

// Keep the original take's clock: trims and later revisions still refer to its timestamps.
async function dubTake(w: Work, name: string, out: string, signal: AbortSignal, log: ((s: string) => void) | 'sample') {
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-dub-'));
  const run = (args: string[]) => runCommand(args, dir, 180000, undefined, signal);
  try {
    const sample = log === 'sample';
    const lines = sample ? w.transcript!.slice(0, 2) : w.transcript!;
    const files = [];
    for (const [i, line] of lines.entries()) {
      if (!sample) log('制作 · 正在配音 ' + (i + 1) + '/' + lines.length);
      writeFileSync(join(dir, 'line.txt'), line.text.replace(/\[\[|\]\]/g, ''));
      await run(['say', '-v', name, '-f', 'line.txt', '-o', i + '.aiff']);
      const seconds = line.end - line.start;
      const ratio = await probeDuration(join(dir, i + '.aiff')) / seconds;
      if (!(ratio > 0 && ratio <= 3)) throw new Error('新配音时长不匹配，请选择其他声音');
      const filter = 'atempo=' + Math.max(.5, ratio) + ',aresample=48000,apad,atrim=duration=' + seconds;
      await run(['ffmpeg', '-v', 'error', '-i', i + '.aiff', '-af', filter, i + '.wav']);
      files.push("file '" + i + ".wav'");
    }
    writeFileSync(join(dir, 'audio.txt'), files.join('\n'));
    if (sample) {
      await run(['ffmpeg', '-v', 'error', '-f', 'concat', '-i', 'audio.txt', '-t', '10', '-c:a', 'aac', out]);
      return;
    }
    await run(['ffmpeg', '-y', '-v', 'error', '-i', w.takeFile!, '-f', 'concat', '-i', 'audio.txt',
      '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'aac', out]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

type Request = { segmentId?: string; overlayIndex?: number; materialId?: string; voice?: string };

function planAsset(w: Work, v: Version, input: Request) {
  if (v.n !== w.currentVersion) throw new HttpError(409, '只能修改当前版本，请刷新后再试');
  const edit = structuredClone(v.edit);
  const shot = edit.segments.find(s => s.id === input?.segmentId);
  const voice = macVoices.find(x => x.id === input?.voice);
  const motion = v.motion;
  let note: string;
  if (input?.voice !== undefined) {
    if (!voice || input.segmentId !== undefined || input.materialId !== undefined ||
      voice.id === (motion?.voice ?? v.dub?.voice ?? 'mac')) throw new HttpError(400, '请选择另一种配音');
    if (!motion && (!w.takeFile?.endsWith('/narration.mp4') || !w.transcript?.length))
      throw new HttpError(400, '仅支持更换合成旁白');
    note = '更换配音 · ' + voice.title;
  } else {
    const mid = input?.materialId;
    const m = typeof mid === 'string' && stores.materials.get(mid);
    if (!m || m.projectId !== w.projectId || !['photo', 'screenshot'].includes(m.kind) || !materialFiles(w.projectId).has(m.id))
      throw new HttpError(400, '请选择本项目中可用的照片或截图');
    if (!shot || (input.overlayIndex !== undefined && (!Number.isSafeInteger(input.overlayIndex) || input.overlayIndex < 0)))
      throw new HttpError(400, '请选择有效镜头');
    const target = assetTarget(v, shot, input.overlayIndex);
    if (!target || target.action === 'shot' || m.id === target.materialId)
      throw new HttpError(400, '请为该位置选择不同的图片');
    if (shot.original) shot.original.materialId = m.id;
    else if (target.overlayIndex != null) shot.overlays[target.overlayIndex].materialId = m.id;
    else shot.overlays.push({ materialId: m.id, layout: 'full', from: 0, to: shot.src.end - shot.src.start });
    shot.by = { agent: 'manual' };
    note = '第 ' + (edit.segments.indexOf(shot) + 1) + ' 段 · ' + (target.action === 'add' ? '添加图片' : '替换画面');
  }
  if (motion) {
    const clips = edit.segments.flatMap(s => s.original ?? []);
    const request = motionRequest(w, { versionN: v.n, images: motion.images, direction: motion.direction,
      voice: voice?.id ?? motion.voice, opening: clips.filter(c => c.sentence == null), inserts: clips.filter(c => c.sentence != null) });
    const options = { ...request,
      asset: { version: v.n, note, segmentId: shot?.id } };
    return { edit, shot, voice, note, options };
  }
  if (!w.takeFile) throw new HttpError(409, '没有原片');
  return { edit, shot, voice, note };
}

export async function previewAsset(w: Work, v: Version, input: Request, signal: AbortSignal) {
  const { edit, shot, voice } = planAsset(w, v, input);
  const dir = mkdtempSync(join(tmpdir(), 'shizhen-sample-'));
  const outPath = join(dir, voice ? 'sample.m4a' : 'sample.mp4');
  try {
    if (voice) {
      if (v.motion) await motionSample(v, voice.name, dir, signal);
      else await dubTake(w, voice.name, outPath, signal, 'sample');
    } else if (shot?.original) {
      // The existing mix and caption band are authoritative for an inserted image.
      if (!v.video) throw new HttpError(404, '没有找到原版视频');
      await prepareOpening(dir, [shot.original], materialFiles(w.projectId), signal, 0, formats[v.motion?.ratio ?? '9:16']);
      const { start, end } = shot.src;
      await runCommand(['ffmpeg', '-v', 'error', '-ss', String(start), '-i', v.video, '-i', 'original-0.mp4',
        '-filter_complex', '[0:v][1:v]overlay=eof_action=repeat[v]', '-map', '[v]', '-map', '0:a?',
        '-t', String(end - start), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac', '-movflags', '+faststart', outPath], dir, 120000, undefined, signal);
    } else if (shot) {
      await renderEdit({ edit, title: w.title, narrated: w.takeFile?.endsWith('/narration.mp4'),
        takePath: versionTake(w, v.dub), clipIndex: edit.segments.indexOf(shot),
        materials: materialFiles(w.projectId), signal, outPath });
    }
    signal.throwIfAborted();
    if (stores.works.get(w.id)?.currentVersion !== v.n) throw new HttpError(409, '版本已变化，请重新预览');
    return { bytes: readFileSync(outPath), type: voice ? 'audio/mp4' : 'video/mp4' };
  } catch (e) {
    if (e instanceof HttpError || signal.aborted) throw e;
    throw new HttpError(422, voice ? '试听生成失败，请检查 Mac 语音或换个音色' : '片段预览失败，请检查原片或换张图片');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export function editAsset(w: Work, v: Version, input: Request) {
  const { edit, shot, voice, note, options } = planAsset(w, v, input);
  const refs = { workId: w.id, videoAction: 'asset' as const };
  if (options) {
    return enqueue('produce', refs, (log, signal, jobId) => makeMotion(w.id, options, jobId, log, false, signal));
  }
  const n = Math.max(...w.versions.map(x => x.n)) + 1;
  const dub = voice ? { n, voice: voice.id, title: voice.title } : v.dub;
  return enqueue('produce', refs, async (log, signal) => {
    try {
      if (voice) await dubTake(w, voice.name, versionTake(w, dub), signal, log);
      log('制作 · 正在合成新版本');
      const video = await renderVersion(w, n, edit, withDefaults({ signal }), dub);
      signal.throwIfAborted();
      if (stores.works.get(w.id)?.currentVersion !== v.n) throw new Error('版本已切换，未覆盖当前作品');
      addVersion(w.id, { n, parent: v.n, createdAt: new Date().toISOString(), edit, dub, video,
        by: { agent: 'manual' }, note, changedSegmentIds: shot ? [shot.id] : edit.segments.map(s => s.id) });
    } catch (e) {
      rmSync(join(workDir(w.id), 'v' + n + '.mp4'), { force: true });
      if (voice) rmSync(versionTake(w, dub), { force: true });
      throw signal.aborted ? signal.reason : e;
    }
  });
}
