import { existsSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { coverPath, takePath, versionAssets } from '../../assets';
import { emit } from '../../events';
import { newId } from '../../ids';
import { workDir } from '../../paths';
import { findFootage } from '../../media/footage';
import { applyPreview, previewFor, startPreview } from '../../production/localPreview';
import { referenceImage, retakeRequest } from '../../production/retake';
import { sentences } from '../../sentences';
import { checkInserts, checkOpening } from '../../production/opening';
import { cancelJob, enqueue, getJob } from '../../production/jobs';
import { editAsset, previewAsset } from '../../production/assetEdit';
import { narrate } from '../../production/narrate';
import { renderCache } from '../../production/cache';
import { checkImages, draftFile, makeMotion, motionRequest, motionVoices, resumeMotion, visibleJob } from '../../production/motion';
import { getAgent } from '../../agents/registry';
import { runCommand } from '../../agents/run';
import { extractJson } from '../../agents/json';
import { styles, readStyle } from '../../media/style';
import { renderEdit } from '../../media/render';
import { attachTake, materialFiles } from '../../production/produce';
import { applyManualEdit, restyle, reviseSegments, setCurrent } from '../../production/revise';
import { creativeSpace } from '../../freeplay';
import { importReviews, reviewChat } from '../../reviewChat';
import { stores } from '../../store';
import type { Work } from '../../types';
import { creationReply, createWorkFromTopic, generatePublish, generateTopics, writeScript } from '../../writing';
import { body, HttpError, json, route, serveFile } from '../router';

function work(id: string): Work {
  const w = stores.works.get(id);
  if (!w) throw new HttpError(404, `未找到作品 ${id}`);
  return w;
}

function assetVersion(id: string, n: string) {
  const w = work(id);
  const v = w.versions.find(item => item.n === Number(n));
  if (!v) throw new HttpError(404, '未找到作品版本');
  return { w, v };
}

function currentPackage(w: Work) {
  const n = w.currentVersion;
  if (!n || w.preparedVersion !== n) return;
  const v = w.versions.find(item => item.n === n);
  if (!v?.video || !existsSync(v.video) || !existsSync(coverPath(w.id, n))) return;
  try {
    const p = JSON.parse(readFileSync(join(workDir(w.id), 'publish.json'), 'utf8'));
    // Legacy copy was always written for Xiaohongshu.
    const destination = p.destination ?? 'xiaohongshu';
    if (p.versionN !== n || destination !== creativeSpace(w.projectId)?.settings.destination) return;
    const base = `/api/works/${w.id}/versions/${n}`;
    return { title: p.title, body: p.body, tags: p.tags, destination, videoUrl: base + '/video', coverUrl: base + '/cover' };
  } catch {
    return; // Missing or interrupted packages can be prepared again.
  }
}

function forClient(w: Work) {
  return { ...w, scriptLines: sentences(w.script),
    coverUpdatedAt: w.currentVersion ? statSync(coverPath(w.id, w.currentVersion), { throwIfNoEntry: false })?.mtimeMs : undefined,
    preparedVersion: w.preparedVersion && !currentPackage(w) ? undefined : w.preparedVersion };
}

function requireIdle(id: string) {
  if (stores.jobs.active().some(j => j.workId === id)) {
    throw new HttpError(409, '这条作品还在处理中，等这次完成再试');
  }
}

function requireTakeVersion(w: Work, versionN: number) {
  if (w.versions.find(v => v.n === Number(versionN))?.motion)
    throw new HttpError(409, '这个版本请选择「重做全片」');
}

export const workRoutes = [
  route('GET', '/api/cache', () => json(renderCache())),
  route('POST', '/api/cache/clear', async req => {
    if ((await body(req))?.confirmed !== true) throw new HttpError(400, '请先确认清理缓存');
    return json(renderCache(true));
  }),
  route('GET', '/api/jobs', () => json(stores.jobs.latestByTarget().map(visibleJob))),
  route('GET', '/api/projects/:id/topics', (_r, { id }) =>
    json(stores.topics.forProject(id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))),
  route('POST', '/api/projects/:id/brief', async (req, { id }) => {
    const p = creativeSpace(id);
    if (!p) throw new HttpError(404, '未找到项目');
    const { brief, chat, images = [] } = await body(req);
    if (typeof brief !== 'string' || !brief.trim() || brief.length > 2000) throw new HttpError(400, '请用 1–2000 字描述视频');
    checkImages(images, materialFiles(id));
    if (stores.jobs.active().some(j => j.projectId === id && j.kind === 'script')) {
      throw new HttpError(409, '这个项目正在写脚本');
    }
    return json(enqueue('script', { projectId: id }, async log => {
      const w = await writeScript({ id: newId('top'), projectId: id, title: brief.trim(),
        why: p.settings.goal, materialIds: images, status: 'new', createdAt: new Date().toISOString() }, undefined, chat === true);
      log('作品 ' + w.id);
      return { resultWorkId: w.id };
    }));
  }),
  route('POST', '/api/projects/:id/topics', (_r, { id }) => {
    if (!creativeSpace(id)) throw new HttpError(404, `未找到项目 ${id}`);
    if (stores.jobs.active().some(j => j.kind === 'topics' && j.projectId === id))
      throw new HttpError(409, '这个项目正在整理选题');
    return json(enqueue('topics', { projectId: id }, () => generateTopics(id).then(() => {})));
  }),
  route('POST', '/api/topics/:id/work', (_r, { id }) => {
    const t = stores.topics.get(id);
    if (!t) throw new HttpError(404, `未找到选题 ${id}`);
    if (t.status !== 'new') throw new HttpError(409, '选题已处理，请刷新作品库');
    if (stores.jobs.active().some(j => j.projectId === t.projectId && j.kind === 'script'))
      throw new HttpError(409, '这个项目正在写脚本');
    return json(enqueue('script', { projectId: t.projectId }, async (log) => { const w = await createWorkFromTopic(id); log(`作品 ${w.id}`); return { resultWorkId: w.id }; }));
  }),
  route('GET', '/api/works', (_r, _p, url) => {
    const pid = url.searchParams.get('projectId');
    return json(stores.works.forProject(pid ?? undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(forClient).map(({ transcript, ...rest }) => rest));
  }),
  route('GET', '/api/works/:id', (_r, { id }) => json(forClient(work(id)))),
  route('GET', '/api/works/:id/conversation', (_r, { id }) =>
    json({ brief: work(id).creation?.brief, turns: stores.works.conversation(id) })),
  route('POST', '/api/works/:id/conversation/import', async (req, { id }) => {
    const { source, turns } = await body(req);
    return json(importReviews(work(id), source, turns));
  }),
  route('POST', '/api/works/:id/conversation/dismiss', async (req, { id }) => {
    const { seq } = await body(req);
    if (!Number.isInteger(seq) || !stores.works.dismissPlan(id, seq))
      throw new HttpError(409, '对话已更新，请重新打开作品');
    emit({ type: 'work', id });
    return json({ ok: true });
  }),
  route('POST', '/api/works/:id/chat', async (req, { id }) => {
    const input = await body(req);
    const w = work(id);
    return json(await reviewChat(w, input, input?.mentions?.length ? currentPackage(w) : undefined));
  }),
  route('POST', '/api/works/:id/footage', async (req, { id }) => {
    const w = work(id);
    const { query = '', script } = await body(req);
    if (typeof query !== 'string' || query.length > 200) throw new HttpError(400, '关键词请控制在 200 字以内');
    if (script !== w.script) throw new HttpError(409, '另一端已更新脚本，请重新打开作品');
    const result = await findFootage(w, query);
    if (work(id).script !== script) throw new HttpError(409, '脚本已更改，请重新查找');
    return json(result);
  }),
  route('POST', '/api/works/:id/creation-chat', async (req, { id }) => {
    const { message, options } = await body(req);
    return json(await creationReply(id, message, options));
  }),
  route('POST', '/api/works/:id/script', async (req, { id }) => {
    const { script, original } = await body(req);
    const w = work(id);
    requireIdle(id);
    if (w.takeFile || w.versions.length) throw new HttpError(409, '已有原片，请到审片台修改');
    if (original !== w.script) throw new HttpError(409, '另一端已更新脚本，请取消编辑后再试');
    if (typeof script !== 'string' || !script.trim() || script.length > 2000) throw new HttpError(400, '脚本需为 1–2000 字');
    const saved = stores.works.update(id, w => ({ ...w, script: script.trim() }));
    emit({ type: 'work', id });
    return json(saved);
  }),
  route('GET', '/api/motion', () =>
    json({ voices: motionVoices().map(({ id, title, summary }) => ({ id, title, summary })) })),
  route('POST', '/api/works/:id/motion', async (req, { id }) => {
    const input = await body(req);
    const w = work(id);
    requireIdle(id);
    if ((input.script !== undefined || input.inserts?.length) && input.script !== w.script) throw new HttpError(409, '脚本已更新，请重新确认后生成');
    const options = motionRequest(w, input);
    if (w.creation && !w.currentVersion) {
      const creation = { ...w.creation, options: { ratio: options.ratio!, music: options.music ?? w.creation.options.music,
        voice: options.voice.id, direction: options.direction } };
      stores.works.update(id, item => ({ ...item, creation }));
      emit({ type: 'work', id });
    }
    return json(enqueue('produce', { workId: id, videoAction: 'motion' },
      (log, signal, jobId) => makeMotion(id, options, jobId, log, false, signal)));
  }),
  route('POST', '/api/works/:id/local-preview', async (req, { id }) => {
    const input = await body(req);
    requireIdle(id);
    return json(startPreview(work(id), input));
  }),
  route('GET', '/api/works/:id/local-preview/:key', (req, { id, key }) =>
    serveFile(previewFor(id, key).version.video!, req, 'video/mp4')),
  route('GET', '/api/works/:id/local-preview/:key/info', (_req, { id, key }) => {
    const { n, edit, changedSegmentIds } = previewFor(id, key).version;
    return json({ n, edit, changedSegmentIds });
  }),
  route('POST', '/api/works/:id/local-preview/:key/apply', (_req, { id, key }) => {
    requireIdle(id);
    return json(applyPreview(work(id), key));
  }),
  route('POST', '/api/works/:id/local-preview/:key/discard', (_req, { id, key }) => {
    previewFor(id, key).cleanup();
    return json({ ok: true });
  }),
  route('POST', '/api/works/:id/motion-shot', async (req, { id }) => {
    const input = await body(req);
    requireIdle(id);
    const options = retakeRequest(work(id), input ?? {});
    return json(enqueue('produce', { workId: id, videoAction: 'motion-shot' },
      (log, signal, jobId) => makeMotion(id, options, jobId, log, false, signal)));
  }),
  route('POST', '/api/works/:id/motion-final', async (req, { id }) => {
    const { versionN } = await body(req);
    const w = work(id);
    requireIdle(id);
    const version = w.versions.find(v => v.n === versionN && v.n === w.currentVersion);
    const draft = version?.motion;
    if (!version || !draft?.draft) throw new HttpError(409, '请选择当前草稿');
    if (!draft.passed) throw new HttpError(409, '画面检查未通过，请先修改草稿');
    const originals = version.edit.segments.flatMap(s => s.original ?? []);
    const files = materialFiles(w.projectId);
    const opening = checkOpening(originals.filter(c => c.sentence == null), files, draft.images);
    const inserts = checkInserts(originals.filter(c => c.sentence != null), w.script, files, draft.images, opening);
    const options = { voice: { id: draft.voice, title: draft.voiceTitle ?? draft.voice, summary: '' },
      direction: draft.direction, images: draft.images,
      opening, inserts };
    return json(enqueue('produce', { workId: id, videoAction: 'motion-final' },
      (log, signal, jobId) => makeMotion(id, options, jobId, log, true, signal)));
  }),
  route('POST', '/api/works/:id/resume', async (req, { id }) => {
    const { jobId } = await body(req);
    const job = getJob(jobId);
    if (!job || job.workId !== id) throw new HttpError(404, '未找到对应任务');
    requireIdle(id);
    return json(resumeMotion(job));
  }),
  route('POST', '/api/works/:id/narrate', async (req, { id }) => {
    const { images = [] } = await body(req);
    const w = work(id);
    requireIdle(id);
    if (w.takeFile || w.versions.length) throw new HttpError(409, '这条作品已经有原片');
    if (!Array.isArray(images) || images.length > 60 || images.some(mid => {
      const m = stores.materials.get(mid);
      return !m?.file || m.projectId !== w.projectId || !['photo', 'screenshot'].includes(m.kind);
    })) throw new HttpError(400, '请使用当前项目的照片或截图');
    return json(enqueue('produce', { workId: id }, log => narrate(id, images, log)));
  }),
  route('POST', '/api/works/:id/take', async (req, { id }) => {
    work(id);
    const form = await req.formData().catch(() => { throw new HttpError(400, '要用 multipart 上传'); });
    const file = form.get('file');
    const clientId = String(form.get('clientId') ?? '');
    if (!(file instanceof File) || !clientId) throw new HttpError(400, '缺少口播文件或 clientId');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const w = work(id);
    if (w.takeClientId !== clientId) {
      requireIdle(id);
      if (w.versions.length) throw new HttpError(409, '已经有成片，请新建作品再换口播');
    }
    const { job } = await attachTake(id, bytes, file.name, clientId);
    return json(job);
  }),
  route('GET', '/api/works/:id/versions/:n/frames/:frame', async (req, { id, n, frame }) => {
    const v = stores.works.version(id, Number(n));
    if (!v) throw new HttpError(404, '未找到参考版本');
    const image = await referenceImage(v, Number(frame), req.signal);
    return new Response(image, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' } });
  }),
  route('GET', '/api/works/:id/versions/:n/assets', (_req, { id, n }) => {
    const { w, v } = assetVersion(id, n);
    return json(versionAssets(w, v, w.currentVersion === v.n ? currentPackage(w) : undefined));
  }),
  route('POST', '/api/works/:id/versions/:n/assets/preview', async (req, { id, n }) => {
    const input = await body(req);
    requireIdle(id);
    const { w, v } = assetVersion(id, n);
    const { bytes, type } = await previewAsset(w, v, input, req.signal);
    return new Response(bytes, { headers: { 'Content-Type': type, 'Cache-Control': 'private, no-store' } });
  }),
  route('POST', '/api/works/:id/versions/:n/assets/edit', async (req, { id, n }) => {
    const input = await body(req);
    requireIdle(id);
    const { w, v } = assetVersion(id, n);
    return json(editAsset(w, v, input));
  }),
  route('GET', '/api/works/:id/versions/:n/take', (req, { id, n }) => {
    const { w, v } = assetVersion(id, n);
    const path = takePath(w, v);
    if (!path) throw new HttpError(404, '未找到这一版的原片');
    return serveFile(path, req);
  }),
  route('GET', '/api/works/:id/versions/:n/video', (req, { id, n }) => {
    const v = stores.works.version(id, Number(n));
    if (!v?.video || !existsSync(v.video)) throw new HttpError(404, `未找到 v${n} 的成片`);
    return serveFile(v.video, req, 'video/mp4');
  }),
  route('POST', '/api/works/:id/comments', async (req, { id }) => {
    work(id);
    const b = await body<{ versionN: number; atSec: number; text: string }>(req);
    if (typeof b?.text !== 'string' || !b.text.trim()) throw new HttpError(400, '批注不能是空的');
    if (!Number.isInteger(b.versionN)) throw new HttpError(400, '请选择批注版本');
    const v = stores.works.version(id, b.versionN);
    if (!v) throw new HttpError(404, '未找到批注对应的版本');
    const duration = v.edit.segments.reduce((sum, s) => sum + s.src.end - s.src.start, 0);
    if (!Number.isFinite(b.atSec) || b.atSec < 0 || b.atSec > duration + 0.1)
      throw new HttpError(400, '批注时间超出视频范围');
    const comment = { id: newId('cmt'), versionN: b.versionN, atSec: Math.min(duration, b.atSec), text: b.text.trim(), createdAt: new Date().toISOString() };
    stores.works.addComment(id, comment);
    emit({ type: 'work', id });
    return json(comment);
  }),
  route('GET', '/api/styles', () => json(styles)),
  route('POST', '/api/works/:id/style-preview', async (req, { id }) => {
    const { versionN, style, instruction, index } = await body(req);
    const w = work(id);
    const base = w.versions.find(v => v.n === versionN);
    requireTakeVersion(w, versionN);
    if (!base || !w.takeFile || !Number.isInteger(index) || !base.edit.segments[index]) throw new HttpError(400, '请先选择有效的片段');
    let chosen = readStyle(style);
    if (instruction !== undefined) {
      if (typeof instruction !== 'string' || !instruction.trim() || instruction.length > 500) throw new HttpError(400, '请用 1–500 字描述风格');
      const choice = creativeSpace(w.projectId)!.settings.production;
      const prompt = `将用户的全片视觉要求转换为一个 JSON 对象。只输出 JSON，不执行其他操作。
字段参考：${JSON.stringify(chosen ?? styles[0])}。name 为简短中文名，layout 只能选 journal（左对齐手记）、terminal（技术界面）、cinema（电影居中），grade 只能选 natural、warm、cool、mono。size 为 48 到 80 的整数。三个颜色用 #RRGGBB，文字 ink 和 background 要有高对比。用户描述：${JSON.stringify(instruction)}`;
      chosen = readStyle(extractJson(await getAgent(choice).ask(prompt, { model: choice.model, timeoutMs: 90000 })));
      if (!chosen) throw new HttpError(422, '助手返回的风格无效，请换个说法');
    }
    if (!chosen) throw new HttpError(400, '请选择有效的全片风格');
    const outPath = join(workDir(id), crypto.randomUUID() + '.jpg');
    try {
      await renderEdit({ edit: { ...base.edit, style: chosen }, previewIndex: index, title: w.title,
        narrated: w.takeFile.endsWith('/narration.mp4'), takePath: w.takeFile, materials: materialFiles(w.projectId), outPath });
      return json({ style: chosen, jpeg: readFileSync(outPath, 'base64') });
    } finally { rmSync(outPath, { force: true }); }
  }),
  route('POST', '/api/works/:id/style', async (req, { id }) => {
    const { versionN, style } = await body(req);
    const w = work(id);
    requireIdle(id);
    const chosen = readStyle(style);
    requireTakeVersion(w, versionN);
    if (!chosen) throw new HttpError(400, '请选择有效的全片风格');
    if (!w.takeFile || !versionN || w.currentVersion !== versionN) throw new HttpError(409, '当前版本已变化，请重新预览');
    return json(enqueue('revise', { workId: id }, async log => { await restyle(id, versionN, chosen, { log }); }));
  }),
  route('POST', '/api/works/:id/revise', async (req, { id }) => {
    const b = await body(req);
    const w = work(id);
    if (w.currentVersion !== Number(b.versionN)) throw new HttpError(409, '当前版本已变化，请重新确认');
    requireTakeVersion(w, b.versionN);
    requireIdle(id);
    return json(enqueue('revise', { workId: id }, (log) => reviseSegments(id, {
      versionN: Number(b.versionN), segmentIds: b.segmentIds ?? [], instruction: String(b.instruction ?? ''), agent: b.agent,
    }, { log }).then(() => {})));
  }),
  route('POST', '/api/works/:id/manual', async (req, { id }) => {
    const b = await body(req);
    requireTakeVersion(work(id), b.versionN);
    requireIdle(id);
    return json(enqueue('revise', { workId: id }, (log) => applyManualEdit(id, { versionN: Number(b.versionN), segments: b.segments ?? [] }, { log }).then(() => {})));
  }),
  route('POST', '/api/works/:id/current', async (req, { id }) => {
    work(id);
    const b = await body(req);
    requireIdle(id);
    try { return json(setCurrent(id, Number(b.versionN))); } catch (e) { throw new HttpError(400, (e as Error).message); }
  }),
  route('GET', '/api/works/:id/publish', (_r, { id }) => {
    const pkg = currentPackage(work(id));
    if (!pkg) throw new HttpError(409, '请为当前版本和平台重新准备发布包');
    return json(pkg);
  }),
  route('POST', '/api/works/:id/publish', async (req, { id }) => {
    const { versionN } = req.body ? await body(req) : {};
    const w = work(id);
    const v = w.versions.find(item => item.n === w.currentVersion);
    if (!v?.video || !existsSync(v.video) || (versionN !== undefined && versionN !== v.n))
      throw new HttpError(409, '请刷新后选择当前成片');
    const motion = v.motion;
    if (motion?.draft || (motion && !motion.passed)) throw new HttpError(409, '请先检查画面并确认定稿');
    requireIdle(id);
    return json(enqueue('publish', { workId: id }, () => generatePublish(id).then(() => {})));
  }),
  route('POST', '/api/works/:id/versions/:n/cover', async (req, { id, n }) => {
    const { w, v } = assetVersion(id, n);
    if (!v.video || w.currentVersion !== v.n) throw new HttpError(409, '请为当前版本设置封面');
    requireIdle(id);
    const form = await req.formData().catch(() => { throw new HttpError(400, '请上传封面图片'); });
    const file = form.get('file');
    if (!(file instanceof File) || file.type !== 'image/jpeg' || !file.size || file.size > 8 * 1024 * 1024)
      throw new HttpError(400, '请使用 8 MB 以内的 JPEG 图片');
    const path = coverPath(id, v.n);
    const tmp = path + '.' + crypto.randomUUID();
    try {
      await Bun.write(tmp, file);
      await runCommand(['ffmpeg', '-v', 'error', '-f', 'mjpeg', '-i', tmp, '-frames:v', '1',
        '-vf', 'scale=1080:1440:force_original_aspect_ratio=increase,crop=1080:1440', '-q:v', '2', tmp + '.jpg'], workDir(id), 15000)
        .catch(() => { throw new HttpError(400, '封面图片读取失败'); });
      if (!existsSync(tmp + '.jpg')) throw new HttpError(400, '封面图片读取失败');
      requireIdle(id);
      if (work(id).currentVersion !== v.n) throw new HttpError(409, '版本已变化，请重新选择封面');
      renameSync(tmp + '.jpg', path);
    } finally {
      rmSync(tmp, { force: true });
      rmSync(tmp + '.jpg', { force: true });
    }
    emit({ type: 'work', id });
    return json({ ok: true });
  }),
  route('GET', '/api/works/:id/versions/:n/cover', (req, { id, n }) => {
    if (!stores.works.version(id, Number(n)) || !existsSync(coverPath(id, Number(n)))) throw new HttpError(404, '还没有封面');
    return serveFile(coverPath(id, Number(n)), req, 'image/jpeg');
  }),
  route('GET', '/api/works/:id/cover', (req, { id }, url) => {
    const w = work(id);
    if (!currentPackage(w) || Number(url.searchParams.get('v') ?? w.currentVersion) !== w.currentVersion)
      throw new HttpError(404, '还没有封面');
    return serveFile(coverPath(id, w.currentVersion!), req, 'image/jpeg');
  }),
  route('GET', '/api/jobs/:id/preview/:index/:kind', (req, { id, index, kind }) => {
    const path = draftFile(id, Number(index), kind);
    if (!path) throw new HttpError(404, '预览已结束或还没准备好');
    const response = serveFile(path, req, kind === 'voice' ? 'audio/wav' : 'image/png');
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }),
  route('POST', '/api/jobs/:id/cancel', async (_r, { id }) => {
    const job = getJob(id);
    if (!job) throw new HttpError(404, '未找到任务');
    if (job.status === 'cancelled') return json(job);
    const result = await cancelJob(id);
    if (result?.status !== 'cancelled') throw new HttpError(409, result?.error ?? '任务已结束或不支持取消，未删除已有版本');
    return json(result);
  }),
  route('GET', '/api/jobs/:id', (_r, { id }) => {
    const j = getJob(id);
    if (!j) throw new HttpError(404, `未找到任务 ${id}`);
    return json(visibleJob(j));
  }),
];
