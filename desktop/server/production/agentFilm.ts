import { withoutPaths } from '../titles';
import { constants, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { getAgent, runCommand } from '../agents/registry';
import { projectOverview, withUnderstanding } from '../conversations';
import { emit } from '../events';
import { creativeSpace } from '../freeplay';
import { HttpError } from '../http/router';
import { newId } from '../ids';
import { materialPath } from '../materials';
import { cachedScan } from '../media/footage';
import { probeDuration, probeMovie } from '../media/render';
import { workDir } from '../paths';
import { mentionContext, resolveMentions, snapshot } from '../reviewChat';
import { frameMs, frameMention } from '../reviewMentions';
import { stores, transaction } from '../store';
import type { Job, ProjectReply, Topic, Version, Work } from '../types';
import { startSpeech } from '../media/speech';
import { compareFilm } from '../media/compare';
import { connectStudio } from './live';
import { assistantReply, readEditNotes } from './editNotes';
import { enqueue, resumable } from './jobs';

type Shot = { start: number; end: number; description: string; sourceId?: string; narration?: string; subtitle?: string };
type Request = { batchId?: string; projectHistory?: ProjectReply[]; message: string; versionN?: number; materialIds?: string[]; mentions?: string[]; at?: number; shot?: number };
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

function materialEntry(m: ReturnType<typeof materials>[number], name: string, duration: number | null) {
  return { id: m.id, file: 'materials/' + name, filename: m.filename ?? name,
    kind: m.file && m.kind === 'note' ? 'document' : m.kind, duration, capturedAt: m.capturedAt,
    understanding: m.understanding, understandingError: m.understandingError,
    text: m.understanding ? undefined : m.text,
    transcript: !m.understanding && ['voice', 'video'].includes(m.kind) ? m.text : undefined,
    vision: m.understanding ? undefined : cachedScan(m) };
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
    const duration = m.file && ['voice', 'video'].includes(m.kind) ? await probeDuration(path, signal) : null;
    if (duration != null && Number.isFinite(duration) && duration > 0 && duration !== m.duration) {
      stores.materials.update(m.id, current => ({ ...current, duration }));
      emit({ type: 'material', id: m.id });
    }
    index.push(materialEntry(m, name, duration));
  }
  json(join(dir, 'index.json'), index);
}

