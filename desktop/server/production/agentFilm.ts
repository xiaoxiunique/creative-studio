import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { getAgent, runCommand } from '../agents/registry';
import { database } from '../db';
import { emit } from '../events';
import { creativeSpace } from '../freeplay';
import { HttpError } from '../http/router';
import { newId } from '../ids';
import { materialPath } from '../materials';
import { fingerprint } from '../media/footage';
import { probeDuration, probeMovie } from '../media/render';
import { workDir } from '../paths';
import { resolveMentions, snapshot } from '../reviewChat';
import { frameAt, frameMention } from '../reviewMentions';
import { stores, transaction } from '../store';
import type { Topic, Version, Work } from '../types';
import { enqueue } from './jobs';

type Shot = { start: number; end: number; description: string };
type Request = { message: string; versionN?: number; materialIds?: string[]; mentions?: string[]; at?: number; shot?: number };
const engine = resolve(import.meta.dir, '../../../engine');
const json = (path: string, data: unknown) => writeFileSync(path, JSON.stringify(data, null, 2));

function materials(projectId: string, ids: string[]) {
  if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw new HttpError(400, '请选择素材');
  return [...new Set(ids)].map(id => {
    const m = stores.materials.get(id);
    if (!m || m.projectId !== projectId || (m.file && !existsSync(materialPath(m)))) throw new HttpError(400, '素材缺失或不属于当前项目');
    return m;
  });
}

export async function stageMaterials(root: string, projectId: string, ids: string[], signal?: AbortSignal) {
  const items = materials(projectId, ids);
  const dir = join(root, 'materials');
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir);
  const index = [];
  for (const m of items) {
    signal?.throwIfAborted();
    const name = m.file ? basename(m.file) : m.id + '.txt';
    const path = join(dir, name);
    if (m.file) await copyFile(materialPath(m), path, constants.COPYFILE_FICLONE);
    else writeFileSync(path, m.text ?? '');
    const scan = m.file && database().query<{ data: string }, [string, string]>(
      'SELECT data FROM material_scans WHERE material_id=? AND fingerprint=?').get(m.id, fingerprint(m));
    const duration = m.file && ['voice', 'video'].includes(m.kind) ? await probeDuration(path, signal) : null;
    index.push({ id: m.id, file: 'materials/' + name, filename: m.filename ?? name, kind: m.kind, duration, capturedAt: m.capturedAt,
      text: m.text, transcript: ['voice', 'video'].includes(m.kind) ? m.text : undefined,
      vision: scan ? JSON.parse(scan.data) : undefined });
  }
  json(join(dir, 'index.json'), index);
}

export function checkShots(input: unknown, duration: number): Shot[] {
  const shots = Array.isArray(input) ? input : (input as { shots?: unknown })?.shots;
  if (!Array.isArray(shots) || !shots.length) throw Error('shots.json 需要非空的片段数组');
  let cursor = 0;
  const result = shots.map((s, i) => {
    if (!Number.isFinite(s?.start) || !Number.isFinite(s.end) || s.start < 0 || Math.abs(s.start - cursor) > .001 ||
        s.end <= cursor || s.end <= s.start || typeof s.description !== 'string' || !s.description.trim())
      throw Error('shots.json 第 ' + (i + 1) + ' 段的起止时间不连续或缺少描述');
    const shot = { start: cursor, end: s.end, description: s.description.trim() };
    cursor = s.end;
    return shot;
  });
  if (!Number.isFinite(duration) || Math.abs(duration - cursor) > .1 || duration <= result.at(-1)!.start)
    throw Error('shots.json 的片尾与 video.mp4 时长不符');
  result.at(-1)!.end = duration;
  return result;
}

export async function delivery(out: string, signal?: AbortSignal) {
  const video = join(out, 'video.mp4'), manifest = join(out, 'shots.json');
  for (const file of [video, manifest]) {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!lstatSync(out, { throwIfNoEntry: false })?.isDirectory() || !stat?.isFile() || !stat.size)
      throw Error('未交付有效的 out/' + basename(file));
  }
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(manifest, 'utf8')); }
  catch { throw Error('out/shots.json 不是有效的 JSON'); }
  let duration: number, aspectRatio: string;
  try {
    ({ duration, aspectRatio } = await probeMovie(video, signal));
    await runCommand(['ffmpeg', '-v', 'error', '-xerror', '-protocol_whitelist', 'file', '-i', video, '-map', '0:v:0', '-map', '0:a?', '-f', 'null', '-'],
      out, 600000, undefined, signal);
  } catch {
    signal?.throwIfAborted();
    throw Error('out/video.mp4 损坏、缺少画面或无法解码');
  }
  return { video, aspectRatio, shots: checkShots(raw, duration) };
}

