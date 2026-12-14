import { coverFilter, coverSize } from '../../coverSize';
import { existsSync, writeFileSync, readFileSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { coverPath, takePath, versionAssets } from '../../assets';
import { ensureCover } from '../../media/cover';
import { emit } from '../../events';
import { newId } from '../../ids';
import { workDir } from '../../paths';
import { cancelJob, enqueue, getJob, jobStage } from '../../production/jobs';
import { renderCache } from '../../production/cache';
import { runCommand } from '../../agents/run';
import { frameTimes } from '../../media/render';
import { interject, canInterject } from '../../production/live';
import { startFilm, continueFilm } from '../../production/agentFilm';
import { referenceImage, importReviews } from '../../reviewChat';
import { hasShots, spliceFilm } from '../../production/splice';
import { setCurrent } from '../../production/produce';
import { listProjectReplies, proposalHistory, saveProjectReply } from '../../projectChat';
import { generatePublish, generateTopics } from '../../writing';
import { creativeSpace } from '../../freeplay';
import { stores, transaction } from '../../store';
import { totalDuration } from '../../media/edit';
import { assistantReply, legacyEditNotes } from '../../production/editNotes';
import type { Job, Work } from '../../types';
import { deleteWork, moveWork } from '../../library';
import { reviewSnapshot, autoPublishVersion, currentPackage, publicationsOf } from '../../publish/publish';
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

function forClient(w: Work) {
  const turns = w.versions.some(v => !v.editNotes) ? stores.works.conversation(w.id) : [];
  const versions = w.versions.map(v => ({ ...v, shotBased: hasShots(v),
    editNotes: v.editNotes ?? legacyEditNotes(turns, v.n, totalDuration(v.edit)) }));
  const creation = w.creation && { ...w.creation,
    turns: w.creation.turns.map(({ message, reply }) => ({ message, reply: assistantReply(reply) })) };
  return { ...w, creation, versions, publications: publicationsOf(w.id),
    coverUpdatedAt: w.currentVersion ? statSync(coverPath(w.id, w.currentVersion), { throwIfNoEntry: false })?.mtimeMs : undefined,
    preparedVersion: w.preparedVersion && !currentPackage(w) ? undefined : w.preparedVersion };
}

function productionError(reason: string) {
  if (/不连续|时长不符/.test(reason)) return '片段时间和成片没有对上，请重新制作。';
  if (/shots\.json/.test(reason)) return '成片缺少可用的分段说明，请重新制作。';
  if (/损坏|解码/.test(reason)) return '成片无法正常播放，请重新制作。';
  if (/video\.mp4/.test(reason)) return '助手没有交付可播放的成片，请重新制作。';
  if (/登录|auth|login/i.test(reason)) return '制作助手需要在 Mac 上重新登录。';
  if (/ENOSPC/.test(reason)) return 'Mac 剩余空间不足，请腾出空间再试。';
  if (/重启/.test(reason)) return 'Mac 服务重启中断了制作，请重试。';
  if (/ffprobe/.test(reason)) return '无法读取素材的时长，请检查音视频能否播放。';
  if (/素材|ENOENT/.test(reason)) return '无法读取制作所需的文件，请检查素材后重试。';
  if (/切换/.test(reason)) return '作品已切换版本，未覆盖旧片。';
  return '制作助手意外中断，请重试。';
}

const PREVIEW = /^job_[a-z0-9]{12}-[a-f0-9-]{36}\.(jpe?g|png)$/;

/** 最近的逐镜预览，卡片刻只看这一张。 */
function latestPreview(job: Job) {
  if (job.status !== 'running' || !job.workId) return undefined;
  const dir = join(workDir(job.workId), 'previews');
  let names: string[];
  try { names = readdirSync(dir).filter(name => name.startsWith(job.id + '-') && PREVIEW.test(name)); }
  catch { return undefined; }
  return names.map(name => ({ name, time: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time)[0]?.name;
}

// Keep diagnostics on the Mac; expose only the current stage or unanswered question.
function clientJob(job: Job) {
  const result = { ...job, canInterject: canInterject(job.id), stage: jobStage(job), preview: latestPreview(job) };
  if (!job.videoAction) return result;
  if (job.error) result.error = productionError(job.error);
  const last = job.log.at(-1) ?? '';
  const interaction = job.log.findLast(line => /^(等你回复：|你：)/.test(line));
  if (job.status === 'running' && interaction?.startsWith('等你回复：')) result.log = [interaction];
  else result.log = /^(正在整理 \d+ 份素材|正在检查成片|已回复|正在拼接画面和声音|正在核对拼接结果)$/.test(last) ? [last] : [];
  return result;
}

function requireIdle(id: string) {
  if (stores.jobs.active().some(j => j.workId === id)) {
    throw new HttpError(409, '这条作品还在处理中，等这次完成再试');
  }
}

export const workRoutes = [
  route('DELETE', '/api/works/:id', (_r, { id }) => {
    deleteWork(work(id));
    return json({ ok: true });
  }),
  route('POST', '/api/works/:id/move', async (req, { id }) => {
    const { projectId } = await body(req);
    moveWork(work(id), projectId);
    return json(forClient(work(id)));
  }),
  route('GET', '/api/cache', () => json(renderCache())),
  route('POST', '/api/cache/clear', async req => {
    if ((await body(req))?.confirmed !== true) throw new HttpError(400, '请先确认清理缓存');
    return json(renderCache(true));
  }),
  route('POST', '/api/jobs/:id/message', async (req, { id }) => {
    const { message, materialIds = [], workId, batchId, interrupt } = await body(req);
    if (workId != null && getJob(id)?.workId !== workId) throw new HttpError(409, '制作任务已变化，请重新选择作品');
    if (batchId != null && (typeof batchId !== 'string' || batchId.length > 128)) throw new HttpError(400, '无效批次');
    if (!Array.isArray(materialIds) || materialIds.some(item => typeof item !== 'string'))
      throw new HttpError(400, '请指定有效的素材');
    interject(id, message, materialIds, { batchId, interrupt: interrupt === true });
    return json({ ok: true });
  }),
  route('GET', '/api/works/:id/previews/:name', (req, { id, name }) => {
    work(id);
    if (!/^job_[a-z0-9]{12}-[a-f0-9-]{36}\.(jpeg|png)$/.test(name)) throw new HttpError(404, '预览不存在');
    const file = join(workDir(id), 'previews', name);
    if (!existsSync(file)) throw new HttpError(404, '预览不存在');
    return serveFile(file, req, name.endsWith('png') ? 'image/png' : 'image/jpeg');
  }),
  route('GET', '/api/jobs', () => json(stores.jobs.latestByTarget().map(clientJob))),
  route('GET', '/api/jobs/:id/preview', (req, { id }, url) => {
    const job = getJob(id);
    if (!job?.workId) throw new HttpError(404, '预览不存在');
    const name = url.searchParams.get('p') ?? latestPreview(job);
    if (!name || !PREVIEW.test(name) || !existsSync(join(workDir(job.workId), 'previews', name)))
      throw new HttpError(404, '预览不存在');
    return serveFile(join(workDir(job.workId), 'previews', name), req, name.endsWith('png') ? 'image/png' : 'image/jpeg');
  }),
  route('GET', '/api/projects/:id/topics', (_r, { id }) =>
    json(stores.topics.forProject(id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)))),
  route('POST', '/api/projects/:id/brief', async (req, { id }) => {
    const { brief, materialIds = [], proposalId, conversationId } = await body(req);
    if (proposalId == null && conversationId == null) return json(startFilm(id, brief, materialIds));
    return json(transaction(() => {
      const replies = listProjectReplies(id, conversationId);
      const receipt = proposalId && replies.find(r => r.proposalId === proposalId);
      if (receipt?.jobId) {
        const job = getJob(receipt.jobId);
        if (!job) throw new HttpError(409, '原制作任务已不存在');
        return clientJob(job);
      }
      const proposal = replies.find(r => r.id === proposalId && r.brief && !r.workId);
      if (proposalId != null && !proposal) throw new HttpError(404, '未找到制作提议');
      const ids = proposal?.materialIds ?? materialIds;
      const job = startFilm(id, proposal?.brief ?? brief, ids, undefined,
        proposal && proposalHistory(replies, proposal), conversationId ?? id);
      saveProjectReply({ id: newId('rep'), projectId: id, conversationId, proposalId, text: '已开始制作', materialIds: ids,
        workId: job.workId, jobId: job.id, createdAt: new Date().toISOString() });
      return job;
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
    return json(startFilm(t.projectId, t.title, t.materialIds, t));
  }),
  route('GET', '/api/works', (_r, _p, url) => {
    const pid = url.searchParams.get('projectId');
    return json(stores.works.forProject(pid ?? undefined)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(forClient).map(({ transcript, ...rest }) => rest));
  }),
  route('GET', '/api/works/:id', (_r, { id }) => json(forClient(work(id)))),
  route('GET', '/api/works/:id/conversation', (_r, { id }) => {
    const w = work(id);
    const turns = stores.works.conversation(id).map(({ steps, ...turn }) => ({ ...turn, reply: assistantReply(turn.reply) }));
    return json({ brief: w.creation?.brief ?? w.script, turns, comments: w.comments });
  }),
  route('POST', '/api/works/:id/conversation/import', async (req, { id }) => {
    const { source, turns } = await body(req);
    return json(importReviews(work(id), source, turns));
  }),
  route('POST', '/api/works/:id/splice', async (req, { id }) => {
    const request = await body(req);
    requireIdle(id);
    return json(spliceFilm(work(id), request));
  }),
  route('POST', '/api/works/:id/retry', (_r, { id }) => {
    const w = work(id);
    requireIdle(id);
    const prior = stores.jobs.latestFilm(id)?.request;
    const materialIds = prior?.materialIds ?? w.materialIds ?? [];
    return json(continueFilm(w, { message: prior?.message || w.script, materialIds,
      shot: prior?.shot, at: prior?.at, versionN: w.currentVersion ?? undefined }));
  }),
  route('POST', '/api/works/:id/chat', async (req, { id }) => {
    const input = await body(req);
    const w = work(id);
    if (input?.projectId != null && w.projectId !== input.projectId) throw new HttpError(409, '作品所属项目已变化');
    const batchId = input?.batchId;
    if (batchId != null) {
      if (typeof batchId !== 'string' || !batchId) throw new HttpError(400, '无效批次');
      const prior = stores.jobs.byBatch(id, batchId);
      if (prior) return json(clientJob(prior));
    }
    return json(continueFilm(w, input));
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
  route('GET', '/api/works/:id/versions/:n/take', (req, { id, n }) => {
    const { w, v } = assetVersion(id, n);
    const path = takePath(w, v);
    if (!path) throw new HttpError(404, '未找到这一版的原片');
    return serveFile(path, req);
  }),
  route('GET', '/api/works/:id/versions/:n/frames', async (_req, { id, n }) => {
    const { v } = assetVersion(id, n);
    if (!v.video || !existsSync(v.video)) throw new HttpError(404, '未找到成片');
    return json(await frameTimes(v.video));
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
  route('POST', '/api/works/:id/current', async (req, { id }) => {
    work(id);
    const b = await body(req);
    requireIdle(id);
    try { return json(forClient(setCurrent(id, Number(b.versionN)))); } catch (e) { throw new HttpError(400, (e as Error).message); }
  }),
  route('PATCH', '/api/works/:id', async (req, { id }) => {
    const { title } = await body(req);
    if (typeof title !== 'string' || !title.trim() || [...title.trim()].length > 64) throw new HttpError(400, '请输入 1–64 字的标题');
    work(id);
    const updated = stores.works.update(id, w => ({ ...w, title: title.trim() }));
    emit({ type: 'work', id });
    return json(forClient(updated));
  }),
  route('PATCH', '/api/works/:id/publish', async (req, { id }) => {
    const { title, body: copy, tags, versionN, destination, snapshot } = await body(req);
    requireIdle(id);
    const pkg = currentPackage(work(id));
    if (!pkg || pkg.versionN !== versionN || pkg.destination !== destination || (snapshot != null && snapshot !== reviewSnapshot(work(id), pkg).snapshot)) throw new HttpError(409, '请重新打开当前发布包');
    if (typeof title !== 'string' || !title.trim() || typeof copy !== 'string' || !Array.isArray(tags)
      || tags.some(t => typeof t !== 'string')) throw new HttpError(400, '请填写标题并检查正文、话题');
    const file = join(workDir(id), 'publish.json');
    writeFileSync(file + '.tmp', JSON.stringify({ title: title.trim(), body: copy, tags: tags.map(t => t.replace(/^#+/, '').trim()).filter(Boolean),
      versionN, destination, cover: pkg.cover }));
    renameSync(file + '.tmp', file);
    emit({ type: 'work', id });
    return json({ ok: true, ...reviewSnapshot(work(id), currentPackage(work(id))!) });
  }),
  route('POST', '/api/works/:id/finalize', async (req, { id }) => {
    const { versionN, confirmed, snapshot, retryUncertain } = await body(req);
    requireIdle(id);
    if (confirmed !== true) throw new HttpError(400, '请确认定稿并发布');
    return json({ publications: await autoPublishVersion(id, versionN, snapshot, retryUncertain === true) });
  }),
  route('GET', '/api/works/:id/publish', (_r, { id }) => {
    const w = work(id);
    const pkg = currentPackage(w);
    if (!pkg) throw new HttpError(409, '请为当前版本和平台重新准备发布包');
    const base = `/api/works/${w.id}/versions/${pkg.versionN}`;
    return json({
      ...reviewSnapshot(w, pkg), coverRatio: coverSize(w.versions.find(v => v.n === pkg.versionN)!, pkg.destination).ratio,
      workId: w.id, projectId: w.projectId, versionN: pkg.versionN, destination: pkg.destination,
      title: pkg.title, body: pkg.body, tags: pkg.tags, videoUrl: base + '/video', coverUrl: base + '/cover',
    });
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
        '-vf', coverFilter(coverSize(v, creativeSpace(w.projectId)?.settings.destination)), '-q:v', '2', tmp + '.jpg'], workDir(id), 15000)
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
  route('GET', '/api/works/:id/versions/:n/cover', async (req, { id, n }) => {
    const { w, v } = assetVersion(id, n);
    const file = coverPath(id, v.n);
    if (!existsSync(file)) await ensureCover(w, v, creativeSpace(w.projectId)?.settings.destination);
    if (!existsSync(file)) throw new HttpError(404, '还没有封面');
    return serveFile(file, req, 'image/jpeg');
  }),
  route('GET', '/api/works/:id/cover', (req, { id }, url) => {
    const w = work(id);
    if (!currentPackage(w) || Number(url.searchParams.get('v') ?? w.currentVersion) !== w.currentVersion)
      throw new HttpError(404, '还没有封面');
    return serveFile(coverPath(id, w.currentVersion!), req, 'image/jpeg');
  }),
  route('POST', '/api/jobs/:id/cancel', async (_r, { id }) => {
    const job = getJob(id);
    if (!job) throw new HttpError(404, '未找到任务');
    if (job.status === 'cancelled') return json(clientJob(job));
    const result = await cancelJob(id);
    if (result?.status !== 'cancelled') throw new HttpError(409, result?.error ? productionError(result.error) : '任务已结束或不支持取消，未删除已有版本');
    return json(clientJob(result));
  }),
  route('GET', '/api/jobs/:id', (_r, { id }) => {
    const j = getJob(id);
    if (!j) throw new HttpError(404, `未找到任务 ${id}`);
    return json(clientJob(j));
  }),
];