// Install all files before making their references visible to a running agent.
function appendFiles(root: string, projectId: string, selected: string[], deliver: (files: string[]) => void) {
  const dir = join(root, 'materials');
  const index = join(dir, 'index.json');
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory() ||
      !lstatSync(index, { throwIfNoEntry: false })?.isFile())
    throw new HttpError(409, '素材还未就绪，请稍后重新确认');
  const old = readFileSync(index);
  const entries: ReturnType<typeof materialEntry>[] = JSON.parse(old.toString());
  const batch = materials(projectId, selected).map(m => {
    if (m.file ? !lstatSync(materialPath(m)).isFile() : !m.text?.trim()) throw new HttpError(400, '请附加素材文件，文字请直接发送');
    return { m, name: m.file ? basename(m.file) : m.id + '.txt' };
  });
  const added: string[] = [];
  const tmp = join(dir, crypto.randomUUID());
  let installed = false;
  try {
    const paths = batch.map(({ m, name }) => {
      const existing = entries.findIndex(e => e.id === m.id);
      const prior = entries[existing];
      if (prior && !m.file && !m.understanding && prior.text === m.text) return prior.file;
      if (prior && !m.file) name = m.id + '-' + crypto.randomUUID() + '.txt';
      if (!prior || !m.file) {
        const dest = join(dir, name);
        if (!m.file) writeFileSync(dest, m.text!, { flag: 'wx' });
        else copyFileSync(materialPath(m), dest, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
        added.push(dest);
      }
      const entry = materialEntry(m, name, prior?.duration ?? null);
      if (prior) entries[existing] = entry;
      else entries.push(entry);
      return entry.file;
    });
    writeFileSync(tmp, JSON.stringify(entries, null, 2), { flag: 'wx' });
    renameSync(tmp, index);
    installed = true;
    deliver(paths);
  } catch (error) {
    for (const path of added) rmSync(path, { force: true });
    if (installed) {
      writeFileSync(tmp, old, { flag: 'wx' });
      renameSync(tmp, index);
    }
    throw error;
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function checkShots(input: unknown, duration: number): Shot[] {
  const shots = Array.isArray(input) ? input : (input as { shots?: unknown })?.shots;
  if (!Array.isArray(shots) || !shots.length) throw Error('shots.json 需要非空的片段数组');
  let cursor = 0;
  const result = shots.map((s, i) => {
    if (!Number.isFinite(s?.start) || !Number.isFinite(s.end) || s.start < 0 || Math.abs(s.start - cursor) > .001 ||
        s.end <= cursor || s.end <= s.start || typeof s.description !== 'string' || !s.description.trim())
      throw Error('shots.json 第 ' + (i + 1) + ' 段的起止时间不连续或缺少描述');
    const shot = { start: cursor, end: s.end, description: s.description.trim(),
      ...(typeof s.sourceId === 'string' && s.sourceId.length <= 100 && { sourceId: s.sourceId }),
      ...(typeof s.narration === 'string' && { narration: s.narration.trim() }),
      ...(typeof s.subtitle === 'string' && { subtitle: s.subtitle.trim() }) };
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
  for (const name of ['AGENTS.md', 'studio.mjs', 'fish.mjs', 'request.json', 'readFrames.swift']) rmSync(join(root, name), { force: true });
  copyFileSync(join(engine, 'studio.mjs'), join(root, 'studio.mjs'));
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

const TITLE_PREFIXES = ['麻烦帮我做一条', '帮我做一条', '帮我做一个', '帮我做一期', '帮我制作一个', '帮我制作一条',
  '帮我剪一条', '帮我剪一个', '帮忙做一条', '帮忙做一个', '给我做一条', '给我做一个', '我要做一条', '我要做一个',
  '我想剪一条', '我想做一个', '我想做一条', '我想要一条', '请帮我做', '请帮我剪', '请帮我', '做一条', '做一个',
  '做一期', '做一支', '制作一条', '制作一个', '剪一条', '剪一个', '生成一条', '生成一个', '帮我做', '帮忙做', '帮我'];

/** 开工时就用需求的第一句当短标题，避免作品一直叫「未命名作品」。 */
export function filmTitle(brief: string): string {
  const sentence = withoutPaths(brief).split(/[。！？!?\n；;]/)[0]?.replace(/[，,、：:]+$/, '').trim() ?? '';
  let text = sentence;
  for (let round = 0; round < 3; round++) {
    const prefix = TITLE_PREFIXES.find(item => text.startsWith(item));
    if (!prefix) break;
    text = text.slice(prefix.length).replace(/^[，,、：:\s]+/, '').trim();
  }
  if (!text) text = sentence || brief.trim();
  return [...text].slice(0, 16).join('') || '未命名作品';
}

/** title.txt 只覆盖自动标题；用户改过的标题保持不动。 */
export function keepTitle(work: Pick<Work, 'title' | 'autoTitle'>, title: string) {
  return title && work.title === (work.autoTitle ?? '未命名作品') ? title : work.title;
}

export function restartFilmJob(job: Job): boolean {
  if (!resumable(job) || !job.workId || !job.request) return false;
  const w = stores.works.get(job.workId);
  if (!w || stores.jobs.active().some(j => j.workId === w.id)) return false;
  continueFilm(w, { ...job.request, batchId: job.batchId, versionN: w.currentVersion ?? undefined });
  return true;
}

export function startFilm(projectId: string, brief: string, ids: string[], topic?: Topic, projectHistory?: ProjectReply[],
  conversationId?: string) {
  const p = creativeSpace(projectId);
  if (!p) throw new HttpError(404, '未找到项目');
  if (typeof brief !== 'string' || !brief.trim()) throw new HttpError(400, '请描述想制作的视频');
  const materialIds = materials(projectId, ids).map(m => m.id);
  const title = filmTitle(brief);
  const w: Work = { id: newId('wrk'), title, autoTitle: title, projectId, topicId: topic?.id ?? null,
    script: brief.trim(), materialIds, takeFile: null, transcript: null, currentVersion: null, versions: [], comments: [],
    conversationId: conversationId ?? null, createdAt: new Date().toISOString() };
  transaction(() => {
    stores.works.put(w);
    if (topic) stores.topics.put({ ...topic, status: 'used' });
  });
  if (topic) emit({ type: 'topic', id: topic.id });
  emit({ type: 'work', id: w.id });
  return continueFilm(w, { message: w.script, materialIds, projectHistory });
}

export function continueFilm(w: Work, input: Request) {
  if (typeof input?.message !== 'string' || !input.message.trim())
    throw new HttpError(400, '请输入想法');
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
    if (!refs.length) refs.push(frameMention(frameMs(at, duration)));
  }
  const extra = materials(w.projectId, input.materialIds ?? []).map(m => m.id);
  const attached = stores.works.conversation(w.id)
    .filter(t => t.discussion && t.versionN === base?.n).flatMap(t => t.materialIds ?? []);
  const ids = [...new Set([...(base?.materialIds ?? w.materialIds ?? stores.topics.get(w.topicId ?? '')?.materialIds ?? []),
    ...(base?.motion?.images ?? []), ...attached, ...extra])];
  if (base && (!base.video || !existsSync(base.video))) throw new HttpError(409, '找不到当前成片，无法继续修改');
  const project = creativeSpace(w.projectId);
  if (!project) throw new HttpError(404, '未找到项目');
  const by = project.settings.production;
  return enqueue('produce', { workId: w.id, projectId: w.projectId, videoAction: 'film', batchId: input.batchId,
    request: { message: input.message, materialIds: extra, shot, at } }, async (log, signal, jobId) => {
    const root = setup(w.id);
    const live = connectStudio(root, jobId, log, (added, deliver) => appendFiles(root, w.projectId, added, deliver));
    const timeline: Shot[] = [];
    let result;
    try {
      log('正在整理 ' + ids.length + ' 份素材');
      await stageMaterials(root, w.projectId, ids, signal);
      signal.throwIfAborted();
      if (base?.video) {
        await copyFile(base.video, join(root, 'previous/video.mp4'), constants.COPYFILE_FICLONE);
        let cursor = 0;
        base.edit.segments.forEach((s, i) => {
          const start = cursor;
          cursor += s.src.end - s.src.start;
          timeline.push({ start, end: cursor, sourceId: s.sourceId ?? ('v' + base.n + ':' + s.id), narration: s.narration, subtitle: s.subtitle, description: s.caption || base.motion?.visuals[i] || '第 ' + (i + 1) + ' 段' });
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
      const lineage = new Set<number>();
      for (let v = base; v && !lineage.has(v.n); v = w.versions.find(parent => parent.n === v?.parent)) lineage.add(v.n);
      const history = stores.works.conversation(w.id)
        .filter(t => t.versionN == null || lineage.has(t.versionN))
        .map(t => ({ ...t, steps: undefined,
          mentions: t.mentions?.map(ref => 'id' in ref ? mentionContext(w.projectId, ref) : ref) }));
      json(join(root, 'request.json'), { message: input.message, projectHistory: input.projectHistory?.map(withUnderstanding), at, shot, references, added: extra,
        brief: w.creation?.brief ?? w.script, baseVersion: w.currentVersion, history, comments: w.comments.filter(c => lineage.has(c.versionN)),
        project: { ...projectOverview(w.projectId, w.id), name: project.name, ratio: project.settings.ratio,
          destination: project.settings.destination, goal: project.settings.goal,
          audience: project.settings.audience, avoid: project.settings.avoid } });
      log('正在思考 · ' + by.agent);
      signal.throwIfAborted();
      const run = (message: string) => live.run(signal, (prompt, round) => getAgent(by).run({ cwd: root, model: by.model, signal: round, allowCommands: true,
        onLog: live.onLog, timeoutMs: 0, prompt }), message);
      result = await run('你是这条作品的创作搭档。读 AGENTS.md、request.json 和 materials/index.json。优先用 understanding，除精确剪辑、原声或原文核对外不重读已理解的文件。自行判断是否制作。'
        + (base ? '本次以 previous/ 为准，局部修改请保留未指定的画面和声音。' : '')
        + '讨论只写 out/reply.txt；制作则交付 out/video.mp4、out/shots.json、out/edit-notes.json（3–6 条剪辑决定，at 按成片秒数，改片只写本次变化）、out/title.txt 和依照最后成片、对话写的 out/publish.json（title、body 为字符串，tags 为字符串数组）。'
        + '需要作者决定时用 bun studio.mjs ask 提问。结束前用 inbox 查看插话。最后简短中文回复，不要向用户提内部文件路径、文件名或命令。用户说：\n' + input.message);
      while (live.unread().length) {
        const count = live.turns.length;
        result = await run('继续本次工作，查看 AGENTS.md 和已有输出。请处理刚收到的插话：' + JSON.stringify(live.unread()));
        if (count === live.turns.length) break;
      }
    } finally {
      live.close();
      if (signal.aborted) {
        rmSync(join(root, 'out'), { recursive: true, force: true });
        mkdirSync(join(root, 'out'));
      }
    }
    signal.throwIfAborted();
    const outputText = (name: string) => {
      const file = join(root, 'out', name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      return stat?.isFile() && stat.size < 64000 ? readFileSync(file, 'utf8').trim() : '';
    };
    for (const t of live.turns) {
      for (const id of t.materialIds ?? []) if (!ids.includes(id)) ids.push(id);
    }
    const record = (reply: string, versionN?: number, discussion = false) => {
      reply = assistantReply(reply);
      const job = stores.jobs.get(jobId);
      const turns = [{ discussion, createdAt: job?.createdAt, message: input.message,
        reply: '', versionN, at, shot, materialIds: extra, mentions: refs },
        ...live.turns.map(turn => ({ ...turn, discussion, versionN }))];
      turns[0].reply = live.turns.length ? '收到，开始做。' : reply;
      for (const turn of turns) stores.works.addTurn(w.id, turn);
      if (live.turns.length) stores.works.addTurn(w.id, { discussion, message: '', reply, versionN });
    };
    const answer = outputText('reply.txt');
    if (answer) {
      transaction(() => {
        record(answer, base?.n, true);
        if (!base) stores.works.update(w.id, item => ({ ...item, materialIds: ids }));
      });
      emit({ type: 'work', id: w.id });
      log('已回复');
      return { resultWorkId: w.id };
    }
    log('正在检查成片');
    const { video, aspectRatio, shots } = await delivery(join(root, 'out'), signal);
    signal.throwIfAborted();
    const n = (w.versions.at(-1)?.n ?? 0) + 1;
    const segments = shots.map(({ start, end, description, sourceId, narration, subtitle }, i) => ({
      speechPending: true, id: 'shot-' + (i + 1), src: { start, end }, caption: description, sourceId: sourceId || crypto.randomUUID(), narration, subtitle, overlays: [], by,
    }));

    const scope = refs.slice();
    if (base && shot && !scope.some(r => r.at != null)) {
      const part = timeline[shot - 1];
      if (part) scope.push({ ...frameMention(part.start * 1000), end: part.end });
    }
    const changes = base ? await compareFilm(base, video, segments, scope, signal)
      : { changedSegmentIds: segments.map(s => s.id) };
    const dir = workDir(w.id);
    const version: Version = { n, shotBased: true, aspectRatio, parent: w.currentVersion, createdAt: new Date().toISOString(), by, materialIds: ids,
      video: join(dir, 'v' + n + '-' + jobId + '.mp4'), edit: { segments }, note: input.message, ...changes };
    version.editNotes = readEditNotes(outputText('edit-notes.json'), shots.at(-1)!.end);
    const copy = outputText('publish.json');
    if (copy) try {
      const { title, body, tags } = JSON.parse(copy);
      if (typeof title !== 'string' || typeof body !== 'string' || !Array.isArray(tags) ||
          tags.some(t => typeof t !== 'string')) throw Error('发布文案格式不正确');
      version.publish = { title, body, tags };
    } catch { log('发布文案不可用，已跳过；成片保留'); }
    const title = [...outputText('title.txt').split('\n')[0]].slice(0, 32).join('');
    try {
      await copyFile(video, version.video!, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
      signal.throwIfAborted();
      transaction(() => {
        if (stores.works.get(w.id)?.currentVersion !== w.currentVersion) throw Error('作品版本已切换，未覆盖旧片');
        stores.works.appendVersion(w.id, version);
        stores.works.update(w.id, item => ({ ...item, materialIds: ids, title: keepTitle(item, title) }));
        record(result.text, n);
      });
    } catch (error) {
      rmSync(version.video!, { force: true });
      throw error;
    }
    // Only reclaim host-owned deliveries after the database commit.
    const keep = new Set(stores.works.get(w.id)!.versions.map(v => v.video));
    for (const file of readdirSync(dir)) {
      if (/^v\d+(-job_[a-z0-9]{12})?\.mp4$/.test(file) && !keep.has(join(dir, file))) {
        try { rmSync(join(dir, file)); } catch { log('未能清理上次中断的文件'); }
      }
    }
    startSpeech(w.id, n, version.video!, segments);
    emit({ type: 'work', id: w.id });
    return { resultWorkId: w.id };
  });
}