function setup(id: string) {
  const root = join(workDir(id), 'agent');
  mkdirSync(root, { recursive: true });
  if (!lstatSync(root).isDirectory()) throw Error('作品目录无效');
  for (const name of ['lib', 'tools', 'assets', 'kits', 'creation-voices.json']) {
    if (!existsSync(join(root, name))) cpSync(join(engine, name), join(root, name), { recursive: true });
  }
  if (!existsSync(join(root, 'node_modules'))) symlinkSync(join(engine, 'node_modules'), join(root, 'node_modules'), 'dir');
  for (const name of ['AGENTS.md', 'fish.mjs', 'request.json', 'readFrames.swift']) rmSync(join(root, name), { force: true });
  copyFileSync(join(engine, 'AGENTS.md'), join(root, 'AGENTS.md'));
  copyFileSync(join(import.meta.dir, '../media/readFrames.swift'), join(root, 'readFrames.swift'));
  // Load credentials in the synthesis process only; never stage .env in a work directory.
  const args = [process.execPath, '--no-env-file', join(engine, 'tools/fish-tts.mjs')];
  writeFileSync(join(root, 'fish.mjs'), `const child = Bun.spawn([...${JSON.stringify(args)}, ...process.argv.slice(2)], { stdout: 'inherit', stderr: 'inherit' });
process.exit(await child.exited);
`);
  for (const name of ['previous', 'out']) {
    rmSync(join(root, name), { recursive: true, force: true });
    mkdirSync(join(root, name));
  }
  return root;
}

export function startFilm(projectId: string, brief: string, ids: string[], topic?: Topic) {
  const p = creativeSpace(projectId);
  if (!p) throw new HttpError(404, '未找到项目');
  if (typeof brief !== 'string' || !brief.trim() || brief.length > 2000) throw new HttpError(400, '请用 1–2000 字描述视频');
  const materialIds = materials(projectId, ids).map(m => m.id);
  const w: Work = { id: newId('wrk'), title: [...brief.trim()].slice(0, 36).join(''), projectId, topicId: topic?.id ?? null,
    script: brief.trim(), materialIds, takeFile: null, transcript: null, currentVersion: null, versions: [], comments: [],
    createdAt: new Date().toISOString() };
  transaction(() => {
    stores.works.put(w);
    if (topic) stores.topics.put({ ...topic, status: 'used' });
  });
  if (topic) emit({ type: 'topic', id: topic.id });
  emit({ type: 'work', id: w.id });
  return continueFilm(w, { message: w.script, materialIds });
}

export function continueFilm(w: Work, input: Request) {
  if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 2000)
    throw new HttpError(400, '请输入 1–2000 字的想法');
  if ((input.versionN ?? null) !== w.currentVersion) throw new HttpError(409, '作品已更新，请打开当前版本');
  if (stores.jobs.active().some(j => j.workId === w.id)) throw new HttpError(409, '正在制作，请稍后再试');
  const base = w.versions.find(v => v.n === w.currentVersion);
  const refs = base ? resolveMentions(w, base, input.mentions ?? []) : [];
  const { at, shot } = input;
  if (!base && (input.mentions?.length || at != null || shot != null)) throw new HttpError(400, '还没有可引用的成片');
  if (base && shot != null && (!Number.isInteger(shot) || !base.edit.segments[shot - 1]))
    throw new HttpError(400, '引用片段不存在');
  if (base && at != null) {
    const duration = base.edit.segments.reduce((t, s) => t + s.src.end - s.src.start, 0);
    if (!Number.isFinite(at) || at < 0 || at > duration + .001)
      throw new HttpError(400, '引用时间超出视频');
    if (!refs.length) refs.push(frameMention(Math.round(frameAt(at, duration) * 1000 / 30)));
  }
  const extra = materials(w.projectId, input.materialIds ?? []).map(m => m.id);
  const ids = [...new Set([...(w.materialIds ?? stores.topics.get(w.topicId ?? '')?.materialIds ?? []),
    ...(base?.motion?.images ?? []), ...extra])];
  if (base && (!base.video || !existsSync(base.video))) throw new HttpError(409, '找不到当前成片，无法继续修改');
  const project = creativeSpace(w.projectId);
  if (!project) throw new HttpError(404, '未找到项目');
  const by = project.settings.production;
  return enqueue('produce', { workId: w.id, projectId: w.projectId, videoAction: 'film' }, async (log, signal) => {
    const root = setup(w.id);
    log('正在整理 ' + ids.length + ' 份素材');
    await stageMaterials(root, w.projectId, ids, signal);
    signal.throwIfAborted();
    const timeline: Shot[] = [];
    if (base?.video) {
      await copyFile(base.video, join(root, 'previous/video.mp4'), constants.COPYFILE_FICLONE);
      let cursor = 0;
      base.edit.segments.forEach((s, i) => {
        const start = cursor;
        cursor += s.src.end - s.src.start;
        timeline.push({ start, end: cursor, description: s.caption || base.motion?.visuals[i] || '第 ' + (i + 1) + ' 段' });
      });
      json(join(root, 'previous/shots.json'), timeline);
    }
    const references = [];
    if (base) for (const [i, ref] of refs.entries()) {
      signal.throwIfAborted();
      const file = await snapshot(w, base, ref, join(root, 'previous'), i);
      const time = ref.at;
      const segment = time == null ? undefined : timeline.find(s => s.start <= time && time < s.end);
      references.push({ ...ref, segment, file: file && 'previous/' + file });
    }
    const history = stores.works.conversation(w.id);
    json(join(root, 'request.json'), { message: input.message, at, shot, references, added: extra,
      brief: w.creation?.brief ?? w.script, baseVersion: w.currentVersion, history, comments: w.comments,
      project: { destination: project.settings.destination, goal: project.settings.goal, audience: project.settings.audience, avoid: project.settings.avoid } });
    log('正在制作视频 · ' + by.agent);
    signal.throwIfAborted();
    const result = await getAgent(by).run({ cwd: root, model: by.model, signal, allowCommands: true, timeoutMs: 30 * 60_000,
      prompt: '你是这条作品的创作搭档。请在本目录实际完成视频，读 AGENTS.md 和 request.json。素材索引在 materials/index.json。'
        + (base ? '本次以 previous/ 为准，局部修改请保留未指定的画面和声音。' : '')
        + '请交付 out/video.mp4 和 out/shots.json。最后用简短中文告诉用户做了什么。用户本次说：\n' + input.message })
      .finally(() => {
        if (signal.aborted) {
          rmSync(join(root, 'out'), { recursive: true, force: true });
          mkdirSync(join(root, 'out'));
        }
      });
    signal.throwIfAborted();
    log('正在检查成片');
    const { video, aspectRatio, shots } = await delivery(join(root, 'out'), signal);
    signal.throwIfAborted();
    const n = (w.versions.at(-1)?.n ?? 0) + 1;
    const segments = shots.map(({ start, end, description }, i) => ({
      id: 'shot-' + (i + 1), src: { start, end }, caption: description, overlays: [], by,
    }));
    const version: Version = { n, aspectRatio, parent: w.currentVersion, createdAt: new Date().toISOString(), by, materialIds: ids,
      video: join(workDir(w.id), 'v' + n + '.mp4'), edit: { segments }, note: input.message,
      changedSegmentIds: segments.filter((s, i) => {
        const prev = base?.edit.segments[i];
        return !prev || prev.caption !== s.caption || prev.src.start !== s.src.start || prev.src.end !== s.src.end ||
          refs.some(r => r.at != null && r.at < s.src.end && (r.end ?? r.at + .001) > s.src.start);
      }).map(s => s.id) };
    // A soundtrack or grade can change without different shot descriptions.
    if (base && !version.changedSegmentIds.length) version.changedSegmentIds = segments.map(s => s.id);
    if (stores.works.get(w.id)?.currentVersion !== w.currentVersion) throw Error('作品版本已切换，未覆盖旧片');
    await copyFile(video, version.video!, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    try {
      signal.throwIfAborted();
      transaction(() => {
        stores.works.appendVersion(w.id, version);
        stores.works.update(w.id, item => ({ ...item, materialIds: ids }));
        stores.works.addTurn(w.id, { message: input.message, reply: result.text, versionN: n, at, shot,
          materialIds: extra, mentions: refs });
      });
    } catch (error) {
      rmSync(version.video!, { force: true });
      throw error;
    }
    emit({ type: 'work', id: w.id });
    return { resultWorkId: w.id };
  });
}
